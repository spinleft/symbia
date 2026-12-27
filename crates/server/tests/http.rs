//! End-to-end tests for the real HTTP server and one-shot worker.
//! TEST_DATABASE_URL must designate a local *_test DB with CREATEDB.

mod agents;
mod connect;
mod graph;
mod knowledge_auto;
mod mixed;
mod oauth;
mod proposals;
mod startup;
mod support;

use reqwest::{Method, header};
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
        drop(listener);
        let mut server = support::launch(&mut cmd, port).await;
        let guest = support::Api::guest(port);
        assert!(guest.html("/healthz", 200).await.contains(r#""ok":true"#));
        assert_eq!(guest.get("/state").await["items"], json!([]));
        assert_eq!(guest.get("/graph").await["claims"], json!([]));
        for (path, target) in [
            ("/new", "/#/new"),
            ("/connect", "/#/connect"),
            ("/u/alice", "/#/u/alice"),
            ("/explore", "/#/browse/knowledge"),
            ("/questions", "/#/browse/questions"),
            ("/practices", "/#/browse/practices"),
            ("/saved", "/#/me/saved"),
            ("/experiences", "/#/me/experiences"),
        ] {
            guest.redirect(path, target).await;
        }
        for path in ["/", "/index.html", "/native/ready"] {
            let response = guest.site_request(Method::GET, path).send().await.unwrap();
            assert_eq!(response.status(), 200, "{path}");
            let policy = response.headers()[header::CONTENT_SECURITY_POLICY]
                .to_str()
                .unwrap();
            assert!(policy.contains("frame-ancestors 'none'"));
            assert!(policy.contains("script-src 'self'"));
            let app = path != "/native/ready";
            assert_eq!(policy.contains("'wasm-unsafe-eval'"), app);
            let html = response.text().await.unwrap();
            if app {
                assert!(html.contains(r#"id="nsh-app""#));
                assert!(html.contains(r#"<script defer src="/bridge.js"></script></head>"#));
            } else {
                assert!(html.contains("<title>Symbia</title>"));
                assert!(!html.contains("<script"));
            }
        }
        for (path, mime) in [
            ("/bridge.js", "text/javascript"),
            ("/mark.svg", "image/svg+xml"),
        ] {
            let response = guest.site_request(Method::GET, path).send().await.unwrap();
            assert_eq!(response.status(), 200, "{path}");
            let kind = response.headers()[header::CONTENT_TYPE].to_str().unwrap();
            assert!(kind.starts_with(mime), "{path}");
            assert!(!response.bytes().await.unwrap().is_empty());
        }
        for path in [
            "/home/app.js",
            "/home/compose.js",
            "/home/site.css",
            "/reader.js",
            "/editor/index.html",
            "/assets/%2e%2e%2fApp.tsx",
        ] {
            guest.html(path, 404).await;
        }
        for path in ["/api/v1/auth/demo", "/desktop/request"] {
            let response = guest
                .site_request(Method::POST, path)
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
async fn agent_personal_library() {
    isolated(agents::personal_library).await;
}
#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn agent_legacy_receipts() {
    isolated(agents::legacy_receipts).await;
}
#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn agent_privacy_modes() {
    isolated(agents::privacy_modes).await;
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
async fn questions_stay_out_of_graph() {
    isolated(mixed::questions_only).await;
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn author_edits_replace_content_and_attachments_atomically() {
    isolated(|server| async move {
        let admin = server.guest.login("alice").await;
        let bob = server.guest.login("bob").await;
        let original = bob
            .post("/items", json!({"title":"First","body":"Text","conditions":"Daytime","questions":["When?"]}))
            .await;
        let other = admin.post("/items", json!({"title":"Other","body":"Other"})).await;
        let id = original["item"]["id"].as_str().unwrap();
        let path = format!("/items/{id}");
        let edit = format!("{path}/edit");
        sqlx::query(
            "INSERT INTO item_images(id,item,position,caption,data) VALUES
              ('a',$1,0,'A','a'),('b',$1,1,'B','b'),('c',$1,2,'C','c'),('foreign',$2,0,'X','x')",
        )
        .bind(id)
        .bind(other["item"]["id"].as_str().unwrap())
        .execute(&server.db)
        .await
        .unwrap();
        let before = server.guest.get(&path).await;
        let changes = json!({"expectedVersion":1,"title":"Second","body":"Edited",
            "images":[{"id":"b","caption":"Cover"},{"id":"a","caption":"A"},{"id":"b","caption":"Inline"}]});
        admin.submit(&edit, &changes, None, 403).await;
        let mut stolen = changes.clone();
        stolen["images"][2]["id"] = json!("foreign");
        bob.submit(&edit, &stolen, None, 409).await;
        assert_eq!(server.guest.get(&path).await["item"], before["item"]);

        let result = bob.submit(&edit, &changes, Some("edit-once"), 200).await;
        let after = server.guest.get(&path).await;
        let item = &after["item"];
        assert_eq!(&result["item"], item);
        assert_eq!(item["id"], id);
        assert_eq!(item["version"], 2);
        assert_eq!(item["title"], "Second");
        assert_eq!(item["body"], "Edited");
        assert_eq!(item["conditions"], "Daytime");
        assert_eq!(item["questions"], before["item"]["questions"]);
        assert_eq!(item["images"][0], changes["images"][0]);
        assert_eq!(item["images"][1], changes["images"][1]);
        assert_ne!(item["images"][2]["id"], "b");
        let bytes: Vec<Vec<u8>> = sqlx::query_scalar("SELECT data FROM item_images WHERE item=$1 ORDER BY position")
            .bind(id).fetch_all(&server.db).await.unwrap();
        assert_eq!(bytes, [b"b", b"a", b"b"]);
        let sources: Vec<(i32, bool)> = sqlx::query_as("SELECT version,active FROM source_refs WHERE item=$1 AND kind='item' ORDER BY version")
            .bind(id).fetch_all(&server.db).await.unwrap();
        assert_eq!(sources, [(1,false),(2,true)]);
        bob.submit(&edit, &changes, None, 409).await;
        assert_eq!(bob.submit(&edit, &changes, Some("edit-once"), 200).await, result);
        let clear = json!({"title":"Second","body":"Edited","expectedVersion":2,"images":[]});
        assert_eq!(bob.post(&edit, clear).await["item"]["images"], json!([]));
    })
    .await;
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn author_edits_sync_inline_references_and_backlinks() {
    isolated(|server| async move {
        let reader = &server.guest;
        let alice = reader.login("alice").await;
        let bob = reader.login("bob").await;
        let first = alice
            .post("/items", json!({"title":"A","body":"page 1"}))
            .await;
        let second = alice
            .post("/items", json!({"title":"B","body":"page 2"}))
            .await;
        let a = first["item"]["id"].as_str().unwrap();
        let b = second["item"]["id"].as_str().unwrap();
        let first_link = json!({"target":a,"version":1,"purpose":"reading","note":"p.1"});
        let second_link = json!({"target":b,"version":1,"purpose":"reading"});
        let created = bob
            .post(
                "/items",
                json!({
                    "title":"Sources","body":format!("[A](/i/{a})"),"links":[first_link]
                }),
            )
            .await;
        let id = created["item"]["id"].as_str().unwrap();
        let path = format!("/items/{id}");
        let edit = format!("{path}/edit");
        let source = format!("/items/{a}");
        let other = format!("/items/{b}");
        assert_eq!(reader.get(&source).await["backlinks"][0]["target"], id);
        alice
            .post(
                &format!("{source}/edit"),
                json!({
                    "expectedVersion":1,"title":"A","body":"new page 1","images":[]
                }),
            )
            .await;
        let mut update = json!({
            "expectedVersion":1,"title":"Sources","body":format!("[A](/i/{a}) [B](/i/{b})"),
            "links":[first_link,second_link],"images":[]
        });
        let mut changed = update.clone();
        changed["links"][0]["note"] = json!("p.2");
        bob.submit(&edit, &changed, None, 409).await;
        assert_eq!(reader.get(&path).await["item"]["version"], 1);
        assert_eq!(reader.get(&other).await["backlinks"], json!([]));
        bob.post(&edit, update.clone()).await;
        let outgoing = reader.get(&path).await;
        let stale = outgoing["links"]
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["target"] == a)
            .unwrap();
        assert_eq!(stale["version"], 1);
        assert_eq!(stale["status"], "changed");
        assert_eq!(stale["note"], "p.1");
        assert_eq!(reader.get(&other).await["backlinks"][0]["target"], id);
        update["expectedVersion"] = json!(2);
        update["body"] = json!(format!("[B](/i/{b})"));
        update["links"] = json!([second_link]);
        bob.post(&edit, update.clone()).await;
        assert_eq!(reader.get(&source).await["backlinks"], json!([]));
        update["expectedVersion"] = json!(3);
        update["body"] = json!("No links");
        update["links"] = json!([]);
        bob.post(&edit, update).await;
        assert_eq!(reader.get(&other).await["backlinks"], json!([]));
        assert_eq!(reader.get(&path).await["links"], json!([]));
    })
    .await;
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn home_recommendations() {
    async fn related(client: &support::Api) -> Value {
        let response = client
            .site_request(Method::GET, "/home/recommendations")
            .header("sec-fetch-site", "same-origin")
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        assert!(
            response.headers()["cache-control"]
                .to_str()
                .unwrap()
                .contains("no-store")
        );
        response.json().await.unwrap()
    }

    isolated(|server| async move {
        let guest = &server.guest;
        let alice = guest.login("alice").await;
        let bob = guest.login("bob").await;
        let carol = guest.login("carol").await;
        let post = carol
            .post(
                "/items",
                json!({"title":"Headphone calibration","body":"Measure microphone sensitivity."}),
            )
            .await;
        let botany = carol
            .post("/items", json!({"title":"Botany","body":"Identify oak leaves."}))
            .await;
        let note = json!({
            "title":"Headphone calibration",
            "summary":"Microphone sensitivity measured in Room Amber.",
            "outcome":"partial"
        });
        let mut elsewhere = note.clone();
        elsewhere["space"] = json!("work");
        alice.submit("/experiences", &elsewhere, None, 400).await;
        assert_eq!(related(&alice).await, json!([]));

        let saved = alice.post("/experiences", note).await;
        bob.post(
            "/experiences",
            json!({"title":"Baking sourdough","summary":"Weigh flour before mixing.","outcome":"partial"}),
        )
        .await;
        assert_eq!(related(&alice).await, json!([post["item"]["id"]]));
        assert_eq!(related(guest).await, json!([]));
        assert_eq!(related(&bob).await, json!([]));
        // A currently supported proposition takes precedence over a raw
        // note. Neither the author's own text nor the bookmark is a new read.
        alice.post("/items",json!({"title":"Botany","body":"Notes on leaves."})).await;
        let source = bob.post("/items",json!({"title":"Botany fieldwork","body":"Identify oak leaves."})).await;
        let id = &source["item"]["id"];
        alice.post("/marks",json!({"kind":"bookmark","target":id,"enabled":true})).await;
        let original = json!({"source":"item","id":id,"item":id,"title":"Botany fieldwork",
            "revision":1,"text":"Identify oak leaves.","conditions":"","truncated":false});
        let fingerprint = symbia_domain::digest(&json!(["alice",original]));
        let group = json!({"statement":"Botany identifies oak leaves.","conditions":"Private herbarium",
            "evidence":[{"source":"item","id":id,"item":id,"excerpt":"Identify oak leaves.",
                         "stance":"support","fingerprint":fingerprint}]});
        sqlx::query("INSERT INTO personal_knowledge(owner,key,payload) VALUES('alice','sample',$1)")
            .bind(&group).execute(&server.db).await.unwrap();
        assert_eq!(related(&alice).await,json!([botany["item"]["id"]]));
        assert_eq!(related(&bob).await,json!([]));
        let html = alice.html("/", 200).await;
        assert_eq!(html, guest.html("/", 200).await);
        assert!(!html.contains("Room Amber") && !html.contains(saved["id"].as_str().unwrap()));
        assert!(!html.contains("Private herbarium") && !html.contains(&fingerprint));

        sqlx::query("UPDATE personal_knowledge SET payload=jsonb_set(payload,
            '{evidence,0,fingerprint}',to_jsonb('stale'::text)) WHERE owner='alice'")
            .execute(&server.db).await.unwrap();
        assert_eq!(related(&alice).await,json!([post["item"]["id"]]));
        sqlx::query("UPDATE personal_knowledge SET payload=$1 WHERE owner='alice'")
            .bind(&group).execute(&server.db).await.unwrap();
        assert_eq!(related(&alice).await,json!([botany["item"]["id"]]));

        alice.post("/experiences/mode", json!({"mode":"off"})).await;
        assert_eq!(related(&alice).await, json!([]));
    })
    .await;
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn home_search_answer() {
    async fn counts(db: &sqlx::PgPool) -> (i64, i64, i64, i64) {
        sqlx::query_as(
            "SELECT (SELECT count(*) FROM items), (SELECT count(*) FROM questions),
                    (SELECT count(*) FROM public_answers), (SELECT count(*) FROM auth_sessions)",
        )
        .fetch_one(db)
        .await
        .unwrap()
    }

    isolated(|server| async move {
        let guest = &server.guest;
        let author = guest.login("carol").await;
        let title = "Crestwoodbench microphone calibration";
        let post = author
            .post(
                "/items",
                json!({"title":title,"body":"At Crestwoodbench, a foam screen reduced wind noise during three outdoor recording sessions."}),
            )
            .await;
        let before = counts(&server.db).await;
        let request = || guest.site_request(Method::POST, "/home/answer");
        let origin = request().build().unwrap().url().origin().ascii_serialization();
        let ask = |payload: Value| {
            request()
                .header("origin", &origin)
                .header("sec-fetch-site", "same-origin")
                .json(&payload)
        };
        let query = json!({"q":"Crestwoodbench"});
        let response = ask(query.clone()).send().await.unwrap();
        assert_eq!(response.status(), 200);
        assert!(response.headers()["cache-control"].to_str().unwrap().contains("no-store"));
        assert!(!response.headers().contains_key("set-cookie"));
        let result: Value = response.json().await.unwrap();
        assert_eq!(result["status"], "demo", "{result}");
        let items = result["items"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["id"], post["item"]["id"]);
        assert_eq!(items[0]["title"], title);
        assert!(items[0]["excerpt"].as_str().unwrap().contains("foam screen"));
        let blocks = result["blocks"].as_array().unwrap();
        assert!(!blocks.is_empty());
        for block in blocks {
            assert!(!block["body"].as_str().unwrap().trim().is_empty());
            assert_eq!(block["citations"], json!([1]));
        }

        let response = ask(json!({"q":"Unmatchedquartzneedle"})).send().await.unwrap();
        assert_eq!(response.status(), 200);
        let empty: Value = response.json().await.unwrap();
        assert_eq!(empty["status"], "empty");
        assert_eq!(empty["items"], json!([]));
        assert_eq!(empty["blocks"], json!([]));
        for invalid in [
            json!({"q":"  "}),
            json!({"q":"Crestwoodbench","items":[{"id":"forged","excerpt":"fake evidence"}]}),
        ] {
            assert_eq!(ask(invalid).send().await.unwrap().status(), 400);
        }
        let cross_site = request()
            .header("origin", "https://elsewhere.invalid")
            .header("sec-fetch-site", "cross-site")
            .json(&query)
            .send()
            .await
            .unwrap();
        assert_eq!(cross_site.status(), 403);
        assert_eq!(counts(&server.db).await, before);
        let unfinished: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM usage_ledger WHERE status='reserved' OR run_status='running'",
        )
        .fetch_one(&server.db)
        .await
        .unwrap();
        assert_eq!(unfinished, 0);
    })
    .await;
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
    assert_eq!((total, restricted, cross_site), (75, 60, 54));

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
