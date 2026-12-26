use super::{Server, json};
pub(super) async fn run(server: Server) {
    let guest = &server.guest;
    let owner = guest.login("alice").await;
    let make = |name, space| json!({"name":name,"space":space,"scopes":["read","experience:read","experience:write"]});
    let first = owner.post("/tokens", make("Agent one", "alpha")).await;
    let second = owner.post("/tokens", make("Agent two", "alpha")).await;
    let third = owner.post("/tokens", make("Agent three", "beta")).await;
    let a = guest.with_token(first["token"].as_str().unwrap());
    let b = guest.with_token(second["token"].as_str().unwrap());
    let c = guest.with_token(third["token"].as_str().unwrap());
    let note = json!({"eventId":"run-17","title":"Filtering","conditions":"Short pulses","summary":"Averaging hid the short peak.","outcome":"failure"});
    assert_eq!(a.get("/agent-policy").await["canWrite"], false);
    a.submit("/experiences", &note, None, 403).await;
    owner
        .post("/experiences/mode", json!({"mode":"private"}))
        .await;
    let policy = b.get("/agent-policy").await;
    assert_eq!(policy["space"], "alpha");
    assert_eq!(policy["canWrite"], true);
    assert_eq!(policy["canPropose"], false);
    assert_eq!(
        a.post("/experiences", note.clone()).await["duplicate"],
        false
    );
    assert_eq!(
        a.post("/experiences", note.clone()).await["duplicate"],
        true
    );
    let writer = owner
        .post(
            "/tokens",
            json!({"name":"Write only","space":"alpha","scopes":["experience:write"]}),
        )
        .await;
    let blind = guest.with_token(writer["token"].as_str().unwrap());
    for _ in 0..2 {
        assert_eq!(
            blind.post("/experiences", note.clone()).await,
            json!({"saved":true})
        );
    }
    let mut other = note.clone();
    other["summary"] = json!("Changed observation");
    a.submit("/experiences", &other, None, 409).await;
    let query = json!({"query":"Filtering"});
    let found = b.post("/experiences/search", query.clone()).await;
    assert_eq!(found["experiences"][0]["summary"], note["summary"]);
    assert_eq!(found["experiences"][0]["space"], "alpha");
    assert_eq!(
        c.post("/experiences/search", query.clone()).await["experiences"],
        json!([])
    );
    let jump = json!({"space":"alpha","query":"Filtering"});
    c.submit("/experiences/search", &jump, None, 403).await;
    assert_eq!(c.post("/experiences", note).await["duplicate"], false);
    assert_eq!(
        owner.post("/experiences/search", query).await["experiences"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        owner.post("/experiences/search", jump).await["experiences"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(guest.get("/search?q=Filtering").await["items"], json!([]));
    // A browser may use the same event ID independently in each selected space.
    for space in ["gamma", "delta"] {
        let entry = json!({"space":space,"eventId":"manual-1","title":"Trial","summary":format!("Trial in {space}"),"outcome":"partial"});
        assert_eq!(owner.post("/experiences", entry).await["duplicate"], false);
    }
    owner.post("/experiences/mode", json!({"mode":"off"})).await;
    assert_eq!(b.get("/agent-policy").await["canWrite"], false);
}
