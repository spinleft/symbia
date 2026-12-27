//! The header is session-scoped, and guessing a notification ID never marks
//! somebody else's inbox as read.
#[allow(dead_code)]
mod support;

use reqwest::{Method, RequestBuilder, header};
use serde_json::{Value, json};
use support::Api;

async fn private(request: RequestBuilder) -> Value {
    let response = request.send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(
        response.headers()[header::CACHE_CONTROL],
        "private, no-store"
    );
    response.json().await.unwrap()
}

fn inbox(client: &Api) -> RequestBuilder {
    client.site_request(Method::GET, "/home/inbox")
}

fn people(client: &Api, owner: &str) -> RequestBuilder {
    client
        .site_request(Method::GET, "/home/people")
        .header("x-symbia-account", owner)
}

fn mark(client: &Api, owner: &str, id: &str) -> RequestBuilder {
    client
        .site_request(Method::POST, "/home/inbox")
        .header("x-symbia-account", owner)
        .json(&json!({"id":id}))
}

fn postpone(client: &Api, owner: &str, slot: &str) -> RequestBuilder {
    client
        .site_request(Method::POST, "/home/review-later")
        .header("x-symbia-account", owner)
        .json(&json!({"slot":slot}))
}

async fn check_reviews(client: &Api, proposals: i64, drafts: i64, pending: i64, later: &[&str]) {
    let state = client.get("/state").await;
    let badge = private(inbox(client)).await;
    assert_eq!(state["proposalCount"], proposals);
    assert_eq!(badge["drafts"], drafts);
    assert_eq!(state["pendingCount"], pending);
    assert_eq!(badge["pendingCount"], pending);
    if later.is_empty() {
        assert!(badge.get("later").is_none());
    } else {
        assert_eq!(badge["later"], json!(later));
    }
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn pending_counts_follow_the_owner_and_the_current_revision_of_both_queues() {
    support::isolated(|server| async move {
        let alice = server.guest.login("alice").await;
        let bob = server.guest.login("bob").await;
        // The HTTP fixture disables background workers. Seed a completed job
        // alongside a live proposal and a proposal awaiting expiry cleanup.
        sqlx::raw_sql(
            "INSERT INTO automation_projects(id,owner,name) VALUES('p','bob','Notes');
             INSERT INTO automation_rules(id,owner,project_id,action,connection_id,grant_version,
               model,monthly_limit,time_zone,expires_at)
               VALUES('r','bob','p','weekly','demo','v1','demo',1,'UTC',now()+interval '1 day');
             INSERT INTO automation_jobs(id,owner,rule_id,trigger,source_ids,source_hash,event_key,status)
               VALUES('j','bob','r','weekly','{}','hash','event','done');
             INSERT INTO automation_drafts(id,owner,job_id,action,title,body,original_title,original_body)
               VALUES('weekly','bob','j','weekly','Review','Text','Review','Text');
             INSERT INTO agent_proposals(id,owner,connection,space,event_hash,signature,target,public_payload,expires_at)
               VALUES('first','bob','agent','personal','e1','sig','{}','{}',now()+interval '1 day'),
                     ('old','bob','agent','personal','e2','sig','{}','{}',now()-interval '1 day');
             INSERT INTO deferred_reviews(owner,slot) VALUES('bob','proposal/old/1'),('alice','draft/weekly/1')",
        )
        .execute(&server.db)
        .await
        .unwrap();
        check_reviews(&alice, 0, 0, 0, &[]).await;
        check_reviews(&bob, 1, 1, 2, &[]).await;
        let draft = "draft/weekly/1";
        let proposal = "proposal/first/1";
        for slot in [draft, proposal] {
            assert_eq!(postpone(&alice, "alice", slot).send().await.unwrap().status(), 409);
            assert_eq!(postpone(&bob, "bob", slot).send().await.unwrap().status(), 200);
        }
        check_reviews(&bob, 1, 1, 0, &[draft, proposal]).await;
        assert_eq!(postpone(&alice, "alice", "").send().await.unwrap().status(), 200);
        check_reviews(&bob, 1, 1, 0, &[draft, proposal]).await;

        // Even a stale slot left by a concurrent postponement must not
        // suppress a new revision or show up in the list of deferred reviews.
        sqlx::raw_sql(
            "UPDATE automation_drafts SET revision=2 WHERE id='weekly';
             INSERT INTO deferred_reviews(owner,slot) VALUES('bob','draft/weekly/1')",
        )
        .execute(&server.db)
        .await
        .unwrap();
        check_reviews(&bob, 1, 1, 1, &[proposal]).await;
        assert_eq!(postpone(&bob, "bob", draft).send().await.unwrap().status(), 409);
        assert_eq!(postpone(&bob, "bob", "").send().await.unwrap().status(), 200);
        check_reviews(&bob, 1, 1, 2, &[]).await;
        bob.post("/drafts/weekly/review", json!({"action":"ignore","revision":2})).await;
        check_reviews(&bob, 1, 0, 1, &[]).await;
    })
    .await;
}

fn history(client: &Api, owner: &str, before: &str, unread: bool) -> RequestBuilder {
    client
        .site_request(
            Method::GET,
            &format!("/home/inbox?before={before}&unread={unread}"),
        )
        .header("x-symbia-account", owner)
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn private_question_follows_and_notice_cursors_survive_return_visits() {
    support::isolated(|server| async move {
        let alice = server.guest.login("alice").await;
        let bob = server.guest.login("bob").await;
        let carol = server.guest.login("carol").await;
        let item = alice.post("/items",json!({
            "title":"复查笔记","body":"按版本记录不同的译文。","questions":["如何定位相同的句子？"]
        })).await;
        let id = item["item"]["id"].as_str().unwrap();
        let question = item["item"]["questions"][0]["id"].as_str().unwrap();
        let follow = format!("/questions/{question}/follow");
        for _ in 0..2 {
            assert_eq!(bob.post(&follow, json!({})).await["demands"], 2);
        }
        let public = server.guest.get(&format!("/items/{id}")).await;
        assert_eq!(public["item"]["questions"][0]["demands"], 2);
        assert!(public["item"]["questions"][0].get("followed").is_none());
        assert_eq!(public, bob.get(&format!("/items/{id}")).await);
        assert_eq!(carol.get("/state").await["followedQuestions"], json!([]));

        // Tied timestamps are common in batches. Only the older pages contain unread notices.
        sqlx::query(
            "INSERT INTO notices(id,owner,item,message,seen,created_at)
            SELECT 'notice-' || lpad(n::text,3,'0'),'bob',$1,'消息',n>83,now()
            FROM generate_series(1,163) n",
        )
        .bind(id)
        .execute(&server.db)
        .await
        .unwrap();
        let state = bob.get("/state").await;
        assert_eq!(state["followedQuestions"], json!([question]));
        assert_eq!(state["notifications"].as_array().unwrap().len(), 80);
        assert_eq!(state["notificationUnread"], 83);
        let badge = private(inbox(&bob)).await;
        assert_eq!(badge["latestNoticeId"], "notice-163");
        assert_eq!(badge["latestNoticeId"], state["notifications"][0]["id"]);
        assert!(private(inbox(&carol)).await["latestNoticeId"].is_null());
        assert_eq!(state["noticeCursor"], "notice-084");
        let before = state["noticeCursor"].as_str().unwrap();
        assert_eq!(
            history(&server.guest, "bob", before, false)
                .send()
                .await
                .unwrap()
                .status(),
            401
        );
        assert_eq!(
            history(&carol, "bob", before, false)
                .send()
                .await
                .unwrap()
                .status(),
            409
        );
        assert_eq!(
            private(history(&carol, "carol", before, false)).await["notifications"],
            json!([])
        );
        assert_eq!(
            history(&bob, "bob", "", true)
                .send()
                .await
                .unwrap()
                .status(),
            400
        );
        let older = private(history(&bob, "bob", before, true)).await;
        assert_eq!(older["notifications"][0]["id"], "notice-083");
        assert_eq!(older["noticeCursor"], "notice-004");
        let anchor = older["noticeCursor"].as_str().unwrap();
        assert_eq!(private(mark(&bob, "bob", anchor)).await["unread"], 82);
        let oldest = private(history(&bob, "bob", anchor, true)).await;
        assert_eq!(oldest["notifications"].as_array().unwrap().len(), 3);
        assert_eq!(oldest["notifications"][0]["id"], "notice-003");
        assert!(oldest["noticeCursor"].is_null());
        bob.post("/notifications/read", json!({})).await;
        assert_eq!(
            private(history(&bob, "bob", before, true)).await["notifications"],
            json!([])
        );
        assert_eq!(
            private(history(&bob, "bob", before, false)).await["notifications"][0]["read"],
            true
        );
        assert_eq!(private(inbox(&bob)).await["unread"], 0);
        sqlx::query(
            "INSERT INTO notices(id,owner,item,message,seen) VALUES ('new','bob',$1,'稍后阅读',true)",
        )
        .bind(id)
        .execute(&server.db)
        .await
        .unwrap();
        let latest = private(inbox(&bob)).await;
        assert_eq!(latest["unread"], 0);
        assert_eq!(latest["latestNoticeId"], "new");
    })
    .await;
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn only_the_owner_can_read_personal_relationships_and_acknowledge_notices() {
    support::isolated(|server| async move {
        let guest = &server.guest;
        assert_eq!(private(inbox(guest)).await, json!({}));
        let alice = guest.login("alice").await;
        let bob = guest.login("bob").await;
        assert_eq!(people(guest, "alice").send().await.unwrap().status(), 401);
        assert_eq!(people(&bob, "alice").send().await.unwrap().status(), 409);
        assert_eq!(
            inbox(&bob.with_token("test"))
                .send()
                .await
                .unwrap()
                .status(),
            403
        );
        assert_eq!(
            inbox(&alice)
                .header("sec-fetch-site", "cross-site")
                .send()
                .await
                .unwrap()
                .status(),
            403
        );
        alice
            .post(
                "/items",
                json!({"title":"公开记录","body":"读书时留下的问题。"}),
            )
            .await;
        bob.post(
            "/marks",
            json!({"kind":"creator","target":"alice","enabled":true}),
        )
        .await;
        let followers = private(people(&alice, "alice")).await;
        assert_eq!(followers["people"][0]["id"], "bob");
        assert_eq!(followers["people"][0]["follower"], true);
        assert_eq!(followers["people"][0]["following"], false);
        let following = private(people(&bob, "bob")).await;
        assert_eq!(following["people"][0]["id"], "alice");
        assert_eq!(following["people"][0]["canFollow"], true);
        assert_eq!(following["people"][0]["following"], true);
        for n in 1..=2 {
            alice
                .post(
                    "/items",
                    json!({"title":format!("观察记录 {n}"),"body":"第一次比较不同书里的回答。"}),
                )
                .await;
        }
        let state = bob.get("/state").await;
        let ids = state["notifications"].as_array().unwrap();
        let id = ids[0]["id"].as_str().unwrap();
        let badge = private(inbox(&bob)).await;
        assert_eq!(badge["unread"], 2);
        assert_eq!(badge["id"], "bob");
        assert_eq!(badge["drafts"], 0);
        assert!(badge.get("notifications").is_none());
        assert_eq!(mark(&alice, "bob", id).send().await.unwrap().status(), 409);
        private(mark(&alice, "alice", id)).await;
        assert_eq!(private(inbox(&bob)).await["unread"], 2);
        for _ in 0..2 {
            assert_eq!(private(mark(&bob, "bob", id)).await["unread"], 1);
        }
        bob.post("/notifications/read", json!({})).await;
        assert_eq!(private(inbox(&bob)).await["unread"], 0);
    })
    .await;
}
