use super::{Method, Server, Value, json, support::Api};

async fn grant(guest: &Api, owner: &Api, data: Value) -> Api {
    let issued = owner.post("/tokens", data).await;
    guest.with_token(issued["token"].as_str().unwrap())
}

pub(super) async fn personal_library(server: Server) {
    let guest = &server.guest;
    let alice = guest.login("alice").await;
    let bob = guest.login("bob").await;
    alice
        .post("/experiences/mode", json!({"mode":"private"}))
        .await;
    bob.post("/experiences/mode", json!({"mode":"private"}))
        .await;
    let scopes = json!(["experience:read", "experience:write"]);
    let client = json!({"name":"Agent one","scopes":scopes});
    let explicit = json!({"name":"Agent two","scopes":scopes,"space":"personal"});
    let first = grant(guest, &alice, client.clone()).await;
    let second = grant(guest, &alice, explicit).await;
    let other = grant(guest, &bob, client).await;
    let note = json!({"eventId":"run-17","title":"Filtering","conditions":"Short pulses",
        "summary":"Averaging hid the short peak.","outcome":"failure"});
    let query = json!({"query":"Filtering"});
    let personal = json!({"query":"Filtering","space":"personal"});

    let mut invalid = note.clone();
    invalid["space"] = json!("work");
    alice
        .submit(
            "/tokens",
            &json!({"name":"Old","scopes":scopes,"space":"work"}),
            None,
            400,
        )
        .await;
    for user in [&alice, &first] {
        user.submit("/experiences", &invalid, None, 400).await;
        user.submit(
            "/experiences/search",
            &json!({"query":"Filtering","space":"work"}),
            None,
            400,
        )
        .await;
    }
    assert_eq!(
        first.post("/experiences", note.clone()).await,
        json!({"saved":true,"duplicate":false})
    );
    let mut retry = note.clone();
    retry["space"] = json!("personal");
    // The same event can be retried by the original client. A second client
    // deduplicates by content, even when its own event ID differs.
    assert_eq!(
        first.post("/experiences", retry.clone()).await["duplicate"],
        true
    );
    retry["eventId"] = json!("copy-17");
    assert_eq!(second.post("/experiences", retry).await["duplicate"], true);
    let mut changed = note.clone();
    changed["summary"] = json!("Changed observation");
    first.submit("/experiences", &changed, None, 409).await;

    let found = second.post("/experiences/search", personal.clone()).await;
    let rows = found["experiences"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["space"], "personal");
    assert_eq!(rows[0]["summary"], note["summary"]);
    assert_eq!(
        alice.post("/experiences/search", query.clone()).await,
        found
    );
    assert_eq!(guest.get("/search?q=Filtering").await["items"], json!([]));
    assert_eq!(
        other.post("/experiences/search", personal).await["experiences"],
        json!([])
    );
    let path = format!("/experiences/{}", rows[0]["id"].as_str().unwrap());
    bob.check(Method::DELETE, &path, &[404], false).await;
    changed.as_object_mut().unwrap().remove("eventId");
    bob.submit(&format!("{path}/edit"), &changed, None, 404)
        .await;
    // A matching event and matching content in Bob's library belong to Bob.
    assert_eq!(
        other.post("/experiences", note.clone()).await["duplicate"],
        false
    );
    let bob_copy = bob.post("/experiences/search", query.clone()).await;
    assert_ne!(bob_copy["experiences"][0]["id"], rows[0]["id"]);
    assert_eq!(bob_copy["experiences"][0]["summary"], note["summary"]);
    assert_eq!(
        alice.post("/experiences/search", query.clone()).await,
        found
    );

    let reader = grant(
        guest,
        &alice,
        json!({"name":"Reader","scopes":["experience:read"]}),
    )
    .await;
    let writer = grant(
        guest,
        &alice,
        json!({"name":"Writer","scopes":["experience:write"]}),
    )
    .await;
    assert_eq!(reader.get("/agent-policy").await["canWrite"], false);
    assert_eq!(
        reader.post("/experiences/search", query.clone()).await,
        found
    );
    reader.submit("/experiences", &note, None, 403).await;
    assert_eq!(writer.get("/agent-policy").await["canRead"], false);
    writer
        .submit("/experiences/search", &query, None, 403)
        .await;
    // Both the initial save and a replay hide IDs and duplicate status.
    changed["eventId"] = json!("writer-1");
    for entry in [note, changed.clone(), changed] {
        assert_eq!(
            writer.post("/experiences", entry).await,
            json!({"saved":true})
        );
    }
    assert_eq!(
        alice.post("/experiences/search", query.clone()).await["experiences"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(bob.post("/experiences/search", query).await, bob_copy);
}

pub(super) async fn legacy_receipts(server: Server) {
    let guest = &server.guest;
    let owner = guest.login("alice").await;
    owner
        .post("/experiences/mode", json!({"mode":"private"}))
        .await;
    let agent = grant(
        guest,
        &owner,
        json!({"name":"Recorder","scopes":["experience:read","experience:write"]}),
    )
    .await;
    // Before migration 017 signatures preserved insertion order. Browsers could
    // omit the library, agents could have it appended after the event ID, and
    // both could provide it explicitly before the event ID.
    let omitted = json!({"title":"Calibration","summary":"Lower gain.","conditions":"",
        "outcome":"partial","eventId":"old-1"});
    let explicit = json!({"title":"Calibration","summary":"Lower gain.","conditions":"",
        "outcome":"partial","space":"personal","eventId":"old-1"});
    let mut appended = omitted.clone();
    appended["space"] = json!("personal");
    owner.post("/experiences", omitted.clone()).await;
    agent.post("/experiences", omitted.clone()).await;
    for (actor, browser, legacy, retry) in [
        (&owner, true, &omitted, &explicit),
        (&owner, true, &explicit, &omitted),
        (&agent, false, &appended, &explicit),
        (&agent, false, &explicit, &omitted),
    ] {
        let result = sqlx::query(
            "UPDATE experience_events SET signature=$1
            WHERE owner='alice' AND (connection='web')=$2",
        )
        .bind(symbia_domain::digest(legacy))
        .bind(browser)
        .execute(&server.db)
        .await
        .unwrap();
        assert_eq!(result.rows_affected(), 1);
        assert_eq!(
            actor.post("/experiences", retry.clone()).await["duplicate"],
            true
        );
        let mut changed = retry.clone();
        changed["summary"] = json!("Changed gain.");
        actor.submit("/experiences", &changed, None, 409).await;
    }
}

pub(super) async fn privacy_modes(server: Server) {
    let guest = &server.guest;
    let owner = guest.login("alice").await;
    let agent = grant(
        guest,
        &owner,
        json!({"name":"Assistant","scopes":["experience:read","experience:write"]}),
    )
    .await;
    let state = owner.get("/state").await;
    assert_eq!(state["experienceMode"], "manual");
    let initial = &state["experienceRevision"];
    assert!(initial.is_string());
    let mut note =
        json!({"title":"Calibration","summary":"A low gain avoids clipping.","outcome":"partial"});
    let query = json!({"query":"Calibration"});
    let policy = agent.get("/agent-policy").await;
    assert_eq!(policy["space"], "personal");
    assert_eq!(policy["canRead"], true);
    assert_eq!(policy["canWrite"], false);
    assert_eq!(policy["canPropose"], false);
    agent.submit("/experiences", &note, None, 403).await;
    let mut entry = note.clone();
    entry["experienceRevision"] = initial.clone();
    entry["eventId"] = json!("manual-1");
    let saved = owner.post("/experiences", entry.clone()).await;
    assert_eq!(saved["duplicate"], false);
    entry["space"] = json!("personal");
    assert_eq!(
        owner.post("/experiences", entry.clone()).await["duplicate"],
        true
    );
    let path = format!("/experiences/{}", saved["id"].as_str().unwrap());
    let edit = format!("{path}/edit");
    note["summary"] = json!("Lower gain avoids saturation.");
    owner.post(&edit, note.clone()).await;
    let manual = agent.post("/experiences/search", query.clone()).await;
    assert_eq!(manual["experiences"][0]["summary"], note["summary"]);

    let allow = json!({"mode":"private","experienceRevision":initial});
    agent.submit("/experiences/mode", &allow, None, 403).await;
    let private = owner.post("/experiences/mode", allow.clone()).await;
    assert_eq!(private["mode"], "private");
    assert_ne!(private["experienceRevision"], *initial);
    assert_eq!(
        owner.post("/experiences/mode", private.clone()).await,
        private
    );
    assert_eq!(
        owner.get("/state").await["experienceRevision"],
        private["experienceRevision"]
    );
    assert_eq!(agent.get("/agent-policy").await["canWrite"], true);
    // An old precondition must fail even if the requested operation is a replay.
    owner.submit("/experiences/mode", &allow, None, 409).await;
    owner.submit("/experiences", &entry, None, 409).await;
    entry["experienceRevision"] = private["experienceRevision"].clone();
    assert_eq!(owner.post("/experiences", entry).await["duplicate"], true);
    note["experienceRevision"] = private["experienceRevision"].clone();
    note["summary"] = json!("New measurement with reduced gain.");
    agent.submit(&edit, &note, None, 403).await;
    agent.check(Method::DELETE, &path, &[403], false).await;
    owner.post(&edit, note.clone()).await;
    note["summary"] = json!("Second measurement at high gain.");
    assert_eq!(
        agent.post("/experiences", note.clone()).await["duplicate"],
        false
    );
    let before = owner.post("/experiences/search", query.clone()).await;
    assert_eq!(before["experiences"].as_array().unwrap().len(), 2);

    let off = owner
        .post(
            "/experiences/mode",
            json!({"mode":"off","experienceRevision":private["experienceRevision"]}),
        )
        .await;
    assert_ne!(off["experienceRevision"], private["experienceRevision"]);
    owner.submit("/experiences/mode", &private, None, 409).await;
    note["summary"] = json!("Blocked measurement.");
    owner.submit("/experiences", &note, None, 409).await;
    owner.submit(&edit, &note, None, 409).await;
    note["experienceRevision"] = off["experienceRevision"].clone();
    let policy = agent.get("/agent-policy").await;
    assert_eq!(policy["mode"], "off");
    assert_eq!(policy["canWrite"], false);
    assert_eq!(policy["canRead"], true);
    for user in [&owner, &agent] {
        user.submit("/experiences", &note, None, 403).await;
        assert_eq!(
            user.post("/experiences/search", query.clone()).await,
            before
        );
    }
    owner.submit(&edit, &note, None, 403).await;
    owner.check(Method::DELETE, &path, &[200], false).await;
    let remaining = agent.post("/experiences/search", query).await;
    let rows = remaining["experiences"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_ne!(rows[0]["id"], saved["id"]);
    assert_eq!(owner.get("/state").await["experienceMode"], "off");
}
