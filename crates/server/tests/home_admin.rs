//! Full moderator lists must never be available to visitors, ordinary members or tokens.
#[allow(dead_code)]
mod support;

use reqwest::{Method, RequestBuilder, header};
use serde_json::{Value, json};
use support::Api;

fn list(client: &Api, area: &str, filter: &str, q: &str) -> RequestBuilder {
    client
        .site_request(Method::GET, "/home/admin")
        .header("x-symbia-account", "alice")
        .query(&[("area", area), ("filter", filter), ("q", q)])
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
async fn moderator_cursors_search_old_rows_without_leaking_private_data() {
    support::isolated(check_history).await;
}

async fn check_history(server: support::Server) {
    let guest = &server.guest;
    let alice = guest.login("alice").await;
    let bob = guest.login("bob").await;
    for area in ["reports", "members", "history"] {
        let path = format!("/home/admin?area={area}");
        assert_eq!(
            list(guest, area, "all", "").send().await.unwrap().status(),
            401
        );
        assert_eq!(
            list(&bob, area, "all", "").send().await.unwrap().status(),
            409
        );
        assert_eq!(
            bob.site_request(Method::GET, &path)
                .header("x-symbia-account", "bob")
                .send()
                .await
                .unwrap()
                .status(),
            403
        );
        assert_eq!(
            alice
                .site_request(Method::GET, &path)
                .send()
                .await
                .unwrap()
                .status(),
            409
        );
        assert_eq!(
            list(&alice, area, "all", "")
                .header("sec-fetch-site", "cross-site")
                .send()
                .await
                .unwrap()
                .status(),
            403
        );
        assert_eq!(
            list(&alice.with_token("not-a-session"), area, "all", "")
                .send()
                .await
                .unwrap()
                .status(),
            403
        );
        assert_eq!(
            list(&alice, area, "unknown", "")
                .send()
                .await
                .unwrap()
                .status(),
            400
        );
    }

    sqlx::query(
        "INSERT INTO users(id,name,banned)
         SELECT 'tester-'||lpad(n::text,4,'0'),'读者_'||n,n=1017 FROM generate_series(1,1017) n",
    )
    .execute(&server.db)
    .await
    .unwrap();
    let members = page(list(&alice, "members", "all", "@TESTER-")).await;
    assert_eq!(members["rows"].as_array().unwrap().len(), 15);
    assert_eq!(members["nextCursor"], "tester-0015");
    let another =
        page(list(&alice, "members", "all", "@TESTER-").query(&[("cursor", "tester-0015")])).await;
    assert_eq!(another["rows"][0]["id"], "tester-0016");
    let banned = page(list(&alice, "members", "banned", "读者_1017")).await;
    assert_eq!(
        banned["rows"],
        json!([{"id":"tester-1017","name":"读者_1017","role":"member","banned":true}])
    );
    assert!(banned["nextCursor"].is_null());
    assert_eq!(
        page(list(&alice, "members", "member", "1017")).await["rows"],
        json!([])
    );
    assert_eq!(
        page(list(&alice, "members", "all", "@symbia")).await["rows"],
        json!([])
    );

    sqlx::query(
        "INSERT INTO items(id,title,body,author,status) VALUES
         ('older','旧帖标题','原始正文','bob','published'),
         ('hidden','不公开的标题','隐藏正文','bob','withdrawn')",
    )
    .execute(&server.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO reports(id,item,actor,reason,status)
         SELECT 'report-'||lpad(n::text,3,'0'),'older','tester-1017','复查 '||n,
                CASE WHEN n<=201 THEN 'open' ELSE 'resolved' END FROM generate_series(1,233) n",
    )
    .execute(&server.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO reports(id,item,actor,reason,status)
         VALUES ('hidden-report','hidden','tester-1017','举报 100%','resolved')",
    )
    .execute(&server.db)
    .await
    .unwrap();
    let queue = page(list(&alice, "reports", "open", "")).await;
    assert_eq!(queue["pending"], 201);
    assert_eq!(queue["nextCursor"], "open:report-015");
    assert_eq!(queue["rows"][0]["title"], "旧帖标题");
    assert!(!queue.to_string().contains("tester-1017"));
    alice
        .post("/admin", json!({"action":"resolve","target":"report-015"}))
        .await;
    let more =
        page(list(&alice, "reports", "all", "").query(&[("cursor", "open:report-015")])).await;
    assert_eq!(more["rows"][0]["id"], "report-016");
    let old = page(list(&alice, "reports", "resolved", "复查 233")).await;
    assert_eq!(old["rows"][0]["id"], "report-233");
    let hidden = page(list(&alice, "reports", "all", "100%")).await;
    assert_eq!(
        hidden["rows"],
        json!([{"id":"hidden-report","reason":"举报 100%","status":"resolved","available":false}])
    );
    for q in ["不公开的标题", "tester-1017"] {
        assert_eq!(
            page(list(&alice, "reports", "all", q)).await["rows"],
            json!([])
        );
    }

    sqlx::query(
        "INSERT INTO audit(id,actor,action,target) SELECT 9007199254740992::bigint+n,'bob',
            CASE WHEN n=1 THEN 'ban' ELSE 'create' END,
            CASE WHEN n=1 THEN 'tester-1017' WHEN n=2 THEN 'hidden' ELSE 'older' END
         FROM generate_series(1,144) n",
    )
    .execute(&server.db)
    .await
    .unwrap();
    let log = page(list(&alice, "history", "content", "旧帖标题")).await;
    assert_eq!(log["nextCursor"], "9007199254741122");
    let older = page(
        list(&alice, "history", "content", "旧帖标题").query(&[("cursor", "9007199254741122")]),
    )
    .await;
    assert_eq!(older["rows"][0]["id"], "9007199254741121");
    let action =
        page(list(&alice, "history", "members", "停用账号").query(&[("actions", "ban")])).await;
    assert_eq!(action["rows"][0]["targetName"], "读者_1017");
    assert_eq!(action["rows"][0]["id"], "9007199254740993");
    assert_eq!(
        page(list(&alice, "history", "members", "读者_1017")).await["rows"],
        action["rows"]
    );
    assert_eq!(
        page(list(&alice, "history", "all", "不公开的标题")).await["rows"],
        json!([])
    );
    for area in ["history", "reports"] {
        assert_eq!(
            list(&alice, area, "all", "")
                .query(&[("cursor", "bad")])
                .send()
                .await
                .unwrap()
                .status(),
            400
        );
    }
}
