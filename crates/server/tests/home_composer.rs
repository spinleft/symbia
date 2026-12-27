//! Private working copies, including cross-tab changes and source revisions.
#[allow(dead_code)]
mod support;
use reqwest::{Method, RequestBuilder};
use serde_json::{Value, json};
use support::Api;

fn drafts(api: &Api, owner: &str) -> RequestBuilder {
    api.site_request(Method::GET, "/home/composer-drafts")
        .header("X-Symbia-Account", owner)
}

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
        assert_eq!(
            call(drafts(&bob, "bob"), 200).await["drafts"][0]["slot"],
            key
        );
        call(drafts(&agent, "bob"), 403).await;
        // A pending proposal may expire before any cleanup job runs.
        sqlx::query("UPDATE agent_proposals SET expires_at=now()-interval '1 day' WHERE id=$1")
            .bind(id)
            .execute(&server.db)
            .await
            .unwrap();
        assert_eq!(call(drafts(&bob, "bob"), 200).await["drafts"], json!([]));
        assert!(call(editor(&bob, "bob", &key, None), 200).await.is_null());
        sqlx::query("UPDATE agent_proposals SET expires_at=now()+interval '1 day' WHERE id=$1")
            .bind(id)
            .execute(&server.db)
            .await
            .unwrap();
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
async fn draft_box_moves_the_current_copy_without_leaking_or_overwriting_another_revision() {
    support::isolated(exercise_draft_box).await
}

