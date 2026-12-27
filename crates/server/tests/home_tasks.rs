//! Exercise the task board independently of the recent public API snapshot.
#[allow(dead_code)]
mod support;

use reqwest::{Method, RequestBuilder, header};
use serde_json::{Value, json};
use support::Api;

fn tasks(client: &Api, filter: &str, q: &str) -> RequestBuilder {
    client
        .site_request(Method::GET, "/home/tasks")
        .query(&[("filter", filter), ("q", q)])
}

async fn page(request: RequestBuilder) -> Value {
    let response = request.send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(
        response.headers()[header::CACHE_CONTROL],
        "private, no-store"
    );
    response.json().await.unwrap()
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn full_task_history_keeps_pending_results_private_and_cursors_stable() {
    support::isolated(check_history).await;
}

async fn check_history(server: support::Server) {
    let guest = &server.guest;
    let alice = guest.login("alice").await;
    let bob = guest.login("bob").await;
    let item = alice
        .post(
            "/items",
            json!({"title":"Paper Test 旧资料","body":"重新核对每一页的注释。"}),
        )
        .await;
    let id = item["item"]["id"].as_str().unwrap();
    sqlx::query(
            "INSERT INTO tasks(id,item,title,owner,status,result,source,challenge,created_at)
             VALUES ('private',$1,'核对准确率 100%','bob','submitted','未审核','原始记录',true,now()-interval '3 days'),
                    ('claimed',$1,'逐页核对','bob','claimed',NULL,NULL,false,now()-interval '2 days'),
                    ('accepted',$1,'核对准确率 1000','alice','accepted','已公开','手册',false,now()-interval '1 day')"
        ).bind(id).execute(&server.db).await.unwrap();
    sqlx::query(
        "INSERT INTO tasks(id,item,title,created_at)
             SELECT 'task-'||lpad(n::text,3,'0'),$1,'逐行核对 '||n,now()
             FROM generate_series(1,122) n",
    )
    .bind(id)
    .execute(&server.db)
    .await
    .unwrap();
    sqlx::query(
        "WITH hidden AS (
                 INSERT INTO items(id,title,body,author,status)
                 VALUES ('hidden','Paper Test 草稿','未公开','alice','draft')
                 RETURNING id
             )
             INSERT INTO tasks(id,item,title,owner,status)
             SELECT 'hidden',id,'逐行核对 草稿','bob','claimed' FROM hidden",
    )
    .execute(&server.db)
    .await
    .unwrap();

    let mine = page(tasks(&bob, "mine", "paper test").header("x-symbia-account", "bob")).await;
    assert_eq!(mine["tasks"].as_array().unwrap().len(), 2);
    assert_eq!(mine["tasks"][0]["id"], "claimed");
    assert_eq!(mine["tasks"][1]["result"], "未审核");
    assert_eq!(mine["tasks"][1]["source"], "原始记录");
    assert_eq!(mine["tasks"][1]["challenge"], true);
    let first = page(tasks(&bob, "all", "paper test").header("x-symbia-account", "bob")).await;
    assert_eq!(first["tasks"][0]["id"], "claimed");
    assert_eq!(first["tasks"][1]["id"], "task-122");
    assert_eq!(first["tasks"][1]["itemTitle"], "Paper Test 旧资料");
    for request in [
        tasks(guest, "all", "100%"),
        tasks(&bob, "all", "100%"),
        tasks(&alice, "all", "100%").header("x-symbia-account", "alice"),
    ] {
        let public = page(request).await;
        assert_eq!(public["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(public["tasks"][0]["id"], "private");
        for key in ["result", "source", "challenge"] {
            assert!(public["tasks"][0].get(key).is_none());
        }
    }
    let accepted = page(tasks(guest, "accepted", "paper test")).await;
    assert_eq!(accepted["tasks"][0]["result"], "已公开");
    assert!(accepted.get("pending").is_none());
    let review = |account: &Api, owner: &str| {
        tasks(account, "submitted", "bob")
            .query(&[("review", "true")])
            .header("x-symbia-account", owner)
    };
    assert_eq!(review(&bob, "bob").send().await.unwrap().status(), 403);
    assert_eq!(review(&bob, "alice").send().await.unwrap().status(), 409);
    let queue = page(review(&alice, "alice")).await;
    assert_eq!(queue["tasks"][0]["result"], "未审核");
    assert_eq!(queue["tasks"][0]["owner"], "bob");
    assert_eq!(queue["pending"], 1);
    assert_eq!(tasks(guest, "mine", "").send().await.unwrap().status(), 401);
    assert_eq!(
        tasks(&bob, "mine", "")
            .header("x-symbia-account", "alice")
            .send()
            .await
            .unwrap()
            .status(),
        409
    );
    assert_eq!(
        tasks(guest, "all", "")
            .query(&[("cursor", "bad")])
            .send()
            .await
            .unwrap()
            .status(),
        400
    );

    // The last row on the first page is no longer open after a claim.
    // Equal timestamps must still traverse the rest of the original order.
    let open = || tasks(guest, "open", "逐行核对");
    let mut result = page(open()).await;
    assert_eq!(result["tasks"][11]["id"], "task-111");
    bob.post("/tasks/task-111/claim", json!({})).await;
    let mut expected = 122;
    loop {
        let rows = result["tasks"].as_array().unwrap();
        assert!(!rows.is_empty() && rows.len() <= 12);
        for task in rows {
            assert_eq!(task["id"], format!("task-{expected:03}"));
            expected -= 1;
        }
        let Some(cursor) = result["nextCursor"].as_str() else {
            break;
        };
        result = page(open().query(&[("cursor", cursor)])).await;
    }
    assert_eq!(expected, 0);
}
