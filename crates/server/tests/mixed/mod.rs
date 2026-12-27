use super::{Method, Server, json};

pub(super) async fn questions_only(server: Server) {
    let guest = &server.guest;
    let author = guest.login("bob").await;
    let prompts = [
        "你最近在好奇什么？",
        "你希望在这里遇见怎样的人，或读到怎样的分享？",
        "如果让你用一句话向新朋友介绍自己，你会说什么？",
    ];
    let welcome = author
        .post(
            "/items",
            json!({
                "title": "Hello, World!",
                "body": format!("大家好！这是社区的第一帖。欢迎你。\n{}\n很高兴认识大家。", prompts.join("\n")),
                "questions": prompts,
            }),
        )
        .await;
    let post = author
        .post(
            "/items",
            json!({"title":"采样间隔","body":"","questions":["请解释如何统一采样间隔"]}),
        )
        .await;
    let id = post["item"]["id"].as_str().unwrap();
    let question = &post["item"]["questions"][0]["id"];
    let followup = "是否要缩短采样间隔？";
    author
        .post(&format!("/items/{id}/comments"), json!({"body":followup}))
        .await;
    server.drain().await;

    let open = guest.get("/questions?status=open").await;
    let questions = open["questions"].as_array().unwrap();
    assert_eq!(questions.len(), 4);
    assert!(questions.iter().any(|q| &q["id"] == question));
    for prompt in prompts {
        assert!(questions.iter().any(|q| q["body"] == prompt));
    }
    // The parent revision still provides context for an explicit answer.
    let response = author
        .post(
            "/public-answers",
            json!({"questionId":question,"version":1,"confirmed":true}),
        )
        .await;
    assert_eq!(&response["answer"]["questionId"], question);
    let detail = guest.get(&format!("/items/{id}")).await;
    assert_eq!(detail["answers"][0]["id"], response["answer"]["id"]);
    assert_eq!(detail["comments"][0]["body"], followup);

    // Preserve the original question and follow-up. Neither these requests
    // nor their empty parent post should consume an extraction call.
    let refs: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM source_refs s JOIN questions q ON q.id=s.source_id
         WHERE s.kind='question' AND s.item=q.item AND s.body=q.body AND s.active",
    )
    .fetch_one(&server.db)
    .await
    .unwrap();
    assert_eq!(refs, 4);
    let skipped: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM graph_jobs j JOIN source_refs s ON s.id=j.source_ref
         WHERE s.kind='question' AND j.status='obsolete' AND j.attempts=0 AND j.debit IS NULL",
    )
    .fetch_one(&server.db)
    .await
    .unwrap();
    assert_eq!(skipped, 4);
    let completed: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM graph_jobs j JOIN source_refs s ON s.id=j.source_ref
         WHERE s.item=$1 AND s.kind IN ('item','comment') AND j.status='done'
         AND j.attempts=0 AND j.debit IS NULL",
    )
    .bind(id)
    .fetch_one(&server.db)
    .await
    .unwrap();
    assert_eq!(completed, 2);
    let unexpected: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM graph_jobs j JOIN source_refs s ON s.id=j.source_ref
         WHERE j.stage<>'extract' OR (s.kind='item' AND j.status<>'done')",
    )
    .fetch_one(&server.db)
    .await
    .unwrap();
    assert_eq!(unexpected, 0);
    let graph = guest.get("/graph").await;
    let welcome_id = welcome["item"]["id"].as_str().unwrap();
    let welcome_detail = guest.get(&format!("/items/{welcome_id}")).await;
    for page in [&graph, &welcome_detail["graph"], &detail["graph"]] {
        for key in ["claims", "concepts", "relations"] {
            assert_eq!(page[key], json!([]), "{key}");
        }
    }
    for item in [welcome_id, id] {
        let progress = guest.get(&format!("/items/{item}/progress")).await;
        assert_eq!(progress["pending"], false);
        assert!(progress["current"].is_null());
    }
}

pub(super) async fn run(server: Server) {
    let guest = &server.guest;
    let admin = guest.login("alice").await;
    let bob = guest.login("bob").await;
    let carol = guest.login("carol").await;
    let practice=bob.post("/practices",json!({"confirmed":true,"entry":{
        "title":"Sampling log","conditions":"One day","summary":"The meter reported lower energy use.","outcome":"partial"
    }})).await;
    let practice_id = practice["id"].as_str().unwrap();
    let permalink = format!("/p/{practice_id}");
    guest.redirect(&permalink, "/#/browse/practices").await;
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
    guest
        .redirect(
            &permalink,
            &format!("/#/read/{id}?practiceId={practice_id}"),
        )
        .await;
    assert_eq!(guest.get("/questions?limit=1").await["nextCursor"], 1);
    assert_eq!(
        guest.get("/questions?limit=1&cursor=1").await["questions"][0]["id"],
        a
    );
    assert_eq!(guest.get("/search?q=threshold").await["items"][0]["id"], id);
    let home = guest.get("/state").await;
    let card = home["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == id)
        .unwrap();
    assert_eq!(card["author"], "bob");
    assert!(card["agent"].is_null());
    assert_eq!(card["title"], "Lower power sampling");
    assert_eq!(card["questions"][0]["body"], "How can we detect peaks?");
    guest.redirect("/questions", "/#/browse/questions").await;
    guest
        .redirect(&format!("/i/{id}"), &format!("/#/read/{id}"))
        .await;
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
    let answer = &answer_ids[0];
    let detail = guest.get(&format!("/public-answers/{answer}")).await;
    assert_eq!(detail["answer"]["questionId"], a);
    guest
        .redirect(
            &format!("/answers/{answer}"),
            &format!("/#/read/{id}?answerId={answer}"),
        )
        .await;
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
            .all(|c| c["sourceKind"] != "question" && c["kind"] != "question")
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
