//! Local OAuth servers exercise the real redirect, code exchange and session SQL.
//! Compiled only for unit tests. No endpoint override exists in release builds.
use super::*;
use axum::{Form, body::Body, http::Request};
use tower::ServiceExt;
mod support {
    include!("../../../postgres/tests/support/mod.rs");
}
tokio::task_local! {pub(super) static MOCK: std::net::SocketAddr;}
tokio::task_local! {static NEW_ACCOUNT: ();}
pub(super) fn route(mut req: reqwest::Request) -> reqwest::Request {
    if let Ok(addr) = MOCK.try_with(|a| *a) {
        let path = match req.url().as_str() {
            "https://github.com/login/oauth/access_token" => "/token",
            "https://api.github.com/user" if NEW_ACCOUNT.try_with(|_| ()).is_ok() => "/new-user",
            "https://api.github.com/user" => "/user",
            "https://openrouter.ai/api/v1/auth/keys" => "/keys",
            _ => panic!("Unexpected provider"),
        };
        *req.url_mut() = format!("http://{addr}{path}").parse().unwrap();
    }
    req
}
#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn browser_exchange() {
    support::isolated(|pool| async move {
        symbia_postgres::migrate(&pool).await.unwrap();
        let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = socket.local_addr().unwrap();
        let api = Router::new()
            .route(
                "/token",
                post(|Form(d): Form<HashMap<String, String>>| async move {
                    assert_eq!(d["client_id"], "test-client");
                    assert_eq!(d["client_secret"], "test-secret");
                    assert_eq!(
                        d["redirect_uri"],
                        "https://test.invalid/api/v1/auth/github/callback"
                    );
                    assert_eq!(d["code"], digest(&d["code_verifier"]));
                    Json(json!({"access_token":"fixture"}))
                }),
            )
            .route(
                "/user",
                get(|h: HeaderMap| async move {
                    assert_eq!(h[AUTHORIZATION], "Bearer fixture");
                    Json(json!({"login":"member_fixture","id":7721,
                        "avatar_url":"https://avatars.githubusercontent.com/u/7721"}))
                }),
            )
            .route(
                "/new-user",
                get(|h: HeaderMap| async move {
                    assert_eq!(h[AUTHORIZATION], "Bearer fixture");
                    Json(json!({"login":"<script>alert(1)</script>","id":7722}))
                }),
            )
            .route(
                "/keys",
                post(|Json(d): Json<Value>| async move {
                    assert_eq!(d["code"], digest(d["code_verifier"].as_str().unwrap()));
                    assert_eq!(d["code_challenge_method"], "S256");
                    Json(json!({"key":"local-fixture-only"}))
                }),
            );
        let worker = tokio::spawn(async move { axum::serve(socket, api).await.unwrap() });
        MOCK.scope(addr, async {
            exercise(pool.clone()).await;
            NEW_ACCOUNT.scope((), native_exchange(pool)).await;
        })
        .await;
        worker.abort();
    })
    .await;
}

