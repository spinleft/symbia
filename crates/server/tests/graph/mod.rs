use super::{Method, Server, json};

pub(super) async fn run(server: Server) {
    let guest = &server.guest;
    assert_eq!(guest.get("/state").await["items"], json!([]));
    assert_eq!(guest.get("/graph").await["claims"], json!([]));
    assert!(
        guest
            .html("/explore?view=reader", 200)
            .await
            .contains("暂无公开知识点")
    );

    let alice = guest.login("alice").await;
    let bob = guest.login("bob").await;
    let post = json!({"title":"Cooling a control room","body":"Night ventilation reduced the peak indoor temperature."});
    let original = alice.post("/items", post.clone()).await;
    let id = original["item"]["id"].as_str().unwrap();
    let path = format!("/items/{id}");
    let reading = bob
        .post(
            "/items",
            json!({"title":"Wind in cities","body":"Wind direction varied in the afternoon."}),
        )
        .await;
    let other = &reading["item"]["id"];
    let mut cited = json!({"title":"Reducing energy use in summer","body":"The trial suggests a possible reduction in energy use.","links":[
        {"target":id,"version":2,"purpose":"evidence"},
        {"target":other,"version":1,"purpose":"reading"}]});
    bob.submit("/items", &cited, None, 409).await;
    cited["links"][0]["version"] = json!(1);
    let reply = bob.post("/items", cited.clone()).await;
    let second = format!("/items/{}", reply["item"]["id"].as_str().unwrap());
    let detail = guest.get(&second).await;
    assert_eq!(detail["links"].as_array().unwrap().len(), 2);
    assert_eq!(
        guest.get(&path).await["backlinks"][0]["target"],
        reply["item"]["id"]
    );
    server.drain().await;
    let detail = guest.get(&path).await;
    let claim = &detail["graph"]["claims"][0];
    let correction = format!(
        "/claims/{}/corrections",
        claim["id"]
            .as_str()
            .expect("Worker should publish the claim")
    );
    let mut data = json!({"version":claim["version"],"sourceVersion":2,"body":"Only the night shift was measured."});
    bob.submit(&correction, &data, None, 403).await;
    alice.submit(&correction, &data, None, 409).await;
    data["sourceVersion"] = json!(1);
    alice.post(&correction, data.clone()).await;
    alice.submit(&correction, &data, None, 409).await;
    let corrected = guest.get(&path).await;
    assert_eq!(corrected["item"]["body"], post["body"]);
    assert!(
        !corrected["graph"]["claims"]
            .as_array()
            .unwrap()
            .contains(claim)
    );
    server.drain().await;
    assert!(
        !guest.get(&path).await["graph"]["claims"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let carol = guest.login("carol").await;
    // A subscriber to both sources should receive a single link to the new post.
    for target in [json!(id), reply["item"]["id"].clone()] {
        alice
            .post(
                "/marks",
                json!({"kind":"subscribe","target":target,"enabled":true}),
            )
            .await;
    }
    let synthesis = carol
        .post(
            "/items",
            json!({"title":"Summary","body":"Comparison",
        "links":[{"target":id,"version":1,"purpose":"evidence"},
                 {"target":reply["item"]["id"],"version":1,"purpose":"evidence"}]}),
        )
        .await;
    let notified: i64 =
        sqlx::query_scalar("SELECT count(*) FROM notices WHERE owner='alice' AND item=$1")
            .bind(synthesis["item"]["id"].as_str().unwrap())
            .fetch_one(&server.db)
            .await
            .unwrap();
    assert_eq!(notified, 1);
    let extension = json!({"title":"Testing insulation","body":"This depends on the energy estimate.",
        "links":[{"target":reply["item"]["id"],"version":1,"purpose":"evidence"}]});
    let third = carol.post("/items", extension.clone()).await;
    let third_path = format!("/items/{}", third["item"]["id"].as_str().unwrap());
    server.drain().await;
    assert_eq!(
        guest.get(&third_path).await["links"][0]["status"],
        "current"
    );
    let withdrawal = json!({"status":"withdrawn","reason":"The measurements were not calibrated."});
    bob.submit(&format!("{path}/review"), &withdrawal, None, 403)
        .await;
    alice.post(&format!("{path}/review"), withdrawal).await;
    let retained = guest.get(&second).await;
    assert_eq!(retained["item"]["body"], cited["body"]);
    let links = retained["links"].as_array().unwrap();
    let dependency = links.iter().find(|l| l["target"] == id).unwrap();
    assert_eq!(dependency["status"], "withdrawn");
    assert_eq!(dependency["title"], "");
    assert_eq!(
        links.iter().find(|l| l["target"] == *other).unwrap()["status"],
        "current"
    );
    assert_eq!(retained["graph"]["claims"], json!([]));
    assert!(
        !guest
            .get("/graph")
            .await
            .to_string()
            .contains("Night ventilation")
    );
    let active: i64 =
        sqlx::query_scalar("SELECT count(*) FROM source_refs WHERE item=$1 AND active")
            .bind(id)
            .fetch_one(&server.db)
            .await
            .unwrap();
    assert_eq!(active, 0);
    // A read must already be safe while the refresh worker is stopped.
    let dependent = guest.get(&third_path).await;
    assert_eq!(dependent["item"]["body"], extension["body"]);
    assert_eq!(dependent["links"][0]["status"], "changed");
    assert_eq!(dependent["graph"]["claims"], json!([]));
    carol.submit("/items", &extension, None, 409).await;
    server.drain().await;
    server.drain().await;
    let alerts:i64=sqlx::query_scalar("SELECT count(*) FROM notices WHERE owner='carol' AND item=$1 AND message LIKE '%Cited evidence changed%'")
        .bind(third["item"]["id"].as_str().unwrap()).fetch_one(&server.db).await.unwrap();
    assert_eq!(alerts, 1);

    // 20 sources with both purposes plus the original reading link.
    let article = other.as_str().unwrap();
    for n in 0..20 {
        alice
            .post(
                "/items",
                json!({"title":format!("Observation {n}"),"body":"New independent data.",
            "links":[{"target":article,"purpose":"reading","version":1},
                     {"target":article,"purpose":"evidence","version":1}]}),
            )
            .await;
    }
    let path = format!("/items/{article}");
    let first = guest.get(&path).await;
    let cursor = first["nextBacklinkCursor"].as_str().unwrap();
    let last = guest.get(&format!("{path}?backlinkCursor={cursor}")).await;
    let rows = first["backlinks"].as_array().unwrap();
    assert_eq!(rows.len(), 40);
    assert_eq!(last["backlinks"].as_array().unwrap().len(), 1);
    assert!(!rows.contains(&last["backlinks"][0]));
    assert!(last["nextBacklinkCursor"].is_null());
    assert!(
        guest
            .html(&format!("/i/{article}?view=reader"), 200)
            .await
            .contains("backlinkCursor=")
    );
    guest
        .check(
            Method::GET,
            &format!("{path}?backlinkCursor=bad"),
            &[400],
            false,
        )
        .await;
}
