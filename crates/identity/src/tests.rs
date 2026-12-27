use super::*;
use axum::{
    body::{Body, BodyDataStream, to_bytes},
    http::Request,
};
use futures_util::StreamExt;
use sqlx::postgres::PgConnectOptions;
use tokio::time::timeout;
use tower::ServiceExt;

type TestResult = std::result::Result<(), Box<dyn std::error::Error>>;

#[tokio::test]
#[ignore = "Requires a dedicated TEST_DATABASE_URL"]
async fn oauth_and_mcp() -> TestResult {
    let options: PgConnectOptions = std::env::var("TEST_DATABASE_URL")?.parse()?;
    let admin = PgPool::connect_with(options.clone()).await?;
    let db: String = sqlx::query_scalar("SELECT current_database()")
        .fetch_one(&admin)
        .await?;
    assert!(db.ends_with("_test") || db == "identity");
    let schema = format!("identity_test_{}", uuid::Uuid::new_v4().simple());
    sqlx::query(&format!("CREATE SCHEMA {schema}"))
        .execute(&admin)
        .await?;
    let pool = PgPool::connect_with(options.options([("search_path", schema.as_str())])).await?;
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT current_schema()")
            .fetch_one(&pool)
            .await?,
        schema
    );
    let runtime = tokio::task::LocalSet::new();
    let task = runtime.spawn_local(async move { exercise(pool).await.map_err(|e| e.to_string()) });
    let result = runtime.run_until(task).await;
    sqlx::query(&format!("DROP SCHEMA {schema} CASCADE"))
        .execute(&admin)
        .await?;
    result??;
    Ok(())
}

