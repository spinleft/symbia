use super::{Method, Server, json};

pub(super) async fn run(server: Server) {
    let guest = &server.guest;
    let admin = guest.login("alice").await;
    let bob = guest.login("bob").await;
    let carol = guest.login("carol").await;
    let practice=bob.post("/practices",json!({"confirmed":true,"entry":{
        "title":"Sampling log","conditions":"One day","summary":"The meter reported lower energy use.","outcome":"partial"
    }})).await;
    let article = json!({"title":"Lower power sampling","body":"Energy use fell by 18 percent. Adaptive sampling may help.",
        "invite":"How can we repeat this?","conditions":"Same device","practiceIds":[practice["id"]],
        "questions":["How can we detect peaks?","What is a useful threshold?"]});
    let created = bob.post("/items", article.clone()).await;
    let item = &created["item"];
    let id = item["id"].as_str().unwrap();
    let url = format!("/items/{id}");
    let questions = item["questions"].as_array().unwrap();
    assert_eq!(questions.len(), 2);
    let a = questions[0]["id"].as_str().unwrap();
    let b = questions[1]["id"].as_str().unwrap();
    assert_ne!(a, b);
    assert_eq!(guest.get(&url).await["practices"][0]["id"], practice["id"]);
    assert_eq!(guest.get("/questions?limit=1").await["nextCursor"], 1);
    assert_eq!(
        guest.get("/questions?limit=1&cursor=1").await["questions"][0]["id"],
        a
    );
    assert_eq!(guest.get("/search?q=threshold").await["items"][0]["id"], id);
    assert!(
        guest
            .html("/questions?view=reader", 200)
            .await
            .contains("detect peaks")
    );
    let change = format!("/questions/{a}/status");
    let partial = json!({"revision":1,"status":"partial"});
    carol.submit(&change, &partial, None, 403).await;
    bob.post(&change, partial.clone()).await;
    bob.submit(&change, &partial, None, 409).await;
    bob.post(&change, json!({"revision":2,"status":"resolved"}))
        .await;
    for _ in 0..2 {
        carol
            .post(&format!("/questions/{b}/follow"), json!({}))
            .await;
    }
    let open = guest.get("/questions?status=open").await;
    assert_eq!(open["questions"].as_array().unwrap().len(), 1);
    assert_eq!(open["questions"][0]["id"], b);
    assert_eq!(open["questions"][0]["demands"], 2);
    assert_eq!(
        guest.get("/questions?status=resolved").await["questions"][0]["id"],
        a
    );
    bob.post(&change, json!({"revision":3,"status":"open"}))
        .await;
    let more = format!("{url}/questions");
    let next = json!({"version":1,"body":"Can this be reproduced?"});
    let added = carol.post(&more, next.clone()).await;
    assert_eq!(
        bob.get("/state").await["notifications"][0]["questionId"],
        added["id"]
    );
    carol.submit(&more, &next, None, 409).await;
    carol
        .submit(&more, &json!({"version":2,"body":"Retry?"}), None, 409)
        .await;
    let detail = guest.get(&url).await;
    assert_eq!(detail["item"]["questions"].as_array().unwrap().len(), 3);
    assert_eq!(detail["item"]["version"], 1);
    assert_eq!(detail["answers"], json!([]));
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM public_answers")
            .fetch_one(&server.db)
            .await
            .unwrap(),
        0
    );
    // Members can discuss one prompt without mixing responses into its sibling.
    let comments = format!("{url}/comments");
    carol
        .post(
            &comments,
            json!({"body":"Use a short moving window.","questionId":a}),
        )
        .await;
    let response = guest.get(&url).await["comments"][0].clone();
    assert_eq!(response["questionId"], a);
    let notices = bob.get("/state").await;
    let reply = &notices["notifications"][0];
    assert_eq!(reply["questionId"], a);
    assert_eq!(reply["commentId"], response["id"]);
    bob.post(
        &comments,
        json!({"body":"What window length?","parent":response["id"]}),
    )
    .await;
    assert_eq!(guest.get(&url).await["comments"][1]["questionId"], a);
    bob.submit(
        &comments,
        &json!({"body":"Wrong thread","parent":response["id"],"questionId":b}),
        None,
        400,
    )
    .await;
    let separate = carol
        .post(
            "/items",
            json!({"title":"Related reading","body":"An independent record."}),
        )
        .await;
    let other = separate["item"]["id"].as_str().unwrap();
    bob.submit(
        &format!("/items/{other}/comments"),
        &json!({"body":"Wrong content","questionId":a}),
        None,
        400,
    )
    .await;
    let mut answer_ids = Vec::new();
    for q in [a, b] {
        let answer = bob
            .post(
                "/public-answers",
                json!({"questionId":q,"version":1,"confirmed":true}),
            )
            .await;
        assert_eq!(answer["answer"]["questionId"], q);
        assert_eq!(answer["answer"]["itemId"], id);
        answer_ids.push(answer["answer"]["id"].as_str().unwrap().to_owned());
    }
    assert_ne!(answer_ids[0], answer_ids[1]);
    // Carol follows only b. A cache hit must not notify her twice.
    let reused = bob
        .post(
            "/public-answers",
            json!({"questionId":b,"version":1,"confirmed":true}),
        )
        .await;
    assert_eq!(reused["reused"], true);
    let state = carol.get("/state").await;
    let ai_notices: Vec<_> = state["notifications"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| {
            n["text"]
                .as_str()
                .unwrap()
                .contains("Community AI answered")
        })
        .collect();
    assert_eq!(ai_notices.len(), 1);
    assert_eq!(ai_notices[0]["questionId"], b);
    bob.post(
        &format!("/questions/{b}/status"),
        json!({"revision":1,"status":"partial"}),
    )
    .await;
    assert_eq!(
        carol.get("/state").await["notifications"][0]["questionId"],
        b
    );
    let answered = guest.get(&url).await;
    assert_eq!(answered["answers"].as_array().unwrap().len(), 2);
    assert_eq!(answered["item"]["questions"][0]["status"], "open");
    assert!(
        guest
            .html(&format!("/answers/{}", answer_ids[0]), 200)
            .await
            .contains(&format!("/i/{id}#q-{a}"))
    );
    server.drain().await;
    let graph = guest.get(&url).await;
    let point = graph["graph"]["claims"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["sourceKind"] == "item")
        .unwrap();
    let claim = point["id"].as_str().unwrap();
    let review = format!("/claims/{claim}/review");
    let approval =
        json!({"version":point["version"],"status":"reviewed","reason":"Compared the source."});
    bob.submit(&review, &approval, None, 403).await;
    admin.post(&review, approval.clone()).await;
    admin.submit(&review, &approval, None, 409).await;
    let failure = json!({"itemId":id,"claimId":claim,"usedVersion":1,"expectedVersion":1,"confirmed":true,"outcome":"failure","body":"Our low-power trial failed."});
    carol
        .submit(
            "/outcomes",
            &json!({"itemId":other,"claimId":claim,"outcome":"failure","body":"Wrong target"}),
            None,
            409,
        )
        .await;
    let evidence = carol.post("/outcomes", failure).await;
    // One trial described as feedback and as a report still counts once.
    let mut record = json!({"confirmed":true,"entry":{
        "title":"Peak detection trial","conditions":"One device","summary":"The detector missed peaks.","outcome":"failure"
    },"itemIds":[id],"versions":[{"itemId":id,"usedVersion":1,"expectedVersion":1,"evidenceId":evidence["id"]}]});
    carol.submit("/practices", &record, None, 400).await;
    record["versions"][0]["claimId"] = json!(claim);
    let report = carol.post("/practices", record).await;
    let report_url = format!("/practices/{}", report["id"].as_str().unwrap());
    let published = guest.get(&report_url).await;
    assert_eq!(published["practice"]["links"][0]["claimId"], claim);
    assert_eq!(
        published["practice"]["links"][0]["evidenceId"],
        evidence["id"]
    );
    let changed = guest.get(&url).await;
    assert_eq!(changed["item"]["version"], 1);
    assert_eq!(changed["item"]["status"], "published");
    assert_eq!(changed["item"]["body"], article["body"]);
    assert_eq!(changed["evidence"][0]["claimId"], claim);
    assert_eq!(changed["item"]["reports"]["failure"], 1);
    let compact = guest.get("/search?q=threshold&view=agent").await;
    let hit = &compact["items"][0];
    assert_eq!(hit["id"], id);
    assert_eq!(hit["counterexamples"][0]["claimId"], claim);
    assert_eq!(hit["failedPractices"], json!([]));
    assert!(!hit["claims"].as_array().unwrap().is_empty());
    let points = changed["graph"]["claims"].as_array().unwrap();
    assert!(
        points
            .iter()
            .any(|c| c["id"] == claim && c["status"] == "disputed")
    );
    assert!(
        points
            .iter()
            .any(|c| c["sourceKind"] == "question" && c["status"] == "candidate")
    );
    bob.post(
        &format!("{url}/review"),
        json!({"status":"withdrawn","reason":"End of trial."}),
    )
    .await;
    assert_eq!(guest.get("/questions").await["questions"], json!([]));
    assert_eq!(guest.get("/search?q=threshold").await["items"], json!([]));
    bob.submit(
        &change,
        &json!({"revision":4,"status":"partial"}),
        None,
        404,
    )
    .await;
    for id in answer_ids {
        guest
            .check(Method::GET, &format!("/public-answers/{id}"), &[404], false)
            .await;
    }
}
