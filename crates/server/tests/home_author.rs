//! The same route serves signed-in browsers and public profile links.
#[allow(dead_code)]
mod support;

use reqwest::{Method, header};
use serde_json::{Value, json};

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn personal_history_and_versioned_experience_changes() {
    support::isolated(|server| async move {
        let alice = server.guest.login("alice").await;
        let bob = server.guest.login("bob").await;
        sqlx::raw_sql(
            "INSERT INTO items(id,author,title,body,created_at)
                SELECT 'history-'||n,'alice','笔记','读书记录',now()-interval '2 days'
                FROM generate_series(1,151) n;
             INSERT INTO items(id,author,title,body)
                SELECT 'recent-'||n,'bob','近期内容','新记录' FROM generate_series(1,150) n;
             INSERT INTO items(id,author,title,body,status)
                VALUES ('retired','alice','已撤回','旧记录','withdrawn');",
        )
        .execute(&server.db)
        .await
        .unwrap();
        let state = alice.get("/state").await;
        assert_eq!(state["ownPostCount"], 151);
        assert!(state["items"].as_array().unwrap().iter().all(|i| i["author"] == "bob"));
        let history: Value = serde_json::from_str(&alice.html("/home/author?id=alice", 200).await).unwrap();
        assert_eq!(history["items"].as_array().unwrap().len(), 151);

        let mut note = json!({"title":"实验","summary":"首次记录","conditions":"晴天","outcome":"partial",
            "details":{"limitations":["只有一天的记录"]}});
        let receipt = alice.post("/experiences",note.clone()).await;
        let id = receipt["id"].as_str().unwrap();
        let path = format!("/api/v1/experiences/{id}");
        let edit = |tag: &str, value: &Value| alice
            .site_request(Method::POST,&format!("{path}/edit"))
            .header(header::IF_MATCH,tag).json(value).send();
        let remove = |client: &support::Api, tag: &str| client.site_request(Method::DELETE,&path)
            .header(header::IF_MATCH,tag).send();
        note["summary"] = json!("第二次记录");
        assert_eq!(edit("\"1\"", &note).await.unwrap().status(),200);
        note["summary"] = json!("来自过期页面的修改");
        assert_eq!(edit("\"1\"", &note).await.unwrap().status(),412);
        assert_eq!(remove(&alice,"invalid").await.unwrap().status(),400);
        assert_eq!(remove(&bob,"\"2\"").await.unwrap().status(),404);
        assert_eq!(remove(&alice,"\"1\"").await.unwrap().status(),412);
        let found = alice.post("/experiences/search",json!({"space":"personal"})).await;
        assert_eq!(found["experiences"][0]["summary"],"第二次记录");
        assert_eq!(found["experiences"][0]["details"],note["details"]);
        assert_eq!(remove(&alice,"\"2\"").await.unwrap().status(),200);
        let after = alice.post("/experiences/search",json!({"space":"personal"})).await;
        assert_eq!(after["experiences"],json!([]));
    })
    .await;
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn profile_links_only_reveal_public_activity_and_follow_counts() {
    support::isolated(|server| async move {
        let guest = &server.guest;
        let alice = guest.login("alice").await;
        let bob = guest.login("bob").await;
        let path = "/home/author?id=alice";
        let insights = "/home/author?id=alice&insights=1";
        guest.html("/home/author", 400).await;
        guest.html("/home/author?id=alice&insights=2", 400).await;
        guest.html("/home/author?id=alice&id=bob", 400).await;
        for id in ["%20", ".", "..", "symbia", "a%2Fb", "a%5Cb", "a%00b"] {
            guest.html(&format!("/home/author?id={id}"), 400).await;
        }
        guest.html(path, 404).await;
        guest.html(insights, 404).await;
        bob.html(path, 404).await;
        let empty: Value = serde_json::from_str(&alice.html(path, 200).await).unwrap();
        assert_eq!(empty["author"]["id"], "alice");
        assert_eq!(empty["items"], json!([]));
        assert_eq!(empty["canFollow"], false);

        let published = alice
            .post(
                "/items",
                json!({"title":"观察记录","body":"水温下降了两度。"}),
            )
            .await;
        let follow = |enabled| {
            bob.post(
                "/marks",
                json!({"kind":"creator","target":"alice","enabled":enabled}),
            )
        };
        follow(true).await;
        let response = guest.site_request(Method::GET, path).send().await.unwrap();
        assert_eq!(response.status(), 200);
        assert!(
            response.headers()[header::CACHE_CONTROL]
                .to_str()
                .unwrap()
                .contains("no-store")
        );
        let page: Value = response.json().await.unwrap();
        assert_eq!(page["items"][0]["id"], published["item"]["id"]);
        assert_eq!(page["canFollow"], true);
        assert_eq!(page["followers"], 1);
        assert!(!page.to_string().contains("bob"));
        assert_eq!(
            serde_json::from_str::<Value>(&alice.html(path, 200).await).unwrap(),
            page
        );
        let graph: Value = serde_json::from_str(&guest.html(insights, 200).await).unwrap();
        assert_eq!(graph, json!({"claims":[]}));
        follow(false).await;
        let updated: Value = serde_json::from_str(&guest.html(path, 200).await).unwrap();
        assert_eq!(updated["followers"], 0);

        // A public trial or visible answer may expose the author without
        // qualifying them as a creator. Check the actual mark permission too.
        sqlx::raw_sql(
            "INSERT INTO users(id,name) VALUES ('测试 作者','测试');
             INSERT INTO evidence(id,item,author,source,outcome,body)
                 SELECT 'trial',id,'测试 作者','example','partial','Result' FROM items;
             INSERT INTO questions(id,item,author,body)
                 SELECT 'why',id,'alice','What changed?' FROM items;
             INSERT INTO public_answers(id,question,version,requester,fingerprint,sources,status)
                 VALUES ('answer','why',1,'carol','example','[]','published');
             INSERT INTO answer_blocks(id,answer,position,body) VALUES ('block','answer',1,'Cooling.');
             INSERT INTO block_inputs(block,source_ref,generation)
                 SELECT 'block',id,generation FROM source_refs WHERE kind='item';",
        )
        .execute(&server.db)
        .await
        .unwrap();
        for id in ["测试 作者", "carol"] {
            let url = format!("/home/author?id={}",url::form_urlencoded::byte_serialize(id.as_bytes()).collect::<String>());
            let page: Value = serde_json::from_str(&guest.html(&url, 200).await).unwrap();
            assert_eq!(page["author"]["id"], id);
            assert_eq!(page["canFollow"], false);
            bob.submit("/marks", &json!({"kind":"creator","target":id,"enabled":true}),None,404).await;
        }
        sqlx::raw_sql(
            "INSERT INTO comments(id,item,author,body)
                 SELECT 'comment',id,'测试 作者','Response' FROM items;
             INSERT INTO practices(id,author,entry,source)
                 VALUES ('practice','carol','{}','example');",
        )
        .execute(&server.db)
        .await
        .unwrap();
        for id in ["测试 作者", "carol"] {
            let url = format!("/home/author?id={}",url::form_urlencoded::byte_serialize(id.as_bytes()).collect::<String>());
            let page: Value = serde_json::from_str(&guest.html(&url, 200).await).unwrap();
            assert_eq!(page["canFollow"], true);
            bob.post("/marks", json!({"kind":"creator","target":id,"enabled":true})).await;
        }
    })
    .await;
}