async fn native_exchange(pool: PgPool) {
    let auth = Auth::new(pool.clone(), "https://test.invalid", false).unwrap();
    let api = router()
        .merge(native_consent::router())
        .with_state(auth.clone());
    let call = |path: String, cookies: &str| {
        api.clone().oneshot(
            Request::builder()
                .uri(path)
                .header(COOKIE, cookies)
                .body(Body::empty())
                .unwrap(),
        )
    };
    let id = secret();
    sqlx::query(
        "INSERT INTO native_logins(id,proof_hash,bind_hash,code_hash,expires_at)
         VALUES($1,$2,$3,$4,now()+interval '5 minutes')",
    )
    .bind(&id)
    .bind(digest(&secret()))
    .bind(digest(&secret()))
    .bind(digest("ABCD2345"))
    .execute(&pool)
    .await
    .unwrap();
    let begin = format!("/native/github/{id}");
    let landing = format!("/native/authorize/{id}");
    for cancel in [true, false] {
        let start = call(begin.clone(), "").await.unwrap();
        let location = Url::parse(start.headers()[LOCATION].to_str().unwrap()).unwrap();
        let fields: HashMap<_, _> = location.query_pairs().collect();
        assert_eq!(fields["prompt"], "select_account");
        assert!(!location.as_str().contains(&id));
        let proof = start.headers()[SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap();
        let result = if cancel {
            "error=access_denied".into()
        } else {
            format!("code={}", fields["code_challenge"])
        };
        let callback = format!(
            "/api/v1/auth/github/callback?state={}&{result}&next=https://evil.invalid",
            fields["state"]
        );
        let response = call(callback.clone(), proof).await.unwrap();
        assert_eq!(response.headers()[LOCATION], landing);
        let replay = call(callback, proof).await.unwrap();
        assert_eq!(replay.headers()[LOCATION], "/?authError=invalid_state");
        let cookie = response.headers()[SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap();
        let page = call(landing.clone(), cookie).await.unwrap();
        let bytes = axum::body::to_bytes(page.into_body(), 8192).await.unwrap();
        let html = std::str::from_utf8(&bytes).unwrap();
        assert!(!html.contains("ABCD2345"));
        if cancel {
            assert!(html.contains("登录已取消"));
            assert!(!html.contains("data-account"));
            continue;
        }
        assert!(html.contains("&lt;script&gt;"));
        assert!(html.contains("gh-7722"));
        let owner: String = sqlx::query_scalar(
            "SELECT first_login_owner FROM native_logins
             WHERE id=$1 AND first_login AND approved_session IS NULL AND NOT denied",
        )
        .bind(&id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(owner, "gh-7722");
    }
    // A different browser account must never inherit the new account's onboarding.
    let (_, other) = auth
        .login(&HeaderMap::new(), "gh-7721")
        .await
        .unwrap()
        .unwrap();
    let approve = Request::post("/native/approve")
        .header(ORIGIN, &auth.origin)
        .header("x-symbia-account", "gh-7721")
        .header(COOKIE, other.split(';').next().unwrap())
        .header(CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({"id": id, "code":"abcd-2345", "approve":true}).to_string(),
        ))
        .unwrap();
    assert_eq!(api.oneshot(approve).await.unwrap().status(), StatusCode::OK);
    let first: bool = sqlx::query_scalar(
        "SELECT first_login FROM native_logins WHERE id=$1 AND approved_session IS NOT NULL",
    )
    .bind(id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(!first);
}

async fn exercise(pool: PgPool) {
    let mut auth = Auth::new(pool.clone(), "https://test.invalid", false).unwrap();
    Arc::get_mut(&mut auth.config).unwrap().master = Some([42; 32]);
    let api = router().with_state(auth.clone());
    let call = |path: String, cookies: String| {
        let request = Request::builder()
            .uri(path)
            .header(COOKIE, cookies)
            .body(Body::empty())
            .unwrap();
        api.clone().oneshot(request)
    };
    let mut session = String::new();
    for (provider, deny) in [
        ("github", true),
        ("github", false),
        ("github", false),
        ("openrouter", false),
    ] {
        let path = format!("/api/v1/auth/{provider}");
        let begin = call(path.clone(), session.clone()).await.unwrap();
        assert_eq!(begin.status(), StatusCode::FOUND);
        let url = Url::parse(begin.headers()[LOCATION].to_str().unwrap()).unwrap();
        let fields: HashMap<_, _> = url.query_pairs().collect();
        assert_eq!(fields["code_challenge_method"], "S256");
        let proof = begin.headers()[SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap();
        let old = format!("{proof}; {session}");
        if deny {
            let path = format!(
                "{path}/callback?state={}&error=access_denied&error_description=private",
                fields["state"]
            );
            let denied = call(path.clone(), old.clone()).await.unwrap();
            assert_eq!(denied.headers()[LOCATION], "/?authError=access_denied");
            let replay = call(path, old).await.unwrap();
            assert_eq!(replay.headers()[LOCATION], "/?authError=invalid_state");
            continue;
        }
        let target = format!(
            "{path}/callback?state={}&code={}",
            fields["state"], fields["code_challenge"]
        );
        let wrong = call(target.clone(), format!("{}=invalid", auth.name(provider)))
            .await
            .unwrap();
        assert_eq!(wrong.headers()[LOCATION], "/?authError=invalid_state");
        let ok = call(target.clone(), old.clone()).await.unwrap();
        let replay = call(target, old).await.unwrap();
        assert_eq!(replay.headers()[LOCATION], "/?authError=invalid_state");
        if provider == "github" {
            let first_login = session.is_empty();
            assert_eq!(
                ok.headers()[LOCATION],
                if first_login { "/#/onboarding" } else { "/" }
            );
            session = ok.headers()[SET_COOKIE]
                .to_str()
                .unwrap()
                .split(';')
                .next()
                .unwrap()
                .to_owned();
            let headers = HeaderMap::from_iter([(COOKIE, session.parse().unwrap())]);
            let user = auth.member(&headers).await.unwrap();
            assert_eq!(user.id, "gh-7721");
            if first_login {
                assert_eq!(user.name, "member_fixture");
                assert!(user.avatar.is_some());
                sqlx::query(
                    "UPDATE users SET name='自定昵称',avatar=NULL,profile_edited=true
                     WHERE id='gh-7721'",
                )
                .execute(&pool)
                .await
                .unwrap();
            } else {
                assert_eq!(user.name, "自定昵称");
                assert_eq!(user.avatar, None);
            }
        } else {
            assert_eq!(ok.headers()[LOCATION], "/settings");
            let saved: String =
                sqlx::query_scalar("SELECT encrypted FROM auth_connections
                    WHERE owner_id='gh-7721' AND id='openrouter' AND provider='openrouter' AND monthly_limit IS NULL")
                    .fetch_one(&pool)
                    .await
                    .unwrap();
            assert!(!saved.contains("local-fixture-only"));
        }
    }
}
