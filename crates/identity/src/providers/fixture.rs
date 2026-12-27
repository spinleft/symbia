//! Local OAuth servers exercise the real redirect, code exchange and session SQL.
//! Compiled only for unit tests. No endpoint override exists in release builds.
use super::*;
use axum::{Form, body::Body, http::Request};
use tower::ServiceExt;
mod support {
    include!("../../../postgres/tests/support/mod.rs");
}
tokio::task_local! {pub(super) static MOCK: std::net::SocketAddr;}
pub(super) fn route(mut req: reqwest::Request) -> reqwest::Request {
    if let Ok(addr) = MOCK.try_with(|a| *a) {
        let path = match req.url().as_str() {
            "https://github.com/login/oauth/access_token" => "/token",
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
                "/keys",
                post(|Json(d): Json<Value>| async move {
                    assert_eq!(d["code"], digest(d["code_verifier"].as_str().unwrap()));
                    assert_eq!(d["code_challenge_method"], "S256");
                    Json(json!({"key":"local-fixture-only"}))
                }),
            );
        let worker = tokio::spawn(async move { axum::serve(socket, api).await.unwrap() });
        MOCK.scope(addr, exercise(pool)).await;
        worker.abort();
    })
    .await;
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
    for provider in ["github", "github", "openrouter"] {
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
