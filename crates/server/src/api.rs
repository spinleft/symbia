use super::*;
use axum::body::{Body, HttpBody};
use symbia_app::{Action, Actor};
use symbia_contracts::route;
use symbia_domain::parse;
use symbia_postgres as pg;

const SMALL_BODY: usize = 128 * 1024;
// Bound memory before buffering potentially large image requests. The image
// codec's own semaphore starts only once parsing and validation have finished.
static IMAGE_REQUESTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

async fn read_image_post(route: &str, body: Body) -> Result<Value> {
    let bytes = tokio::time::timeout(
        Duration::from_secs(120),
        axum::body::to_bytes(body, symbia_images::ITEM_REQUEST_LIMIT),
    )
    .await
    .map_err(|_| Problem::new(408, "Image upload timed out"))?
    .map_err(|_| Problem::new(413, "Invalid request"))?;
    let route = route.to_owned();
    tokio::task::spawn_blocking(move || {
        // The extra bytes are for base64, which contains none of these
        // delimiters. Bound the number of JSON nodes before allocating a
        // Value for each one. Even counting delimiters in strings, all
        // permitted non-image fields combined fit well below this bound.
        if bytes
            .iter()
            .filter(|&&b| matches!(b, b',' | b'[' | b'{'))
            .nth(SMALL_BODY)
            .is_some()
        {
            return Err(Problem::new(413, "Invalid request"));
        }
        let raw = serde_json::from_slice(&bytes).map_err(|_| Problem::invalid())?;
        drop(bytes);
        parse(&route, &raw)
    })
    .await
    .map_err(|_| Problem::unavailable())?
}

fn scope(route: &str, method: &str) -> &'static str {
    match (route, method) {
        ("/agent-policy", "get") => "policy",
        ("/proposals", "post") => "draft:create",
        ("/experiences/search", _) => "experience:read",
        ("/experiences", _) => "experience:write",
        ("/attempts/search" | "/attempts/alerts", _) => "attempt:read",
        ("/attempts" | "/attempts/{id}/record" | "/attempts/mode", _) => "attempt:write",
        ("/tasks", "get") => "tasks",
        (
            "/graph"
            | "/search"
            | "/items"
            | "/items/{id}"
            | "/items/{id}/progress"
            | "/practices/{id}"
            | "/public-answers/{id}"
            | "/questions"
            | "/feed"
            | "/changes",
            "get",
        )
        | ("/practices/search", "post") => "read",
        _ => "session",
    }
}
fn require(user: Option<&Identity>, h: &HeaderMap, scope: &str) -> Result<()> {
    if h.contains_key(header::AUTHORIZATION) {
        check(
            user.is_some_and(|m| m.scopes.is_some()),
            401,
            "Invalid token",
        )?;
    }
    if let Some(scopes) = user.and_then(|m| m.scopes.as_ref()) {
        check(scope != "session", 403, "Browser session required")?;
        check(
            scope == "policy" || scopes.iter().any(|x| x == scope),
            403,
            "Missing scope",
        )?;
    }
    Ok(())
}

