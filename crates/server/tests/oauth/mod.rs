//! Non-demo loopback instance with no inherited provider configuration.
use super::support;
use reqwest::{Client, header};
use sqlx::PgPool;
use std::{path::Path, time::Duration};
use tokio::{
    process::Child,
    time::{sleep, timeout},
};
use url::Url;

const PORT: u16 = 3391;
const ORIGIN: &str = "http://127.0.0.1:3391";
const LOGIN: &str = "/api/v1/auth/github";

async fn start(url: &Url, client: &str, secret: &str) -> (Child, PgPool) {
    let mut cmd = support::process(PORT);
    cmd.arg("--loopback")
        .env("SITE_URL", ORIGIN)
        .env("DATABASE_URL", url.as_str())
        .env("GITHUB_CLIENT_ID", client)
        .env("GITHUB_CLIENT_SECRET", secret);
    let child = support::launch(&mut cmd, PORT).await;
    let pool = PgPool::connect(url.as_str()).await.unwrap();
    let sessions: i64 = sqlx::query_scalar("SELECT count(*) FROM auth_sessions")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(sessions, 0);
    (child, pool)
}

pub async fn local(url: Url) {
    let (mut child, db) = start(&url, "test-client", "test-secret").await;
    // Stop before the provider. No request to github.com is made.
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap();
    let response = client.get(format!("{ORIGIN}{LOGIN}")).send().await.unwrap();
    assert_eq!(response.status(), 302);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    assert!(response.headers().contains_key(header::SET_COOKIE));
    let location = Url::parse(response.headers()[header::LOCATION].to_str().unwrap()).unwrap();
    assert_eq!(
        location.origin().ascii_serialization(),
        "https://github.com"
    );
    assert_eq!(location.path(), "/login/oauth/authorize");
    let params = location
        .query_pairs()
        .collect::<std::collections::HashMap<_, _>>();
    assert_eq!(params["client_id"], "test-client");
    assert_eq!(params["redirect_uri"], format!("{ORIGIN}{LOGIN}/callback"));
    assert_eq!(params["code_challenge_method"], "S256");
    assert_eq!(params["code_challenge"].len(), 43);
    assert!(!params["state"].is_empty());
    assert!(!location.as_str().contains("test-secret"));
    let pending: (i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM auth_pending WHERE provider='github' AND expires_at>now()),
                (SELECT count(*) FROM auth_sessions)",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(pending, (1, 0));
    child.kill().await.unwrap();
    db.close().await;
}

// Only two simple assignments are accepted. No shell evaluation, environment
// interpolation, upward directory search, or mutation of the test environment.
fn credential<'a>(config: &'a str, name: &str) -> &'a str {
    let mut values = config.lines().filter_map(|line| {
        let (key, raw) = line.split_once('=')?;
        if key.trim() != name {
            return None;
        }
        let raw = raw.split('#').next()?.trim();
        Some(
            raw.strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .or_else(|| raw.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')))
                .unwrap_or(raw),
        )
    });
    let value = values.next().unwrap_or_default();
    assert!(
        !value.is_empty()
            && values.next().is_none()
            && value
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')),
        "missing, duplicate, or invalid {name} in .env.oauth.local"
    );
    value
}

pub async fn manual(url: Url) {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.env.oauth.local");
    let config = std::fs::read_to_string(path).expect("read the test application .env.oauth.local");
    let (mut child, db) = start(
        &url,
        credential(&config, "GITHUB_CLIENT_ID"),
        credential(&config, "GITHUB_CLIENT_SECRET"),
    )
    .await;
    drop(config);
    println!("请在独立浏览器配置中打开 {ORIGIN}{LOGIN}，确认测试应用后手工授权。最多等候五分钟。");
    let wait = async {
        loop {
            let sessions:i64=sqlx::query_scalar(
                "SELECT count(*) FROM auth_sessions WHERE owner_id LIKE 'gh-%' AND expires_at>now()"
            ).fetch_one(&db).await.unwrap();
            assert!(sessions <= 1, "unexpected duplicate GitHub sessions");
            if sessions == 1 {
                break;
            }
            sleep(Duration::from_secs(1)).await;
        }
    };
    let outcome = tokio::select! {
        result=timeout(Duration::from_secs(300),wait) => result.map_err(|_|"GitHub sign-in timed out"),
        _=tokio::signal::ctrl_c()=>Err("GitHub sign-in cancelled"),
    };
    let _ = child.kill().await;
    db.close().await;
    outcome.unwrap();
    println!("已确认临时库收到一个 GitHub 登录会话。请关闭测试浏览器配置。");
}
