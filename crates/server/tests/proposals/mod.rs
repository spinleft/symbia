use super::{Method, Server, Value, json};

fn review_path(draft: &Value) -> String {
    format!("/proposals/{}/review", draft["id"].as_str().unwrap())
}

pub(super) async fn run(server: Server) {
    let guest = &server.guest;
    let alice = guest.login("alice").await;
    let bob = guest.login("bob").await;
    let grant = json!({"name":"Laboratory agent","scopes":["draft:create"]});
    let token = bob.post("/tokens", grant).await;
    let agent = guest.with_token(token["token"].as_str().unwrap());
    let post = json!({"eventId":"event-first-article","target":{"action":"article"},
        "publicPayload":{"title":"Peak detection","body":"Discarded preliminary text."},
        "reason":"Internal check for the author"});
    let approve = json!({"action":"approve","revision":1});
    let ignore = json!({"action":"ignore","revision":1});

    // The grant permits submitting a proposal only. It grants neither access
    // to the owner's inbox nor permission to accept a contribution.
    agent.check(Method::GET, "/proposals", &[403], false).await;
    agent
        .submit("/items", &post["publicPayload"], None, 403)
        .await;
    let mut invalid = post.clone();
    invalid["publicPayload"]["body"] = json!("Contact person@example.com");
    agent.submit("/proposals", &invalid, None, 422).await;
    invalid["publicPayload"] = json!({"title":"Measurement","body":"A result","outcome":"failure"});
    agent.submit("/proposals", &invalid, None, 400).await;
    let draft = agent.post("/proposals", post.clone()).await;
    let review = review_path(&draft);
    assert_eq!(draft["status"], "pending");
    assert_eq!(draft["revision"], 1);
    assert!(draft.get("publicPayload").is_none() && draft.get("reason").is_none());
    assert_eq!(agent.post("/proposals", post.clone()).await, draft);
    let mut conflict = post.clone();
    conflict["publicPayload"]["body"] = json!("Changed before retry");
    agent.submit("/proposals", &conflict, None, 409).await;
    agent.submit(&review, &approve, None, 403).await;
    alice.submit(&review, &approve, None, 404).await;
    assert_eq!(alice.get("/proposals").await["proposals"], json!([]));
    let inbox = bob.get("/proposals").await;
    let preview = &inbox["proposals"][0];
    assert_eq!(preview["id"], draft["id"]);
    assert_eq!(preview["client"], "Laboratory agent");
    assert_eq!(preview["reason"], post["reason"]);
    assert_eq!(preview["publicPayload"], post["publicPayload"]);
    assert_eq!(preview["space"], "personal");
    assert_eq!(guest.get("/items").await["items"], json!([]));
    assert_eq!(guest.get("/search?q=Discarded").await["items"], json!([]));
    let sources: i64 = sqlx::query_scalar("SELECT count(*) FROM source_refs")
        .fetch_one(&server.db)
        .await
        .unwrap();
    assert_eq!(sources, 0);

    // A browser must change the text in an edit, then approve the resulting
    // revision. Retrying the agent operation cannot replace the owner's edits.
    let revised = json!({"title":"Peak detection","body":"Short peaks were missed.",
        "conditions":"One sample per window","questions":["What threshold should we use?","How can we retest?"]});
    for op in ["approve", "ignore"] {
        bob.submit(
            &review,
            &json!({"action":op,"revision":1,"publicPayload":revised}),
            None,
            400,
        )
        .await;
    }
    let edited = bob
        .post(
            &review,
            json!({"action":"edit","revision":1,"publicPayload":revised}),
        )
        .await;
    assert_eq!(edited["revision"], 2);
    assert_eq!(
        agent.post("/proposals", post.clone()).await["id"],
        draft["id"]
    );
    assert_eq!(
        bob.get("/proposals").await["proposals"][0]["publicPayload"],
        revised
    );
    bob.submit(&review, &approve, None, 409).await;
    let publish = json!({"action":"approve","revision":2});
    let (first, second) = tokio::join!(
        bob.post(&review, publish.clone()),
        bob.post(&review, publish.clone())
    );
    assert_eq!(first, second);
    assert_eq!(first["status"], "approved");
    assert_eq!(
        guest.get("/items").await["items"].as_array().unwrap().len(),
        1
    );
    assert_eq!(
        agent.post("/proposals", post.clone()).await["status"],
        "approved"
    );
    let id = first["itemId"].as_str().unwrap();
    let url = format!("/items/{id}");
    let article = guest.get(&url).await;
    assert_eq!(article["item"]["body"], revised["body"]);
    assert_eq!(article["item"]["author"], "bob");
    assert!(!article.to_string().contains("Internal check"));
    assert!(!article.to_string().contains("Discarded preliminary"));
    let question = &article["item"]["questions"][1]["id"];
    let answer = json!({"eventId":"event-reply","target":{
        "action":"answer","itemId":id,"version":1,"questionId":question},
        "publicPayload":{"body":"Repeat the trial at several sampling rates."}});
    let mut wrong = answer.clone();
    wrong["target"]["questionId"] = json!("another-question");
    agent.submit("/proposals", &wrong, None, 409).await;
    let response = agent.post("/proposals", answer.clone()).await;
    let reply = bob.post(&review_path(&response), approve.clone()).await;
    let detail = guest.get(&url).await;
    assert_eq!(&detail["comments"][0]["questionId"], question);
    assert!(reply["commentId"].is_string());
    assert_eq!(reply["commentId"], detail["comments"][0]["id"]);

    let trial = json!({"eventId":"event-practice","target":{"action":"practice","itemId":id,"version":1},
        "publicPayload":{"title":"Sampling log","conditions":"Same meter","summary":"Some peaks were lost.","outcome":"partial"}});
    let report = agent.post("/proposals", trial).await;
    let shared = bob.post(&review_path(&report), approve.clone()).await;
    let practice = guest
        .get(&format!(
            "/practices/{}",
            shared["practiceId"].as_str().unwrap()
        ))
        .await;
    assert_eq!(practice["practice"]["links"][0]["usedVersion"], 1);
    assert_eq!(practice["practice"]["links"][0]["id"], id);

    // A reviewed claim may change while a draft is in the inbox. Even if
    // the article has not changed, require a new proposal for the new claim.
    server.drain().await;
    let graph = guest.get(&url).await;
    let point = graph["graph"]["claims"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["sourceKind"] == "item")
        .unwrap();
    let mut feedback = json!({"eventId":"event-feedback","target":{"action":"feedback",
        "itemId":id,"version":1,"claimId":point["id"],"claimVersion":point["version"]},
        "publicPayload":{"outcome":"failure","body":"Peaks were missing at a lower rate."}});
    let failed = agent.post("/proposals", feedback.clone()).await;
    alice
        .post(
            &format!("/claims/{}/review", point["id"].as_str().unwrap()),
            json!({"version":point["version"],"status":"reviewed","reason":"Verified the source."}),
        )
        .await;
    bob.submit(&review_path(&failed), &approve, None, 409).await;
    assert_eq!(guest.get(&url).await["evidence"], json!([]));
    bob.post(&review_path(&failed), ignore.clone()).await;
    feedback["eventId"] = json!("event-feedback-updated");
    feedback["target"]["claimVersion"] = json!(point["version"].as_i64().unwrap() + 1);
    let current = agent.post("/proposals", feedback).await;
    let result = bob.post(&review_path(&current), approve.clone()).await;
    let detail = guest.get(&url).await;
    assert_eq!(detail["evidence"][0]["id"], result["evidenceId"]);
    assert_eq!(detail["evidence"][0]["claimId"], point["id"]);

    let mut citing = json!({"eventId":"event-citation","target":{"action":"article"},
        "publicPayload":{"title":"Reproduction","body":"Result from a new run.",
          "links":[{"target":id,"version":1,"purpose":"evidence"}]}});
    let linked = agent.post("/proposals", citing.clone()).await;
    let posted = bob.post(&review_path(&linked), approve.clone()).await;
    let published = guest
        .get(&format!("/items/{}", posted["itemId"].as_str().unwrap()))
        .await;
    assert_eq!(published["links"][0]["target"], id);
    assert_eq!(published["links"][0]["purpose"], "evidence");
    citing["eventId"] = json!("event-late-citation");
    let cited = agent.post("/proposals", citing).await;
    let mut another = answer.clone();
    another["eventId"] = json!("event-older-answer");
    let stale = agent.post("/proposals", another).await;
    bob.post(
        &format!("{url}/review"),
        json!({"status":"withdrawn","reason":"Retiring this source."}),
    )
    .await;
    for pending in [&stale, &cited] {
        bob.submit(&review_path(pending), &approve, None, 409).await;
        bob.post(&review_path(pending), ignore.clone()).await;
    }

    // Event IDs are local to one connection. An expired or dismissed event
    // is remembered without retaining the draft or re-creating an inbox row.
    let fresh = bob
        .post(
            "/tokens",
            json!({"name":"Other agent","scopes":["draft:create"]}),
        )
        .await;
    let other = guest.with_token(fresh["token"].as_str().unwrap());
    let duplicate = other.post("/proposals", post.clone()).await;
    assert_ne!(duplicate["id"], draft["id"]);
    let dismissed = bob.post(&review_path(&duplicate), ignore.clone()).await;
    assert_eq!(bob.post(&review_path(&duplicate), ignore).await, dismissed);
    assert_eq!(
        other.post("/proposals", post.clone()).await["status"],
        "ignored"
    );
    let mut late = post.clone();
    late["eventId"] = json!("event-expiring");
    let expiring = agent.post("/proposals", late.clone()).await;
    sqlx::query("UPDATE agent_proposals SET expires_at=now() - interval '1 minute' WHERE id=$1")
        .bind(expiring["id"].as_str().unwrap())
        .execute(&server.db)
        .await
        .unwrap();
    bob.submit(&review_path(&expiring), &approve, None, 410)
        .await;
    assert_eq!(bob.get("/proposals").await["proposals"], json!([]));
    assert_eq!(agent.post("/proposals", late).await["status"], "expired");
    let remaining: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM agent_proposals
        WHERE target IS NOT NULL OR public_payload IS NOT NULL OR reason IS NOT NULL",
    )
    .fetch_one(&server.db)
    .await
    .unwrap();
    assert_eq!(remaining, 0);
}