pub async fn handle(State(site): State<Site>, request: Request) -> Result<Response> {
    let (parts, body) = request.into_parts();
    let h = &parts.headers;
    let method = if parts.method == Method::HEAD {
        "get".to_string()
    } else {
        parts.method.as_str().to_ascii_lowercase()
    };
    let path = parts
        .uri
        .path()
        .strip_prefix("/api/v1")
        .ok_or_else(Problem::invalid)?;
    let mut params = HashMap::new();
    for (k, v) in url::form_urlencoded::parse(parts.uri.query().unwrap_or_default().as_bytes()) {
        check(
            params.insert(k.into_owned(), v.into_owned()).is_none(),
            400,
            "Invalid request",
        )?;
    }
    if path == "/openapi.json" && method == "get" {
        check(params.is_empty(), 400, "Invalid request")?;
        return Ok((
            [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
            include_str!("../../contracts/openapi.json"),
        )
            .into_response());
    }
    let (template, target) = route(&method, path, &params)?;
    let route = template.as_str();
    let verb = method.as_str();
    // Match literal route segments before decoding the single dynamic identifier.
    // The rate limiter and the permission table must see the same operation.
    let decoded = percent_encoding::percent_decode_str(&target)
        .decode_utf8()
        .map_err(|_| Problem::invalid())?;
    check(!decoded.contains(['/', '\\', '\0']), 400, "Invalid request")?;
    let path = if target.is_empty() {
        path.to_owned()
    } else {
        path.replacen(&target, &decoded, 1)
    };
    let target = decoded.into_owned();
    let permission = scope(route, verb);
    let public = permission == "read" || matches!(route, "/state" | "/tasks" | "/images/{id}");
    if site.readonly {
        check(
            verb == "get"
                && public
                && !h.contains_key(header::AUTHORIZATION)
                && !h.contains_key(header::COOKIE),
            403,
            "Read-only comparison",
        )?;
    }
    if route == "/images/{id}" {
        let image = pg::image(&site.pool, &target).await?;
        return Ok(([(header::CONTENT_TYPE, "image/webp")], image).into_response());
    }
    let (member, cookie) = if site.readonly {
        (None, None)
    } else if route == "/state" {
        site.auth.resolve_state(h).await?
    } else {
        (site.auth.resolve(h).await?, None)
    };
    require(member.as_ref(), h, permission)?;
    let m = member.as_ref();
    if let Some(expected) = header_value(h, "x-symbia-account") {
        check(
            m.is_some_and(|m| m.scopes.is_none() && m.user.id == expected),
            409,
            "Account changed",
        )?;
    }
    let admin = m.is_some_and(|m| m.user.role == "admin" && m.scopes.is_none() && !m.user.banned);
    if !public {
        let user = m.ok_or_else(|| Problem::new(401, "Please sign in"))?;
        check(!user.user.banned, 403, "Suspended")?;
    }
    let actor = m.map(|m| Actor {
        owner: &m.user.id,
        connection: m.token_id.as_deref().unwrap_or("web"),
        space: &m.space,
        admin,
        session: m.scopes.is_none(),
        can_read_experiences: m
            .scopes
            .as_ref()
            .is_none_or(|s| s.iter().any(|v| v == "experience:read")),
    });
    if route == "/draft-images/{id}" {
        let owner = &m
            .ok_or_else(|| Problem::new(401, "Please sign in"))?
            .user
            .id;
        let image = symbia_app::pending::image(&site.pool, owner, &target).await?;
        return Ok((
            [
                (header::CONTENT_TYPE, "image/webp"),
                (header::CACHE_CONTROL, "private, no-store"),
                (
                    header::HeaderName::from_static("cross-origin-resource-policy"),
                    "same-origin",
                ),
            ],
            image,
        )
            .into_response());
    }
    let image_post = verb == "post"
        && matches!(
            route,
            "/items" | "/items/{id}/edit" | "/drafts/{id}/review" | "/proposals/{id}/review"
        );
    let large_item = image_post
        && body
            .size_hint()
            .upper()
            .is_none_or(|n| n > SMALL_BODY as u64);
    let _upload_slot = if large_item {
        Some(
            IMAGE_REQUESTS
                .try_acquire()
                .map_err(|_| Problem::new(429, "Image uploads busy"))?,
        )
    } else {
        None
    };
    let mut data = if large_item {
        read_image_post(route, body).await?
    } else if verb == "post" {
        let bytes = axum::body::to_bytes(body, SMALL_BODY)
            .await
            .map_err(|_| Problem::new(413, "Invalid request"))?;
        let raw = serde_json::from_slice(&bytes).map_err(|_| Problem::invalid())?;
        parse(route, &raw).map_err(|e| {
            if route == "/practices/search" {
                Problem::new(400, "Invalid search")
            } else {
                e
            }
        })?
    } else {
        Value::Null
    };
    let key = header_value(h, "idempotency-key");
    if route == "/ask" && site.demo && data["connectionId"] == symbia_identity::LOCAL_INTERACTIVE {
        check(
            site.local_search.is_some()
                && local_browser(h)
                && header_value(h, "x-symbia-account") == Some("alice")
                && m.is_some_and(|member| member.scopes.is_none() && member.user.id == "alice"),
            403,
            "Local interactive session required",
        )?;
    }
    check(
        h.get_all("idempotency-key").iter().count() <= 1
            && (!h.contains_key("idempotency-key") || key.is_some()),
        400,
        "Invalid request",
    )?;
    if image_post
        && data["images"]
            .as_array()
            .is_some_and(|images| !images.is_empty())
    {
        check(
            !matches!(route, "/drafts/{id}/review" | "/proposals/{id}/review")
                || data["action"] == "edit",
            400,
            "Save draft images before approving",
        )?;
        check(
            actor.as_ref().is_some_and(|a| a.session),
            403,
            "Images require a browser session",
        )?;
        symbia_images::prepare(&mut data).await?;
    }
    // The private library supplies a strong revision tag on edits and deletions.
    // Apply it inside the same transaction as the mutation, never on a prior read.
    if matches!(route, "/experiences/{id}" | "/experiences/{id}/edit")
        && h.contains_key(header::IF_MATCH)
    {
        let revision = h
            .get(header::IF_MATCH)
            .and_then(|tag| tag.to_str().ok())
            .and_then(|tag| tag.strip_prefix('"')?.strip_suffix('"'))
            .and_then(|raw| {
                raw.parse::<i32>()
                    .ok()
                    .filter(|n| *n > 0 && raw == n.to_string())
            })
            .filter(|_| h.get_all(header::IF_MATCH).iter().count() == 1)
            .ok_or_else(Problem::invalid)?;
        data["expectedRevision"] = json!(revision);
    }
    let action = Action {
        route,
        target: &target,
        data: &data,
        key,
        demo: site.demo,
    };
    let mut value = match (route, verb) {
        ("/graph", "get") => pg::graph::query(&site.pool, &params).await?,
        (
            "/ask"
            | "/automations"
            | "/projects"
            | "/projects/{id}/sources"
            | "/rules/preview"
            | "/rules"
            | "/rules/{id}/pause"
            | "/automation-jobs/{id}/retry"
            | "/drafts/{id}/review"
            | "/projects/{id}"
            | "/project-sources/{id}"
            | "/rules/{id}"
            | "/drafts/{id}",
            _,
        ) => {
            symbia_personal::dispatch(
                &site.pool,
                &site.auth,
                m.ok_or_else(|| Problem::new(401, "Please sign in"))?,
                &action,
            )
            .await?
        }
        ("/public-answers", "post") => {
            symbia_inference::answer(&site.pool, &site.budget, &m.unwrap().user.id, &data, key)
                .await?
        }
        ("/state", "get") => state(&site, m, admin).await?,
        ("/tasks", "get") => {
            json!({"tasks":pg::tasks(&mut *site.pool.acquire().await?,actor.as_ref().map(|a|a.owner),admin).await?})
        }
        ("/practices/search", _) => pg::search_practices(&site.pool, &data).await?,
        (_, "get") if permission == "read" => {
            if route == "/changes" && h.contains_key(header::AUTHORIZATION) {
                check(m.is_some_and(|m| !m.user.banned), 403, "Suspended")?;
            }
            let result = pg::query_with_discussion(
                &site.pool,
                &path,
                &params,
                site.local_analysis.is_some(),
                site.discussion_budget().discussion_enabled(),
            )
            .await?;
            if route == "/search"
                && params.get("view").is_some_and(|v| v == "agent")
                && let Some(query) = params.get("q")
            {
                connect_probe::observe(&site, query);
            }
            result
        }
        ("/attempts/alerts", "get") => {
            check(
                params.get("after").is_none_or(|s| !s.is_empty()),
                400,
                "Invalid request",
            )?;
            symbia_app::alerts(
                &mut *site.pool.acquire().await?,
                &m.unwrap().user.id,
                params.get("after").map(String::as_str).unwrap_or(""),
            )
            .await?
        }
        ("/proposals", "get") => {
            symbia_app::proposals::list(&mut *site.pool.acquire().await?, &m.unwrap().user.id)
                .await?
        }
        ("/agent-policy" | "/attempts/mode", "get") => {
            let user = m.unwrap();
            let mode: String = sqlx::query_scalar("SELECT experience_mode FROM users WHERE id=$1")
                .bind(&user.user.id)
                .fetch_one(&site.pool)
                .await?;
            let can = |s: &str| {
                user.scopes
                    .as_ref()
                    .is_none_or(|v| v.iter().any(|x| x == s))
            };
            if route == "/attempts/mode" {
                json!({"canWrite":mode!="off"})
            } else {
                json!({"mode":mode,"space":user.space,"scopes":user.scopes,
                    "canWrite":mode=="private" && can("experience:write"),"canRead":can("experience:read"),
                    "canPropose":user.scopes.is_some() && can("draft:create")})
            }
        }
        ("/admin", "get") => {
            check(admin, 403, "Moderator required")?;
            let mut v = symbia_app::dashboard(&site.pool).await?;
            v.as_object_mut().unwrap().extend(
                site.local_search
                    .as_ref()
                    .unwrap_or(&site.budget)
                    .info(&site.pool)
                    .await?
                    .as_object()
                    .unwrap()
                    .clone(),
            );
            v
        }
        ("/model-runs", "get") => {
            json!({"runs":symbia_app::runs(&site.pool,&m.unwrap().user.id).await?})
        }
        (_, "post" | "delete") => {
            symbia_app::mutate(
                &site.pool,
                &actor.ok_or_else(|| Problem::new(401, "Please sign in"))?,
                action,
            )
            .await?
        }
        _ => return Err(Problem::new(503, "Operation unavailable on this instance")),
    };
    if !site.readonly && (route == "/state" || (verb != "get" && !route.ends_with("/search"))) {
        site.wake.both();
    }
    if route == "/items/{id}/progress" && value["pending"] == true && !site.readonly {
        site.wake.0.notify_one();
    }
    if route == "/automations" && !site.readonly {
        site.wake.1.notify_one();
    }
    // The stdio bridge requests current advice in the same response, even
    // when its executable predates a change to the site's workflow.
    if header_value(h, "x-symbia-guide") == Some("1") {
        let tool = match (route, verb) {
            ("/agent-policy", "get") => "get_agent_policy",
            ("/search", "get") if params.contains_key("view") => "search_knowledge",
            ("/search", "get") => "find_similar_cases",
            ("/items/{id}", "get") => "get_knowledge",
            ("/items/{id}/progress", "get") => "get_discussion_progress",
            ("/experiences/search", "post") => "search_experiences",
            ("/attempts/search", "post") => "find_attempts",
            ("/attempts/alerts", "get") => "list_attempt_alerts",
            ("/tasks", "get") => "list_tasks",
            ("/changes", "get") => "list_public_changes",
            ("/graph", "get") => "explore_graph",
            ("/questions", "get") => "list_questions",
            ("/practices/search", "post") => "search_practices",
            _ => "",
        };
        symbia_mcp::workflow::attach(tool, &mut value);
    }
    let mut response = Json(value).into_response();
    if let Some(c) = cookie {
        response.headers_mut().insert(
            header::SET_COOKIE,
            c.parse().map_err(|_| Problem::unavailable())?,
        );
    }
    Ok(response)
}

async fn state(site: &Site, m: Option<&Identity>, admin: bool) -> Result<Value> {
    let owner = m.map(|m| m.user.id.as_str());
    let mut db = site.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *db)
        .await?;
    let mut v = pg::state(&mut db, owner, admin, site.demo).await?;
    if let Some(m) = m {
        v["user"] = json!(m.user);
        symbia_app::account(&mut db, &m.user.id, &mut v).await?;
    }
    db.commit().await?;
    if site.local_search.is_some() {
        v["localSearchModel"] = json!(env::var("PUBLIC_LLM_MODEL").unwrap_or_default());
        v["localPostAnalysis"] = json!(site.local_analysis.is_some());
    }
    if let Some(u) = owner {
        if site.local_search.is_some()
            && let Some(connection) = site.auth.interactive_connection(u)
        {
            v["interactiveConnection"] = connection;
        }
        v["tokens"] = site.auth.tokens(u).await?;
        v["connections"] = site.auth.connections(u).await?;
        v["personalReady"] = json!(
            v["connections"]
                .as_array()
                .is_some_and(|cs| cs.iter().any(|c| c["ready"] == true))
        );
        v["modelProviders"] = site.auth.providers();
        v["customModelsEnabled"] = json!(site.auth.custom_models_enabled());
    }
    if !site.readonly
        && let Some(resource) = site.auth.mcp_resource()
    {
        v["mcpResource"] = json!(resource);
    }
    let answers = if site.readonly {
        "disabled"
    } else {
        site.budget
            .answer_status(&mut *site.pool.acquire().await?, owner.unwrap_or_default())
            .await?
    };
    v["answersReady"] = json!(answers == "ready");
    v["answersStatus"] = json!(answers);
    v["publicReady"] = json!(!site.readonly && site.budget.ready());
    v["discussionAnalysis"] = json!(site.discussion_budget().discussion_enabled());
    v["modelsEnabled"] =
        json!(site.demo || env_set("ENCRYPTION_KEY") || v["personalReady"] == true);
    v["githubReady"] =
        json!(!site.readonly && env_set("GITHUB_CLIENT_ID") && env_set("GITHUB_CLIENT_SECRET"));
    v["nativeSessions"] = json!(!site.readonly && site.auth.native_sessions_enabled());
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn image_posts_reserve_extra_space_for_base64_only() {
        // Two files whose combined request is larger than the old 9 MiB cap.
        let data = "A".repeat(5 * 1024 * 1024);
        let body =
            format!(r#"{{"title":"post","images":[{{"data":"{data}"}},{{"data":"{data}"}}]}}"#);
        let item = read_image_post("/items", Body::from(body)).await.unwrap();
        assert_eq!(item["images"][1]["data"], data);
        let edit = json!({"expectedVersion":2,"title":"edit","body":"text",
            "images":[{"id":"existing"},{"data":"A".repeat(SMALL_BODY)}]});
        let edited = read_image_post("/items/{id}/edit", Body::from(edit.to_string()))
            .await
            .unwrap();
        assert_eq!(edited["expectedVersion"], 2);
        assert_eq!(edited["images"][0]["id"], "existing");
        let text = json!({"title":"Candidate","body":"Reviewed body"});
        let proposal =
            json!({"action":"edit","revision":1,"images":edit["images"],"publicPayload":text});
        let draft = json!({"action":"edit","revision":1,"images":edit["images"],
            "title":text["title"],"body":text["body"]});
        for (route, change) in [
            ("/proposals/{id}/review", proposal),
            ("/drafts/{id}/review", draft),
        ] {
            let saved = read_image_post(route, Body::from(change.to_string()))
                .await
                .unwrap();
            assert_eq!(saved["images"], edited["images"]);
        }
        let many_entries = format!("[{}0]", "0,".repeat(SMALL_BODY));
        let error = read_image_post("/items", Body::from(many_entries))
            .await
            .unwrap_err();
        assert_eq!(error.status, 413);
    }
}
