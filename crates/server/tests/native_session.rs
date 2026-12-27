//! Exercise the optional native authorization API against a disposable database.
//! The browser, unauthenticated client and scoped client have separate credentials.
#[allow(dead_code)]
mod support;

use reqwest::{Method, RequestBuilder};
use serde_json::{Value, json};
use support::Api;

async fn send(request: RequestBuilder, expected: u16) -> Value {
    let response = request.send().await.unwrap();
    assert_eq!(response.status(), expected, "{}", response.url().path());
    if response.status().is_success() {
        response.json().await.unwrap()
    } else {
        Value::Null
    }
}

async fn authorize(guest: &Api, browser: &Api) -> (Api, Value) {
    // Fixed S256 test pair. This callback is only parsed, never contacted.
    let verifier = "v".repeat(43);
    let challenge = "7w_YNF9DSfIdPf_pRjSq646_kPr-2-o9NAl16JGghdM";
    let callback = "http://127.0.0.2:4192/symbia-callback";
    let pending = send(
        guest
            .site_request(Method::POST, "/desktop/request")
            .json(&json!({"callback":callback,"challenge":challenge})),
        200,
    )
    .await;
    let id = pending["request"].as_str().unwrap();
    let page = browser.html(&format!("/desktop/authorize/{id}"), 200).await;
    assert!(page.contains(&id[..8]) && page.contains("alice"));
    let approve = || {
        browser
            .site_request(Method::POST, "/desktop/approve")
            .json(&json!({"request":id,"approve":true,"write":true}))
    };
    let approved = send(approve(), 200).await;
    send(approve(), 401).await;
    let redirect = url::Url::parse(approved["callback"].as_str().unwrap()).unwrap();
    assert_eq!(&redirect[..url::Position::AfterPath], callback);
    assert!(redirect.fragment().is_none());
    let query: Vec<_> = redirect.query_pairs().collect();
    assert_eq!(query.len(), 1);
    assert_eq!(query[0].0, "ref");
    let exchange = |proof: &str| {
        guest
            .site_request(Method::POST, "/desktop/exchange")
            .json(&json!({"reference":query[0].1,"verifier":proof}))
    };
    send(exchange(&"x".repeat(43)), 401).await;
    let issued = send(exchange(&verifier), 200).await;
    send(exchange(&verifier), 401).await;
    let access = issued["access"].as_str().unwrap();
    let native = guest.with_token(access);
    let grant = send(native.site_request(Method::GET, "/desktop/status"), 200).await;
    assert_eq!(issued["connection"], grant);
    assert_eq!(grant["owner"], "alice");
    assert_eq!(grant["canRecord"], true);
    let ttl = grant["expiresAt"].as_i64().unwrap() - chrono::Utc::now().timestamp();
    assert!((1..=600).contains(&ttl));
    for path in ["/api/v1/attempts/search", "/mcp"] {
        send(
            native.site_request(Method::POST, path).json(&json!({})),
            401,
        )
        .await;
    }
    send(
        browser
            .with_token(access)
            .site_request(Method::POST, "/desktop/attempts/search")
            .json(&json!({})),
        401,
    )
    .await;
    (native, grant)
}

async fn attempt(native: &Api, id: &str) -> Value {
    let page = send(
        native
            .site_request(Method::POST, "/desktop/attempts/search")
            .json(&json!({"offset":0})),
        200,
    )
    .await;
    page["attempts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == id)
        .unwrap()
        .clone()
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn native_authorization_and_attempt_round_trip() {
    support::with_database(|url| async move {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let mut command = support::demo(&url, port);
        command.env("SYMBIA_NATIVE_AUTH", "on");
        drop(listener);
        let mut child = support::launch(&mut command, port).await;
        let guest = Api::guest(port);
        let alice = guest.login("alice").await;
        send(
            alice
                .site_request(Method::POST, "/api/v1/tokens")
                .header("x-symbia-account", "bob")
                .json(&json!({"name":"account guard","scopes":["read"]})),
            409,
        )
        .await;
        alice
            .post("/experiences/mode", json!({"mode":"private"}))
            .await;
        let post = alice
            .post(
                "/items",
                json!({"title":"Native round trip","body":"Private attempt reference"}),
            )
            .await;
        let item = &post["item"];
        let created = alice
            .post(
                "/attempts",
                json!({
                    "itemId":item["id"],"usedVersion":item["version"],"conditions":"desk",
                    "steps":[{"action":"first","observation":"before"}]
                }),
            )
            .await;
        let id = created["id"].as_str().unwrap();
        let (native, grant) = authorize(&guest, &alice).await;
        let before = attempt(&native, id).await;
        assert_eq!(before["revision"], created["revision"]);
        let record = |key: &str, body: &Value| {
            native
                .site_request(Method::POST, &format!("/desktop/attempts/{id}/record"))
                .header("idempotency-key", key.repeat(43))
                .json(body)
        };
        let edit = json!({
            "expectedRevision":before["revision"],"outcome":"partial",
            "steps":[before["steps"][0],{"action":"second","observation":"after"}]
        });
        let saved = send(record("a", &edit), 200).await;
        assert_eq!(saved["revision"], before["revision"].as_u64().unwrap() + 1);
        assert_eq!(
            send(record("a", &edit), 200).await["revision"],
            saved["revision"]
        );
        let stale = json!({"expectedRevision":before["revision"],"outcome":"success"});
        send(record("b", &stale), 409).await;
        let after = attempt(&native, id).await;
        assert_eq!(after["steps"], edit["steps"]);
        send(
            alice
                .site_request(Method::POST, "/desktop/revoke")
                .json(&json!({"id":grant["id"],"read_only":true})),
            200,
        )
        .await;
        assert_eq!(
            send(native.site_request(Method::GET, "/desktop/status"), 200).await["canRecord"],
            false
        );
        let blocked = json!({"expectedRevision":after["revision"],"outcome":"success"});
        send(record("c", &blocked), 403).await;
        assert_eq!(attempt(&native, id).await["revision"], after["revision"]);
        send(
            native
                .site_request(Method::POST, "/desktop/disconnect")
                .json(&json!({})),
            200,
        )
        .await;
        send(native.site_request(Method::GET, "/desktop/status"), 401).await;
        send(
            alice.site_request(Method::DELETE, &format!("/api/v1/attempts/{id}")),
            200,
        )
        .await;
        alice.post("/logout", json!({})).await;
        child.kill().await.unwrap();
    })
    .await;
}
