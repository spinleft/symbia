use super::*;
use reqwest::header::{COOKIE, SET_COOKIE};
use serde_json::Value;

#[tokio::test]
#[ignore = "Set SYMBIA_DESKTOP_TEST_URL to an isolated --demo server with SYMBIA_NATIVE_AUTH=on"]
async fn desktop_authorization_and_attempt_round_trip() {
    let Ok(origin) = std::env::var("SYMBIA_DESKTOP_TEST_URL") else {
        return;
    };
    let (api, _) = Endpoint::parse(&origin).expect("valid test origin");
    assert!(matches!(
        api.origin.host_str(),
        Some("127.0.0.1" | "localhost")
    ));
    let http = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let post = |path: &str| http.post(api.absolute(path).unwrap());
    let login = post("/api/v1/auth/demo")
        .json(&json!({"userId":"alice"}))
        .send()
        .await
        .unwrap();
    assert_eq!(login.status(), 200);
    let cookie = login.headers()[SET_COOKIE]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    let browser = |path: &str| post(path).header(COOKIE, cookie);
    let denied = browser("/api/v1/tokens")
        .header("x-symbia-account", "bob")
        .json(&json!({"name":"account guard","scopes":["read"]}))
        .send()
        .await
        .unwrap();
    assert_eq!(denied.status(), 409);
    let mode = browser("/api/v1/experiences/mode")
        .json(&json!({"mode":"private"}))
        .send()
        .await
        .unwrap();
    assert_eq!(mode.status(), 200);
    let published: Value = response(
        browser("/api/v1/items")
            .json(&json!({"title":"Desktop round trip","body":"Private attempt reference"})),
    )
    .await
    .unwrap();
    let item = &published["item"];
    let created:Saved=response(browser("/api/v1/attempts").json(&json!({"itemId":item["id"],"usedVersion":item["version"],"conditions":"desk","steps":[{"action":"first","observation":"before"}]}))).await.unwrap();
    let pair = Pairing::start(api.clone()).await.unwrap();
    let url = pair.approval_url();
    let page = http
        .get(&url)
        .header(COOKIE, cookie)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(page.contains(pair.comparison()) && page.contains("alice"));
    let accept = json!({"request":pair.request,"approve":true,"write":true});
    let approved: Value = response(browser("/desktop/approve").json(&accept))
        .await
        .unwrap();
    assert!(
        response::<Value>(browser("/desktop/approve").json(&accept))
            .await
            .is_err()
    );
    let callback = url::Url::parse(approved["callback"].as_str().unwrap()).unwrap();
    assert_ne!(callback.host_str(), api.origin.host_str());
    assert_eq!(callback.query_pairs().count(), 1);
    let code = callback.query_pairs().next().unwrap().1;
    let redeem = |verifier: &str| {
        post("/desktop/exchange").json(&json!({"reference":code,"verifier":verifier}))
    };
    let repeated = redeem(&pair.verifier);
    assert_eq!(redeem(&random()).send().await.unwrap().status(), 401);
    let (received, finish) = tokio::join!(http.get(callback.clone()).send(), pair.finish());
    let session = finish.unwrap();
    assert_eq!(received.unwrap().status(), 200);
    assert_eq!(repeated.send().await.unwrap().status(), 401);
    let info = session.status().await.unwrap();
    assert!(info.can_record && info.remaining() <= 600);
    assert_eq!(info.owner, "alice");
    for path in ["/api/v1/attempts/search", "/mcp"] {
        let code = post(path)
            .bearer_auth(session.access.as_ref())
            .json(&json!({}))
            .send()
            .await
            .unwrap()
            .status();
        assert_eq!(code, 401);
    }
    assert_eq!(
        browser("/desktop/attempts/search")
            .bearer_auth(session.access.as_ref())
            .json(&json!({}))
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    let before = session
        .attempts(0)
        .await
        .unwrap()
        .attempts
        .into_iter()
        .find(|a| a.id == created.id)
        .unwrap();
    let change = session
        .append(&before, "second", "after", Some("partial"))
        .unwrap();
    let saved = session.record(&change).await.unwrap();
    assert_eq!(saved.revision, created.revision + 1);
    assert_eq!(
        session.record(&change).await.unwrap().revision,
        saved.revision
    );
    let conflict = session.append(&before, "different", "after", None).unwrap();
    assert!(matches!(
        session.record(&conflict).await,
        Err(Error::Conflict)
    ));
    let after = session
        .attempts(0)
        .await
        .unwrap()
        .attempts
        .into_iter()
        .find(|a| a.id == created.id)
        .unwrap();
    assert_eq!(
        (
            after.steps.len(),
            after.steps[0].action.as_str(),
            after.steps[1].action.as_str()
        ),
        (2, "first", "second")
    );
    let drop = browser("/desktop/revoke")
        .json(&json!({"id":info.id,"read_only":true}))
        .send()
        .await
        .unwrap();
    assert_eq!(drop.status(), 200);
    assert!(!session.status().await.unwrap().can_record);
    let retry = session.append(&after, "third", "last", None).unwrap();
    assert!(matches!(session.record(&retry).await, Err(Error::Denied)));
    let blocked = post(&format!("/desktop/attempts/{}/record", after.id))
        .bearer_auth(session.access.as_ref())
        .header("idempotency-key", &retry.key)
        .json(&retry.body)
        .send()
        .await
        .unwrap();
    assert_eq!(blocked.status(), 403);
    assert!(session.attempts(0).await.is_ok());
    session.disconnect().await.unwrap();
    assert!(matches!(session.status().await, Err(Error::Denied)));
    let delete = http
        .delete(
            api.absolute(&format!("/api/v1/attempts/{}", created.id))
                .unwrap(),
        )
        .header(COOKIE, cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(delete.status(), 200);
    assert_eq!(
        browser("/api/v1/logout")
            .json(&json!({}))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
}
