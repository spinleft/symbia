//! End-to-end tests for the real HTTP server and one-shot worker.
//! TEST_DATABASE_URL must designate a local *_test DB with CREATEDB.

mod agents;
mod connect;
mod graph;
mod mixed;
mod oauth;
mod proposals;
mod startup;
mod support;

use reqwest::Method;
use serde_json::{Value, json};
use support::{Server, isolated};

/// Match the container's runtime settings using a disposable database.
/// This can also run on development machines without a container daemon.
#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn production_settings() {
    support::with_database(|url| async move {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let origin = format!("http://127.0.0.1:{port}");
        let mut cmd = support::process(port);
        cmd.arg("--loopback")
            .env("SITE_URL", &origin)
            .env("DATABASE_URL", url.as_str())
            .env("PUBLIC_WORKER", "wake")
            .env("PUBLIC_BUDGET_UNIT", "tokens")
            .env("PUBLIC_BUDGET_TOKENS", "0")
            .env("SYMBIA_ENV", "production")
            .env("SYMBIA_NATIVE_AUTH", "on");
        if let Some(dir) = std::env::var_os("SYMBIA_GPUI_DIR") {
            cmd.env("SYMBIA_GPUI_DIR", dir);
        }
        drop(listener);
        let mut server = support::launch(&mut cmd, port).await;
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .unwrap();
        for (path, marker) in [
            ("/healthz", r#""ok":true"#),
            ("/", "暂无公开内容"),
            ("/explore", "暂无公开知识点"),
            ("/connect", "symbia-mcp --prepare-plugin"),
            ("/new", "data-workspace"),
        ] {
            let text = client
                .get(format!("{origin}{path}"))
                .send()
                .await
                .unwrap()
                .error_for_status()
                .unwrap()
                .text()
                .await
                .unwrap();
            assert!(text.contains(marker), "{path}: missing {marker}");
            if path == "/new" && std::env::var_os("SYMBIA_GPUI_DIR").is_some() {
                assert!(text.contains("/reader.js"));
            }
        }
        for path in ["/api/v1/auth/demo", "/desktop/request"] {
            let response = client
                .post(format!("{origin}{path}"))
                .json(&json!({"userId":"alice"}))
                .send()
                .await
                .unwrap();
            assert!(response.status().is_client_error(), "{path}");
            assert!(!response.headers().contains_key(reqwest::header::SET_COOKIE));
        }
        server.kill().await.unwrap();
        let db = sqlx::PgPool::connect(url.as_str()).await.unwrap();
        symbia_postgres::verify(&db).await.unwrap();
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM auth_sessions")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(count, 0);
        for table in [
            "items",
            "comments",
            "practices",
            "graph_jobs",
            "claims",
            "concepts",
            "tasks",
        ] {
            let sql = format!("SELECT count(*) FROM {table}");
            assert_eq!(
                sqlx::query_scalar::<_, i64>(&sql)
                    .fetch_one(&db)
                    .await
                    .unwrap(),
                0,
                "{table}"
            );
        }
        db.close().await;
    })
    .await;
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn graph_scenario() {
    isolated(graph::run).await;
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn agent_proposals() {
    isolated(proposals::run).await;
}
#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn agent_spaces() {
    isolated(agents::run).await;
}
#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn agent_connection_wizard() {
    isolated(connect::run).await;
}
#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn independent_questions_and_claims() {
    isolated(mixed::run).await;
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn operation_permissions() {
    isolated(permissions).await;
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB and free port 3391"]
async fn github_launch() {
    support::with_database(oauth::local).await;
}

#[tokio::test]
#[ignore = "manual GitHub approval only, requires SYMBIA_GITHUB_LIVE=1 and --ignored --exact github_live"]
async fn github_live() {
    // The normal database suite runs all ignored tests. Never read the
    // credential file or start the live flow from that invocation.
    let has = |flag: &str| std::env::args_os().any(|arg| arg == flag);
    if !(has("--ignored") && has("--exact") && has("github_live")) {
        println!("Skipping manual GitHub approval. No credentials loaded.");
        return;
    }
    assert!(
        std::env::var("SYMBIA_GITHUB_LIVE").as_deref() == Ok("1"),
        "set SYMBIA_GITHUB_LIVE=1 to request manual authorization"
    );
    support::with_database(oauth::manual).await;
}

async fn permissions(server: Server) {
    let guest = &server.guest;
    let admin = guest.login("alice").await;
    let bob = guest.login("bob").await;
    for path in [
        "/logout",
        "/connections/openrouter/disconnect",
        "/notifications/read",
    ] {
        bob.submit(path, &json!({"unknown":true}), None, 400).await;
    }
    bob.submit("/logout?unknown=1", &json!({}), None, 400).await;
    assert_eq!(bob.get("/state").await["user"]["id"], "bob");
    let issued = admin
        .post(
            "/tokens",
            json!({"name":"read-only HTTP test","scopes":["read"]}),
        )
        .await;
    let token = issued["token"].as_str().unwrap();
    let mixed = admin.with_token(token);
    let reader = guest.with_token(token);
    let sample = bob
        .post("/items", json!({"title":"First","body":"Test"}))
        .await;
    let sample_id = sample["item"]["id"].as_str().unwrap();
    reader.get(&format!("/items/{sample_id}")).await;
    assert_eq!(
        reader.get("/feed?sort=latest&limit=1").await["items"][0]["id"],
        sample_id
    );
    admin.get("/admin").await;
    bob.check(Method::GET, "/admin", &[403], false).await;

    let spec = guest.get("/openapi.json").await;
    let bundled: Value =
        serde_json::from_str(include_str!("../../contracts/openapi.json")).unwrap();
    assert_eq!(spec, bundled);
    let (mut total, mut cross_site, mut restricted) = (0, 0, 0);
    for (route, methods) in spec["paths"].as_object().unwrap() {
        let id = if route.starts_with("/items/") {
            sample_id
        } else {
            "missing"
        };
        let mut path = route.replace("{id}", id);
        assert!(!path.contains('{'), "unhandled test route {route}");
        if route == "/search" {
            path.push_str("?q=LED");
        }
        for verb in methods.as_object().unwrap().keys() {
            let method: Method = verb.to_uppercase().parse().unwrap();
            // Default to private for new operations. Only the following paths may
            // serve anonymous requests, including absent public objects.
            let public = matches!(
                (verb.as_str(), route.as_str()),
                (
                    "get",
                    "/state"
                        | "/feed"
                        | "/questions"
                        | "/graph"
                        | "/changes"
                        | "/search"
                        | "/items"
                        | "/items/{id}"
                        | "/items/{id}/progress"
                        | "/tasks"
                ) | ("post", "/practices/search" | "/logout")
            );
            if public {
                guest.check(method.clone(), &path, &[200], false).await;
            } else if method == Method::GET
                && matches!(
                    route.as_str(),
                    "/practices/{id}" | "/public-answers/{id}" | "/images/{id}"
                )
            {
                guest.check(method.clone(), &path, &[404], false).await;
            } else {
                guest.check(method.clone(), &path, &[401, 403], false).await;
                if route == "/agent-policy" {
                    let policy = mixed.get(&path).await;
                    assert_eq!(policy["scopes"], json!(["read"]));
                    assert_eq!(policy["canPropose"], false);
                } else {
                    mixed.check(method.clone(), &path, &[401, 403], false).await;
                }
                restricted += 1;
            }
            if method != Method::GET {
                admin.check(method, &path, &[403], true).await;
                cross_site += 1;
            }
            total += 1;
        }
    }
    println!("OpenAPI operations={total}, restricted={restricted}, cross-site writes={cross_site}");
    assert_eq!((total, restricted, cross_site), (73, 58, 53));

    // An admin cookie cannot rescue a revoked bearer token, even on a public read.
    let state = admin.get("/state").await;
    let entry = state["tokens"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["name"] == "read-only HTTP test")
        .unwrap();
    let id = entry["id"].as_str().unwrap();
    admin
        .check(Method::DELETE, &format!("/tokens/{id}"), &[200], false)
        .await;
    mixed
        .check(Method::GET, &format!("/items/{sample_id}"), &[401], false)
        .await;
}