struct Output {
    status: u16,
    headers: HeaderMap,
    body: Value,
}
impl Output {
    fn cookie(&self) -> String {
        self.headers[SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .into()
    }
}

async fn call(app: &Router, path: &str, cookie: &str, token: &str, body: Value) -> Output {
    let mut builder = Request::builder()
        .uri(path)
        .header(ACCEPT, "application/json, text/event-stream");
    if !token.is_empty() {
        builder = builder.header(AUTHORIZATION, format!("Bearer {token}"))
    }
    if !cookie.is_empty() {
        builder = builder.header(COOKIE, cookie)
    }
    let payload = match body {
        Value::Null => Body::empty(),
        Value::String(s) => {
            builder = builder
                .method("POST")
                .header(CONTENT_TYPE, "application/x-www-form-urlencoded");
            Body::from(s)
        }
        _ => {
            builder = builder
                .method("POST")
                .header(CONTENT_TYPE, "application/json");
            Body::from(body.to_string())
        }
    };
    let response = app
        .clone()
        .oneshot(builder.body(payload).unwrap())
        .await
        .unwrap();
    let (parts, body) = response.into_parts();
    let bytes = to_bytes(body, 1024 * 1024).await.unwrap();
    Output {
        status: parts.status.as_u16(),
        headers: parts.headers,
        body: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    }
}
fn form(params: &[(&str, &str)]) -> Value {
    Value::String(
        url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(params)
            .finish(),
    )
}

const METADATA: &str = r#"Bearer resource_metadata="https://community.example/.well-known/oauth-protected-resource/mcp""#;

fn tool(name: &str) -> Value {
    json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":name,"arguments":{}}})
}

async fn capabilities(app: &Router, cookie: &str, token: &str) -> Output {
    call(app, "/mcp", cookie, token, tool("get_symbia_capabilities")).await
}

async fn subscribe(app: &Router, token: &str, previous: &str) -> BodyDataStream {
    let mut request = Request::builder()
        .uri("/mcp")
        .header(ACCEPT, "text/event-stream")
        .header("mcp-protocol-version", symbia_mcp::VERSIONS[0]);
    if !token.is_empty() {
        request = request.header(AUTHORIZATION, format!("Bearer {token}"));
    }
    if !previous.is_empty() {
        request = request.header("last-event-id", previous);
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()[CONTENT_TYPE], "text/event-stream");
    assert_eq!(response.headers()[CACHE_CONTROL], "no-store, no-transform");
    assert_eq!(response.headers()["x-accel-buffering"], "no");
    response.into_body().into_data_stream()
}

async fn invalidation(stream: &mut BodyDataStream) -> String {
    let chunk = timeout(Duration::from_secs(3), stream.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let text = std::str::from_utf8(&chunk).unwrap();
    let id = text
        .lines()
        .find_map(|line| line.strip_prefix("id: "))
        .unwrap();
    assert!(uuid::Uuid::parse_str(id).is_ok());
    assert_eq!(
        text,
        format!(
            "event: message\nid: {id}\nretry: 3000\ndata: {{\"jsonrpc\":\"2.0\",\"method\":\"notifications/tools/list_changed\"}}\n\n"
        )
    );
    id.to_owned()
}

#[tokio::test]
async fn anonymous_sse_resynchronizes_without_replay_and_drains_on_shutdown() -> TestResult {
    let pool = PgPool::connect_lazy_with(PgConnectOptions::new());
    pool.close().await;
    let auth = Auth::new(pool, "https://community.example", true)?;
    let (stop, rx) = tokio::sync::watch::channel(false);
    let app = router(auth, Router::new()).layer(axum::Extension(rx));
    let mut first = subscribe(&app, "", "").await;
    let id = invalidation(&mut first).await;
    drop(first);
    let mut resumed = subscribe(&app, "", &id).await;
    assert_ne!(id, invalidation(&mut resumed).await);
    assert!(
        timeout(Duration::from_millis(100), resumed.next())
            .await
            .is_err()
    );
    stop.send_replace(true);
    assert!(
        timeout(Duration::from_secs(1), resumed.next())
            .await?
            .is_none()
    );
    Ok(())
}

#[tokio::test]
async fn mcp_requires_explicit_sse_get_and_valid_credentials() -> TestResult {
    let pool = PgPool::connect_lazy_with(PgConnectOptions::new());
    pool.close().await;
    let auth = Auth::new(pool, "https://community.example", true)?;
    let app = router(auth, Router::new());
    for (header, value, status) in [
        ("accept", "text/html, */*", 405),
        ("accept", "text/event-stream;q=0", 405),
        ("authorization", "Bearer bad", 401),
        ("mcp-protocol-version", "invalid", 400),
        ("x-http-method-override", "POST", 400),
    ] {
        let mut request = Request::builder().uri("/mcp").header(header, value);
        if header != "accept" {
            request = request.header(ACCEPT, "text/event-stream");
        }
        let response = app.clone().oneshot(request.body(Body::empty())?).await?;
        assert_eq!(response.status(), status);
    }
    let denied = call(&app, "/mcp?access_token=bad", "", "", Value::Null).await;
    assert_eq!(denied.status, 400);
    Ok(())
}

// Discovery and OAuth challenges must work without opening a database connection.
#[tokio::test]
async fn anonymous_mcp() -> TestResult {
    let pool = PgPool::connect_lazy_with(PgConnectOptions::new());
    pool.close().await;
    let a = Auth::new(pool, "https://community.example", true)?;
    let app = router(a, Router::new());
    let init = json!({"jsonrpc":"2.0","id":0,"method":"initialize","params":{}});
    let hello = call(&app, "/mcp", "", "", init).await;
    assert_eq!(hello.status, 200);
    assert_eq!(hello.body["result"]["serverInfo"]["name"], "symbia");
    assert_eq!(
        hello.body["result"]["capabilities"]["tools"]["listChanged"],
        true
    );
    let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
    let anonymous = call(&app, "/mcp", "", "", list.clone()).await;
    assert_eq!(anonymous.status, 200);
    let tools = anonymous.body["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 11);
    assert!(
        tools
            .iter()
            .all(|t| symbia_mcp::grants(t["name"].as_str().unwrap()) == ["read"])
    );
    let discovery = capabilities(&app, "", "").await;
    assert_eq!(discovery.status, 200);
    let metadata = &discovery.body["result"]["structuredContent"];
    assert_eq!(metadata["transport"], "http");
    assert_eq!(metadata["versionSource"], "mcpServer");
    assert_eq!(metadata["checkIntervalDays"], 7);
    let names: Vec<_> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(metadata["allowedTools"], json!(names));
    assert!(names.contains(&"get_symbia_capabilities"));
    assert!(names.contains(&"get_symbia_workflow"));
    assert!(names.contains(&"read_symbia"));
    assert_eq!(
        metadata["toolsetHash"],
        symbia_mcp::Options::default().toolset_hash()
    );
    assert!(!metadata["workflowVersion"].is_null());
    let list_meta = &anonymous.body["result"]["_meta"];
    assert_eq!(list_meta["symbia/toolsetHash"], metadata["toolsetHash"]);
    assert_eq!(
        list_meta["symbia/workflowVersion"],
        metadata["workflowVersion"]
    );
    assert!(!metadata.to_string().contains("community.example"));
    assert_eq!(capabilities(&app, "", "malformed").await.status, 401);
    let invalid = call(&app, "/mcp", "", "malformed", list).await;
    assert_eq!(invalid.status, 401);
    assert_eq!(invalid.body["error"], "invalid_token");
    for name in [
        "get_agent_policy",
        "search_experiences",
        "save_experience",
        "propose_contribution",
        "list_tasks",
        "start_attempt",
        "record_attempt",
        "find_attempts",
        "list_attempt_alerts",
    ] {
        let denied = call(&app, "/mcp", "", "", tool(name)).await;
        assert_eq!(denied.status, 401);
        let challenge = denied.headers[WWW_AUTHENTICATE].to_str()?;
        if let [scope] = symbia_mcp::grants(name) {
            assert_eq!(challenge, format!(r#"{METADATA}, scope="{scope}""#));
        } else {
            assert_eq!(challenge, METADATA);
        }
    }
    // Unknown names retain the regular JSON-RPC error and never request OAuth.
    let unavailable = call(&app, "/mcp", "", "", tool("unknown_tool")).await;
    assert_eq!(unavailable.status, 200);
    assert_eq!(unavailable.body["result"]["isError"], true);
    assert!(!unavailable.headers.contains_key(WWW_AUTHENTICATE));
    Ok(())
}

async fn exercise(pool: PgPool) -> TestResult {
    symbia_postgres::migrate(&pool).await?;
    sqlx::query("INSERT INTO users(id,name) VALUES('alice','Alice'),('bob','Bob')")
        .execute(&pool)
        .await?;
    let a = Auth::new(pool.clone(), "https://community.example", true)?;
    let api = Router::new()
        .route(
            "/api/v1/items/{id}",
            get(
                |State(a): State<Auth>, h: HeaderMap, Path(id): Path<String>| async move {
                    assert!(!h.contains_key(COOKIE));
                    let identity = a.resolve(&h).await.unwrap();
                    let owner = identity.map(|i| i.user.id);
                    assert!(a.resolve(&h).await.unwrap().is_none());
                    Json(json!({"owner":owner,"id":id}))
                },
            ),
        )
        .route(
            "/api/v1/agent-policy",
            get(|State(a): State<Auth>, h: HeaderMap| async move {
                assert!(!h.contains_key(COOKIE));
                let identity = a.resolve(&h).await.unwrap().unwrap();
                assert!(a.resolve(&h).await.unwrap().is_none());
                Json(json!({"owner": identity.user.id}))
            }),
        )
        .with_state(a.clone());
    let app = router(a.clone(), api);
    let login = call(&app, "/api/v1/auth/demo", "", "", json!({"userId":"alice"})).await;
    assert_eq!(login.status, 200);
    let sid = login.cookie();
    assert!(sid.starts_with("__Host-symbia_sid="));
    assert!(
        login.headers[SET_COOKIE]
            .to_str()?
            .contains("HttpOnly; SameSite=Lax; Secure")
    );
    for space in ["old", "Personal", "personal ", ""] {
        let invalid = call(
            &app,
            "/api/v1/tokens",
            &sid,
            "",
            json!({"name":"old","scopes":["experience:read"],"space":space}),
        )
        .await;
        assert_eq!(invalid.status, 400);
    }
    assert_eq!(a.tokens("alice").await?, json!([]));
    // Simulate a legacy projection without relaxing the new schema's checks.
    let legacy = sqlx::query(
        "SELECT id,name,role,banned,avatar,'old'::text AS token_id,
            ARRAY['experience:read'] AS scopes,'legacy'::text AS space FROM users WHERE id='alice'",
    )
    .fetch_one(&pool)
    .await?;
    assert!(a.as_identity(Some(legacy))?.is_none());
    let token = call(
        &app,
        "/api/v1/tokens",
        &sid,
        "",
        json!({"name":"stdio","scopes":["read","read"]}),
    )
    .await;
    assert_eq!(token.status, 200);
    let bearer = token.body["token"].as_str().unwrap();
    let mut headers = HeaderMap::new();
    headers.insert(COOKIE, sid.parse()?);
    headers.insert(AUTHORIZATION, "Bearer invalid".parse()?);
    assert!(a.resolve(&headers).await?.is_none());
    headers.insert(AUTHORIZATION, format!("Bearer {bearer}").parse()?);
    let resolved = a.resolve(&headers).await?.unwrap();
    assert_eq!(resolved.scopes.unwrap(), ["read"]);
    assert_eq!(resolved.space, "personal");
    assert_eq!(a.tokens("alice").await?[0]["name"], "stdio");
    let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
    let detail = json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_knowledge","arguments":{"itemId":"k-example"}}});
    // A REST token and an unknown OAuth grant both fail
    // explicitly. A browser login cannot rescue any of these credentials.
    let unknown = format!("mcpa_{}", secret());
    for invalid in [bearer, &unknown] {
        let denied = call(&app, "/mcp", &sid, invalid, detail.clone()).await;
        assert_eq!(denied.status, 401);
        assert!(
            denied.headers[WWW_AUTHENTICATE]
                .to_str()?
                .starts_with(METADATA)
        );
        assert_eq!(denied.body["error"], "invalid_token");
    }
    let anonymous = call(&app, "/mcp", &sid, "", list.clone()).await;
    assert_eq!(anonymous.status, 200);
    assert_eq!(
        anonymous.body["result"]["tools"].as_array().unwrap().len(),
        11
    );
    let guest = capabilities(&app, &sid, "").await;
    assert_eq!(guest.status, 200);
    assert_eq!(guest.body, capabilities(&app, "", "").await.body);
    let public = call(&app, "/mcp", &sid, "", detail.clone()).await;
    let mut public_data = public.body["result"]["structuredContent"].clone();
    assert!(
        public_data
            .as_object_mut()
            .unwrap()
            .remove("symbiaGuide")
            .is_some()
    );
    assert_eq!(public_data, json!({"owner":null,"id":"k-example"}));
    let denied = call(&app, "/mcp", &sid, "", tool("get_agent_policy")).await;
    assert_eq!(denied.status, 401);
    let client=call(&app,"/oauth/register","","",json!({"client_name":"Desktop","redirect_uris":["http://127.0.0.1:40000/cb"],"grant_types":["authorization_code","refresh_token"]})).await;
    assert_eq!(client.status, 201);
    let client = client.body["client_id"].as_str().unwrap();
    let target = a.mcp_resource().unwrap();
    let verifier = secret();
    let redirect = "http://127.0.0.1:40001/cb";
    let params = form(&[
        ("response_type", "code"),
        ("client_id", client),
        ("redirect_uri", redirect),
        ("resource", &target),
        ("code_challenge", &digest(&verifier)),
        ("code_challenge_method", "S256"),
        ("scope", "read experience:read"),
        ("state", "state /? +"),
    ]);
    let path = format!("/oauth/authorize?{}", params.as_str().unwrap());
    let invalid = call(&app, &format!("{path}&space=old"), "", "", Value::Null).await;
    assert_eq!(invalid.status, 400);
    let pending = call(&app, &path, "", "", Value::Null).await;
    assert_eq!(pending.status, 302);
    let handle = pending.headers[LOCATION]
        .to_str()?
        .strip_prefix("/connect/authorize?request=")
        .unwrap();
    let consent = format!("/api/v1/mcp/consent/{handle}");
    let proof = format!("{sid}; {}", pending.cookie());
    let approve = json!({"owner":"alice","scopes":["read","experience:read"],"decision":"approve"});
    assert_eq!(
        call(&app, &consent, &proof, "", approve.clone())
            .await
            .status,
        400
    );
    assert_eq!(
        call(&app, &consent, &sid, "", Value::Null).await.status,
        404
    );
    let preview = call(&app, &consent, &proof, "", Value::Null).await;
    assert_eq!(preview.status, 200);
    assert_eq!(preview.body["clientName"], "Desktop");
    assert_eq!(preview.body["experienceMode"], "manual");
    let mut invalid = approve.clone();
    invalid["space"] = json!("old");
    assert_eq!(call(&app, &consent, &proof, "", invalid).await.status, 400);
    let other = call(&app, "/api/v1/auth/demo", "", "", json!({"userId":"bob"})).await;
    let switched = format!("{}; {}", other.cookie(), pending.cookie());
    assert_eq!(
        call(&app, &consent, &switched, "", Value::Null)
            .await
            .status,
        404
    );
    let approved = call(&app, &consent, &proof, "", approve.clone()).await;
    assert_eq!(approved.status, 200);
    assert_eq!(call(&app, &consent, &proof, "", approve).await.status, 400);
    let dest = Url::parse(approved.body["redirect"].as_str().unwrap())?;
    let query: HashMap<_, _> = dest.query_pairs().collect();
    assert_eq!(query["state"], "state /? +");
    let redeem = |s: &str| {
        form(&[
            ("grant_type", "authorization_code"),
            ("client_id", client),
            ("code", &query["code"]),
            ("code_verifier", s),
            ("resource", &target),
            ("redirect_uri", redirect),
        ])
    };
    let invalid = json!(format!("{}&space=old", redeem(&verifier).as_str().unwrap()));
    assert_eq!(
        call(&app, "/oauth/token", "", "", invalid).await.status,
        400
    );
    assert_eq!(
        call(&app, "/oauth/token", "", "", redeem(&secret()))
            .await
            .status,
        400
    );
    let (x, y) = tokio::join!(
        call(&app, "/oauth/token", "", "", redeem(&verifier)),
        call(&app, "/oauth/token", "", "", redeem(&verifier))
    );
    let (ok, error) = if x.status == 200 { (x, y) } else { (y, x) };
    assert_eq!((ok.status, error.status), (200, 400));
    let access = ok.body["access_token"].as_str().unwrap();
    let refresh = ok.body["refresh_token"].as_str().unwrap();
    assert_eq!(ok.body["scope"], "read experience:read");
    assert_eq!(a.lookup(&digest(access)).await?.unwrap().space, "personal");
    headers.insert(AUTHORIZATION, format!("Bearer {access}").parse()?);
    assert!(a.resolve(&headers).await?.is_none());
    let read = call(&app, "/mcp", &switched, access, detail).await;
    let mut read_data = read.body["result"]["structuredContent"].clone();
    assert!(
        read_data
            .as_object_mut()
            .unwrap()
            .remove("symbiaGuide")
            .is_some()
    );
    assert_eq!(read_data, public_data);
    let policy = call(&app, "/mcp", &switched, access, tool("get_agent_policy")).await;
    assert_eq!(policy.body["result"]["structuredContent"]["owner"], "alice");
    let reader = capabilities(&app, &switched, access).await;
    assert_eq!(reader.status, 200);
    let metadata = &reader.body["result"]["structuredContent"];
    let names = metadata["allowedTools"].as_array().unwrap();
    assert!(names.iter().any(|n| n == "search_experiences"));
    assert!(!names.iter().any(|n| n == "save_experience"));
    assert!(!metadata.to_string().contains("alice"));
    let rotate = |token: &str, scope: &str| {
        form(&[
            ("grant_type", "refresh_token"),
            ("client_id", client),
            ("refresh_token", token),
            ("resource", &target),
            ("scope", scope),
        ])
    };
    let invalid = call(
        &app,
        "/oauth/token",
        "",
        "",
        rotate(refresh, "draft:create"),
    )
    .await;
    assert_eq!(invalid.body["error"], "invalid_scope");
    let mut events = subscribe(&app, access, "").await;
    let initial = invalidation(&mut events).await;
    // Simulate an in-place change to a grant, then invalidate that very
    // credential by rotating it. No reconnect or initialize in between.
    sqlx::query("UPDATE mcp_grants SET scopes=ARRAY['read'] WHERE access_hash=$1")
        .bind(digest(access))
        .execute(&pool)
        .await?;
    assert_ne!(initial, invalidation(&mut events).await);
    assert_eq!(capabilities(&app, "", access).await.body, guest.body);
    sqlx::query(
        "UPDATE mcp_grants SET scopes=ARRAY['read','experience:read'] WHERE access_hash=$1",
    )
    .bind(digest(access))
    .execute(&pool)
    .await?;
    invalidation(&mut events).await;
    assert_eq!(capabilities(&app, "", access).await.body, reader.body);
    let rotated = call(&app, "/oauth/token", "", "", rotate(refresh, "read")).await;
    invalidation(&mut events).await;
    assert!(
        timeout(Duration::from_secs(1), events.next())
            .await?
            .is_none()
    );
    assert_eq!(
        call(&app, "/mcp", "", access, Value::Null).await.status,
        401
    );
    assert_eq!(rotated.status, 200);
    let fresh = rotated.body["access_token"].as_str().unwrap();
    assert_eq!(
        call(&app, "/mcp", "", access, list.clone()).await.status,
        401
    );
    let allowed = call(&app, "/mcp", "", fresh, list.clone()).await;
    assert_eq!(capabilities(&app, "", access).await.status, 401);
    assert_eq!(capabilities(&app, "", fresh).await.body, guest.body);
    assert_eq!(
        allowed.body["result"]["tools"],
        anonymous.body["result"]["tools"]
    );
    let denied = call(&app, "/mcp", &sid, fresh, tool("get_agent_policy")).await;
    assert_eq!(denied.status, 200);
    assert_eq!(denied.body["result"]["isError"], true);
    assert_eq!(
        call(&app, "/oauth/token", "", "", rotate(refresh, "read"))
            .await
            .status,
        400
    );
    assert_eq!(call(&app, "/mcp", "", fresh, list).await.status, 401);
    assert_eq!(capabilities(&app, &sid, fresh).await.status, 401);
    assert_eq!(capabilities(&app, "", "").await.body, guest.body);
    assert_eq!(a.tokens("alice").await?.as_array().unwrap().len(), 1);
    assert_eq!(a.tokens("bob").await?, json!([]));
    assert!(a.proofs.lock().unwrap().is_empty());
    revoke_between_preflight_and_write(&a, client).await?;
    exercise_connection_revocation(&pool).await?;
    Ok(())
}

async fn revoke_between_preflight_and_write(a: &Auth, client: &str) -> TestResult {
    use std::sync::atomic::{AtomicBool, Ordering};
    let access = format!("mcpa_{}", secret());
    sqlx::query("INSERT INTO mcp_grants(id,owner_id,client_id,resource,scopes,access_hash,access_expires,expires_at)
        VALUES($1,'alice',$2,$3,ARRAY['experience:write'],$4,now()+interval '1 hour',now()+interval '1 hour')")
        .bind(format!("mcpg_{}", secret())).bind(client).bind(a.mcp_resource()).bind(digest(&access))
        .execute(&a.pool).await?;
    let final_check = Arc::new(AtomicBool::new(false));
    let observed = final_check.clone();
    let api = Router::new()
        .route(
            "/api/v1/agent-policy",
            get(|State(a): State<Auth>, h: HeaderMap| async move {
                let user = a.resolve(&h).await.unwrap().unwrap();
                assert_eq!(user.scopes.unwrap(), ["experience:write"]);
                sqlx::query("DELETE FROM mcp_grants WHERE id=$1")
                    .bind(user.token_id)
                    .execute(&a.pool)
                    .await
                    .unwrap();
                Json(json!({"mode":"private","canWrite":true}))
            }),
        )
        .route(
            "/api/v1/experiences",
            post(move |State(a): State<Auth>, h: HeaderMap| async move {
                assert!(a.resolve(&h).await.unwrap().is_none());
                observed.store(true, Ordering::SeqCst);
                (
                    StatusCode::UNAUTHORIZED,
                    Json(json!({"error":"Invalid token"})),
                )
            }),
        )
        .with_state(a.clone());
    let app = router(a.clone(), api);
    let list = json!({"jsonrpc":"2.0","id":0,"method":"tools/list"});
    let writer = call(&app, "/mcp", "", &access, list).await;
    let tools = writer.body["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 13);
    assert!(tools.iter().any(|t| t["name"] == "search_knowledge"));
    assert!(tools.iter().any(|t| t["name"] == "save_experience"));
    assert!(tools.iter().any(|t| t["name"] == "get_agent_policy"));
    let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{
        "name":"save_experience",
        "arguments":{"title":"Note", "summary":"Example", "outcome":"unverified"}
    }});
    let output = call(&app, "/mcp", "", &access, request).await;
    assert!(final_check.load(Ordering::SeqCst));
    assert_eq!(output.body["result"]["isError"], true);
    assert!(a.proofs.lock().unwrap().is_empty());
    Ok(())
}

async fn pending(a: &Auth, h: &HeaderMap) -> Result<String> {
    let (state, browser, verifier, claim) = (secret(), secret(), secret(), secret());
    sqlx::query("INSERT INTO auth_pending(state_hash,browser_hash,provider,verifier,session_hash,expires_at)
        VALUES($1,$2,'openrouter',$3,$4,now()+interval '10 minutes')")
        .bind(digest(&state)).bind(digest(&browser)).bind(&verifier)
        .bind(a.session_hash(h)).execute(&a.pool).await?;
    let take = || providers::take_pending(a, h, "openrouter", &state, &browser, &claim);
    assert_eq!(take().await?, Some((verifier, None)));
    assert_eq!(take().await?, None);
    Ok(claim)
}

async fn exercise_custom_connection(
    app: &Router,
    auth: &Auth,
    cookie: &str,
    other: &str,
) -> TestResult {
    let path = "/api/v1/connections";
    let input = json!({
        "provider":"custom","name":"Independent model","key":"fixture-api-key",
        "endpoint":"https://models.example.org/tenant/v1/chat/completions",
        "model":"sample/model","maxCost":0.05,"monthlyLimit":1
    });
    assert_eq!(call(app, path, "", "", input.clone()).await.status, 403);
    for (field, bad) in [
        ("provider", json!("openrouter")),
        ("model", json!(" ")),
        ("key", json!("contains spaces")),
        ("endpoint", json!("http://models.example.org/")),
        ("endpoint", json!("https://127.0.0.1/")),
        ("maxCost", json!(2)),
        ("maxCost", Value::Null),
        ("monthlyLimit", Value::Null),
        ("monthlyLimit", json!(0)),
        ("monthlyLimit", json!("Unlimited")),
    ] {
        let mut invalid = input.clone();
        invalid[field] = bad;
        let res = call(app, path, cookie, "", invalid).await;
        assert_eq!(res.status, 400);
        assert!(!res.body.to_string().contains("fixture-api-key"));
    }
    let out = call(app, path, cookie, "", input.clone()).await;
    assert_eq!(out.status, 200);
    let id = out.body["id"].as_str().unwrap();
    assert_eq!(out.body, json!({"id":id}));
    let listed = auth.connections("gh-123").await?;
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0]["provider"], "custom");
    assert_eq!(listed[0]["host"], "models.example.org");
    assert_eq!(listed[0]["reservation"], 0.05);
    assert_eq!(listed[0]["models"], json!(["sample/model"]));
    assert!(!listed.to_string().contains("fixture-api-key"));
    assert!(!listed.to_string().contains("/tenant/"));
    let mut db = auth.pool.acquire().await?;
    let loaded = auth.load(&mut db, "gh-123", id, true).await?.unwrap();
    assert!(loaded.provider.is_custom());
    assert_eq!(loaded.provider.endpoint, input["endpoint"]);
    assert_eq!(loaded.key.as_deref(), Some("fixture-api-key"));
    assert!(!loaded.revision.contains("fixture-api-key"));
    assert!(!loaded.revision.contains("models.example.org"));
    assert!(auth.load(&mut db, "gh-124", id, false).await?.is_none());

    // A subsequent lockdown also disables existing grants and background loads.
    let mut restricted = Auth::new(auth.pool.clone(), "https://community.example", true)?;
    Arc::get_mut(&mut restricted.config).unwrap().master = Some([1; 32]);
    restricted.demo = false;
    let locked = router(restricted.clone(), Router::new());
    assert_eq!(
        call(&locked, path, cookie, "", input.clone()).await.status,
        403
    );
    assert!(
        restricted
            .load(&mut db, "gh-123", id, true)
            .await?
            .is_none()
    );
    assert_eq!(restricted.connections("gh-123").await?[0]["ready"], false);
    drop(db);

    sqlx::query(
        "INSERT INTO knowledge_rules(owner,connection_id,model,grant_version,policy_revision)
        SELECT id,$1,'sample/model','fixture',model_policy_revision FROM users WHERE id='gh-123'",
    )
    .bind(id)
    .execute(&auth.pool)
    .await?;
    let has_rule = || {
        sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT FROM knowledge_rules WHERE owner='gh-123')",
        )
        .fetch_one(&auth.pool)
    };
    let unlink = format!("{path}/{id}/disconnect");
    assert_eq!(call(app, &unlink, other, "", json!({})).await.status, 404);
    assert!(has_rule().await?);
    assert_eq!(call(app, &unlink, cookie, "", json!({})).await.status, 200);
    assert!(!has_rule().await?);
    assert_eq!(auth.connections("gh-123").await?, json!([]));
    for mut body in [
        input,
        json!({"provider":"openrouter","key":"manual-key","name":"Other"}),
    ] {
        body["monthlyLimit"] = json!("unlimited");
        let created = call(app, path, cookie, "", body).await;
        assert_eq!(created.status, 200);
        let id = created.body["id"].as_str().unwrap();
        let listed = auth.connections("gh-123").await?;
        assert_eq!(listed[0]["monthlyLimit"], "unlimited");
        assert_eq!(listed[0]["ready"], true);
        assert!(!listed.to_string().contains("-key"));
        let mut db = auth.pool.acquire().await?;
        let grant = auth.load(&mut db, "gh-123", id, false).await?.unwrap();
        assert_eq!(grant.monthly_limit, MonthlyLimit::Unlimited);
        assert!(grant.provider.max_cost.is_sign_positive());
        drop(db);
        let unlink = format!("{path}/{id}/disconnect");
        assert_eq!(call(app, &unlink, cookie, "", json!({})).await.status, 200);
    }
    Ok(())
}

async fn exercise_connection_revocation(pool: &PgPool) -> TestResult {
    // Use a generated session and fixture key, without reading any deployed configuration.
    let mut a = Auth::new(pool.clone(), "https://community.example", true)?;
    Arc::get_mut(&mut a.config).unwrap().master = Some([1; 32]);
    Arc::get_mut(&mut a.config).unwrap().allow_custom = true;
    a.demo = false;
    sqlx::query("INSERT INTO users(id,name) VALUES('gh-123','Synthetic profile'),('gh-124','Other profile')")
        .execute(pool)
        .await?;
    let app = router(a.clone(), Router::new());
    async fn fresh_browser(a: &Auth, owner: &str) -> HeaderMap {
        let (_, cookie) = a.login(&HeaderMap::new(), owner).await.unwrap().unwrap();
        let mut h = HeaderMap::new();
        h.insert(COOKIE, cookie.split(';').next().unwrap().parse().unwrap());
        h
    }
    let first = fresh_browser(&a, "gh-123").await;
    let second = fresh_browser(&a, "gh-123").await;
    let other = fresh_browser(&a, "gh-124").await;
    exercise_custom_connection(&app, &a, first[COOKIE].to_str()?, other[COOKIE].to_str()?).await?;
    let mut ambiguous = first.clone();
    ambiguous.append(COOKIE, second[COOKIE].clone());
    assert!(a.resolve(&ambiguous).await?.is_none());
    assert!(a.session_transaction(&ambiguous).await.is_err());
    let claim = pending(&a, &first).await?;
    assert!(a.link_router(&second, &claim, "fixture").await.is_err());
    a.link_router(&first, &claim, "fixture").await?;
    assert!(a.link_router(&first, &claim, "again").await.is_err());
    // The OAuth ID belongs to the account. Refreshing one grant must not
    // replace another member's credential or the same member's manual key.
    let claim = pending(&a, &other).await?;
    a.link_router(&other, &claim, "other-key").await?;
    let manual = call(
        &app,
        "/api/v1/connections",
        first[COOKIE].to_str()?,
        "",
        json!({"provider":"openrouter","key":"manual-key","name":"Independent","monthlyLimit":1}),
    )
    .await;
    assert_eq!(manual.status, 200);
    let id = manual.body["id"].as_str().unwrap();
    let claim = pending(&a, &first).await?;
    a.link_router(&first, &claim, "rotated-key").await?;
    let listed = a.connections("gh-123").await?;
    assert_eq!(listed.as_array().unwrap().len(), 2);
    assert_eq!(listed[0]["id"], "openrouter");
    assert_eq!(listed[0]["ready"], true);
    assert!(listed[0]["monthlyLimit"].is_null());
    assert_eq!(listed[1]["id"], id);
    assert_eq!(listed[1]["monthlyLimit"].as_f64(), Some(1.0));
    assert!(!listed.to_string().contains("-key"));
    let mut db = pool.acquire().await?;
    assert_eq!(
        a.load(&mut db, "gh-123", "openrouter", false)
            .await?
            .unwrap()
            .key
            .as_deref(),
        Some("rotated-key")
    );
    assert!(a.load(&mut db, "gh-124", id, false).await?.is_none());
    let delayed = pending(&a, &first).await?;
    let disconnected = call(
        &app,
        "/api/v1/connections/openrouter/disconnect",
        second[COOKIE].to_str()?,
        "",
        json!({}),
    )
    .await;
    assert_eq!(disconnected.status, 200);
    assert!(a.link_router(&first, &delayed, "late").await.is_err());
    let delayed = pending(&a, &first).await?;
    let logged_out = call(
        &app,
        "/api/v1/logout",
        first[COOKIE].to_str()?,
        "",
        json!({}),
    )
    .await;
    assert_eq!(logged_out.status, 200);
    assert!(a.link_router(&first, &delayed, "late").await.is_err());
    assert!(
        a.load(&mut db, "gh-123", "openrouter", false)
            .await?
            .is_none()
    );
    assert_eq!(
        a.load(&mut db, "gh-123", id, false)
            .await?
            .unwrap()
            .key
            .as_deref(),
        Some("manual-key")
    );
    assert_eq!(
        a.load(&mut db, "gh-124", "openrouter", false)
            .await?
            .unwrap()
            .key
            .as_deref(),
        Some("other-key")
    );
    drop(db);
    let path = format!("/api/v1/connections/{id}/disconnect");
    assert_eq!(
        call(&app, &path, other[COOKIE].to_str()?, "", json!({}))
            .await
            .status,
        404
    );
    assert_eq!(
        call(&app, &path, second[COOKIE].to_str()?, "", json!({}))
            .await
            .status,
        200
    );
    assert_eq!(a.connections("gh-123").await?, json!([]));
    Ok(())
}
