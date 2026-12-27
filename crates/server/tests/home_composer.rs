//! Private working copies, including cross-tab changes and source revisions.
#[allow(dead_code)]
mod support;
use reqwest::{Method, RequestBuilder};
use serde_json::{Value, json};
use support::Api;

fn editor(api: &Api, owner: &str, slot: &str, change: Option<Value>) -> RequestBuilder {
    let request = api
        .site_request(
            if change.is_some() {
                Method::POST
            } else {
                Method::GET
            },
            &format!("/home/composer?slot={slot}"),
        )
        .header("X-Symbia-Account", owner);
    if let Some(body) = change {
        request.json(&body)
    } else {
        request
    }
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn an_autosave_blocks_approval_of_the_previous_version() {
    support::isolated(|server| async move {
        let bob = server.guest.login("bob").await;
        let token = bob
            .post(
                "/tokens",
                json!({"name":"Assistant","scopes":["draft:create"]}),
            )
            .await;
        let agent = server.guest.with_token(token["token"].as_str().unwrap());
        let payload = json!({"title":"First","body":"Review before sharing"});
        let result = agent
            .post(
                "/proposals",
                json!({"eventId":"test-proposal-autosave",
            "target":{"action":"article"},"publicPayload":payload}),
            )
            .await;
        let id = result["id"].as_str().unwrap();
        let path = format!("/proposals/{id}/review");
        let key = format!("pending:proposal/{id}/1");
        let change = json!({"snapshot":{"title":"Still editing","items":[],"doc":{"type":"doc"}}});
        call(editor(&bob, "bob", &key, Some(change)), 200).await;
        assert_eq!(bob.get("/proposals").await["proposals"][0]["editing"], true);
        for action in ["approve", "ignore"] {
            bob.submit(&path, &json!({"action":action,"revision":1}), None, 409)
                .await;
        }
        bob.post(
            &path,
            json!({"action":"edit","revision":1,"publicPayload":{"title":"Second","body":"Ready"}}),
        )
        .await;
        assert_eq!(
            bob.get("/proposals").await["proposals"][0]["editing"],
            false
        );
        assert!(call(editor(&bob, "bob", &key, None), 200).await.is_null());
        bob.post(&path, json!({"action":"approve","revision":2}))
            .await;
        assert_eq!(
            server.guest.get("/items").await["items"][0]["title"],
            "Second"
        );
    })
    .await
}
async fn call(request: RequestBuilder, status: u16) -> Value {
    let response = request.send().await.unwrap();
    assert_eq!(response.status(), status);
    if status != 200 {
        return Value::Null;
    }
    assert_eq!(response.headers()["cache-control"], "private, no-store");
    response.json().await.unwrap()
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn private_working_copy_with_images_and_versioned_collection() {
    support::isolated(|server|async move {
        let a=server.guest.login("alice").await;
        let b=server.guest.login("bob").await;
        let get=|| editor(&a,"alice","new",None);
        let write=|v|editor(&a,"alice","new",Some(v));
        let snapshot=json!({"title":"私密标题","items":["stored"],"cover":{"upload":0,"caption":"照片"},
          "doc":{"type":"doc","content":[{"type":"paragraph"}]}});
        let images=json!(["data:image/png;base64,aGVsbG8="]);
        let initial=json!({"snapshot":snapshot,"images":images});
        assert_eq!(call(get(),200).await,Value::Null);
        call(editor(&server.guest,"alice","new",None),401).await;
        call(editor(&b,"alice","new",Some(initial.clone())),409).await;
        call(get().header("sec-fetch-site","cross-site"),403).await;
        call(write(json!({"snapshot":snapshot,"images":["data:text/html;base64,YQ=="]})),422).await;
        call(write(json!({"snapshot":snapshot,"images":vec!["data:image/png;base64,YQ==";6]})),413).await;
        let first=call(write(initial.clone()),200).await;
        call(write(initial),409).await;
        assert!(call(editor(&b,"bob","new",None),200).await.is_null());
        sqlx::query("INSERT INTO items(id,author,title,body) VALUES ('stored','bob','Post','Text')").execute(&server.db).await.unwrap();
        let found=call(get(),200).await;
        assert_eq!(found["collected"][0]["id"],"stored");
        assert_eq!(found["collected"][0]["version"],1);
        assert_eq!(found["images"],images);
        assert_eq!(found["snapshot"],snapshot);
        sqlx::query("UPDATE items SET status='withdrawn' WHERE id='stored'").execute(&server.db).await.unwrap();
        let mut next=snapshot.clone();
        next["title"]=json!("编辑中");
        let update=json!({"revision":first["revision"],"snapshot":next});
        let second=call(write(update.clone()),200).await;
        assert_ne!(first,second);
        call(write(update),409).await;
        call(write(json!({"revision":first["revision"],"snapshot":null})),409).await;
        assert_eq!(call(get(),200).await,json!({"snapshot":next,"images":images,"revision":second["revision"],"collected":[]}));
        call(write(json!({"revision":second["revision"],"snapshot":null})),200).await;
        call(write(json!({"revision":second["revision"],"snapshot":snapshot})),409).await;
        assert!(call(get(),200).await.is_null());
    }).await
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn working_copy_follows_only_the_owners_current_post() {
    support::isolated(|server| async move {
        let a = server.guest.login("alice").await;
        let b = server.guest.login("bob").await;
        let post = a
            .post("/items", json!({"title":"Original","body":"Text"}))
            .await;
        let id = post["item"]["id"].as_str().unwrap();
        let target = format!("post:{id}/1");
        let change = || Some(json!({"snapshot":{"title":"New","items":[],"doc":{"type":"doc"}}}));
        call(editor(&b, "bob", &target, change()), 409).await;
        call(editor(&a, "alice", &format!("post:{id}/2"), change()), 409).await;
        call(
            editor(&a, "alice", "pending:draft/missing/1", change()),
            409,
        )
        .await;
        call(editor(&a, "alice", "post:unknown/0001", change()), 400).await;
        call(editor(&a, "alice", &target, change()), 200).await;
        assert!(call(editor(&a, "alice", "new", None), 200).await.is_null());
        assert_eq!(
            server.guest.get(&format!("/items/{id}")).await["item"]["title"],
            "Original"
        );
        a.post(
            &format!("/items/{id}/edit"),
            json!({"expectedVersion":1,"title":"Revised","body":"Text","images":[]}),
        )
        .await;
        assert!(
            call(editor(&a, "alice", &target, None), 200)
                .await
                .is_null()
        );
        call(editor(&a, "alice", &target, change()), 409).await;
    })
    .await
}