async fn exercise_draft_box(server: support::Server) {
    let a = server.guest.login("alice").await;
    let b = server.guest.login("bob").await;
    let first = "new:60bd96c8-a5d4-4e5f-bd08-19306df5ad0b";
    let second = "new:501cc46f-31e4-44a5-84d2-6ff8fd8e365c";
    let snapshot = json!({"title":"未发布","items":[],"cover":{"upload":0,"caption":"Private"},
          "doc":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Do not expose"}]},
            {"type":"photo","attrs":{"upload":1,"caption":"Private"}}]}});
    let images = json!([
        "data:image/png;base64,aGVsbG8=",
        "data:image/png;base64,YQ=="
    ]);
    let original = json!({"snapshot":snapshot,"images":images});
    let save = |slot, change| editor(&a, "alice", slot, Some(change));
    let read = |slot| editor(&a, "alice", slot, None);
    call(drafts(&server.guest, "alice"), 401).await;
    call(drafts(&b, "alice"), 409).await;
    call(
        drafts(&a, "alice").header("sec-fetch-site", "cross-site"),
        403,
    )
    .await;
    for bad in [
        "new:",
        "new:any",
        "new:60BD96C8-a5d4-4e5f-bd08-19306df5ad0b",
        "new:60bd96c8a5d44e5fbd0819306df5ad0b",
    ] {
        call(read(bad), 400).await;
    }
    let current = call(save("new", original.clone()), 200).await;
    let mut move_draft = json!({"snapshot":snapshot,"moveTo":first});
    call(save("new", move_draft.clone()), 409).await;
    move_draft["revision"] = current["revision"].clone();
    move_draft["snapshot"]["title"] = json!("新的标题");
    let moved = call(save("new", move_draft.clone()), 200).await;
    assert_ne!(current, moved);
    call(save("new", move_draft.clone()), 409).await;
    call(
        save(
            "new",
            json!({"revision":current["revision"],"snapshot":snapshot}),
        ),
        409,
    )
    .await;
    assert!(call(read("new"), 200).await.is_null());
    let actual = call(read(first), 200).await;
    assert_eq!(actual["snapshot"], move_draft["snapshot"]);
    assert_eq!(actual["images"], images);
    assert_eq!(actual["revision"], moved["revision"]);
    assert!(call(editor(&b, "bob", first, None), 200).await.is_null());
    assert_eq!(
        call(drafts(&b, "bob"), 200).await,
        json!({"owner":"bob","drafts":[],"maxStored":100})
    );
    let list = call(drafts(&a, "alice"), 200).await;
    let entry = &list["drafts"][0];
    assert!(entry["updatedAt"].is_string());
    assert_eq!(
        list,
        json!({"owner":"alice","maxStored":100,"drafts":[{"slot":first,"title":"新的标题",
            "imageCount":2,"revision":moved["revision"],"updatedAt":entry["updatedAt"]}]})
    );

    // Neither a name collision nor a malformed move may consume the source.
    let newer = call(save("new", original.clone()), 200).await;
    move_draft["revision"] = newer["revision"].clone();
    call(save("new", move_draft.clone()), 409).await;
    for bad in ["new", "new:invalid", "post:a/1", "pending:draft/a/1"] {
        move_draft["moveTo"] = json!(bad);
        call(save("new", move_draft.clone()), 400).await;
    }
    move_draft["moveTo"] = json!(second);
    call(save(first, move_draft.clone()), 400).await;
    assert_eq!(call(read("new"), 200).await["revision"], newer["revision"]);
    assert_eq!(call(read(first), 200).await, actual);
    assert_eq!(
        call(drafts(&a, "alice"), 200).await["drafts"][0]["slot"],
        "new"
    );
    let saved = call(save("new", move_draft.clone()), 200).await;
    assert_eq!(
        call(drafts(&a, "alice"), 200).await["drafts"][0]["slot"],
        second
    );

    // The same slot name is private to its owner. Delete is conditional
    // and no stale editor may recreate a discarded version.
    call(editor(&b, "bob", second, Some(original.clone())), 200).await;
    let stale = json!({"revision":saved["revision"],"snapshot":null});
    call(editor(&b, "bob", second, Some(stale.clone())), 409).await;
    let edited = call(
        save(
            second,
            json!({"revision":saved["revision"],"snapshot":snapshot}),
        ),
        200,
    )
    .await;
    call(save(second, stale), 409).await;
    call(
        save(
            second,
            json!({"revision":edited["revision"],"snapshot":null}),
        ),
        200,
    )
    .await;
    call(
        save(
            second,
            json!({"revision":edited["revision"],"snapshot":snapshot}),
        ),
        409,
    )
    .await;
    assert!(call(read(second), 200).await.is_null());
    assert_eq!(
        call(editor(&b, "bob", second, None), 200).await["snapshot"],
        snapshot
    );
    assert_eq!(call(read(first), 200).await, actual);
    // Saving explicitly before the first autosave is also atomic.
    let mut immediate = original;
    immediate["moveTo"] = json!(second);
    let (left, right) = tokio::join!(
        save("new", immediate.clone()).send(),
        save("new", immediate).send()
    );
    let mut codes = [
        left.unwrap().status().as_u16(),
        right.unwrap().status().as_u16(),
    ];
    codes.sort();
    assert_eq!(codes, [200, 409]);
    assert_eq!(call(read(second), 200).await["images"], images);
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn a_full_box_preserves_the_current_working_copy_and_allows_its_owner_to_keep_writing() {
    support::isolated(|server| async move {
        let api = server.guest.login("alice").await;
        let save = |slot: &str, change| editor(&api, "alice", slot, Some(change));
        let snapshot = json!({"title":"Private","items":[],"doc":{"type":"doc"}});
        sqlx::query(
            "INSERT INTO composer_drafts(owner,slot,snapshot)
             SELECT 'alice','new:'||gen_random_uuid(),$1 FROM generate_series(1,99)",
        )
        .bind(&snapshot)
        .execute(&server.db)
        .await
        .unwrap();
        let change = json!({"snapshot":snapshot});
        let target = || format!("new:{}", uuid::Uuid::new_v4());
        let (left, right) = tokio::join!(
            save(&target(), change.clone()).send(),
            save(&target(), change.clone()).send()
        );
        let mut codes = [
            left.unwrap().status().as_u16(),
            right.unwrap().status().as_u16(),
        ];
        codes.sort();
        assert_eq!(codes, [200, 409]);
        let list = call(drafts(&api, "alice"), 200).await;
        assert_eq!(list["drafts"].as_array().unwrap().len(), 100);
        let entry = &list["drafts"][0];
        let edit = json!({"snapshot":snapshot,"revision":entry["revision"]});
        call(save(entry["slot"].as_str().unwrap(), edit), 200).await;
        let current = call(save("new", change), 200).await;
        let mut promoted =
            json!({"snapshot":snapshot,"revision":current["revision"],"moveTo":target()});
        call(save("new", promoted.clone()), 409).await;
        promoted.as_object_mut().unwrap().remove("moveTo");
        call(save("new", promoted), 200).await;
    })
    .await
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
        assert_eq!(
            call(drafts(&a, "alice"), 200).await["drafts"][0]["slot"],
            target
        );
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
        assert_eq!(call(drafts(&a, "alice"), 200).await["drafts"], json!([]));
    })
    .await
}
