use serde_json::json;
use sqlx::PgPool;
use std::collections::{HashMap, HashSet};
use symbia_postgres::{image, migrate, query, search_practices, seed, verify};
mod support;

type Result = std::result::Result<(), Box<dyn std::error::Error>>;

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL *_test database (TEST_DATABASE_URL)"]
async fn postgres17() {
    support::isolated(|pool| async move { exercise(&pool).await.unwrap() }).await;
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL *_test database (TEST_DATABASE_URL)"]
async fn rollback_and_retry() {
    support::isolated(|pool| async move { interrupted(&pool).await.unwrap() }).await;
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL *_test database (TEST_DATABASE_URL)"]
async fn public_evidence_projection() {
    support::isolated(|pool| async move { evidence(&pool).await.unwrap() }).await;
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL *_test database (TEST_DATABASE_URL)"]
async fn new_failures_require_an_updated_answer() {
    support::isolated(|pool| async move { failures(&pool).await.unwrap() }).await;
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL *_test database (TEST_DATABASE_URL)"]
async fn claim_failure_only_removes_dependent_answer_blocks() {
    support::isolated(|pool| async move { claim_failure(&pool).await.unwrap() }).await;
}

async fn answered_question(pool: &PgPool) -> Result {
    migrate(pool).await?;
    seed(pool, true).await?;
    sqlx::raw_sql(r#"
        INSERT INTO items(id,title,body,author)
        VALUES ('q','Trial','Repeat measurements','alice'),
               ('x','Observation A','Alpha','bob'),
               ('y','Observation B','Beta','carol');
        INSERT INTO revisions(item,version,title,body,conditions,status,actor)
        SELECT id,version,title,body,conditions,status,author FROM items;
        INSERT INTO questions(id,item,author,body) VALUES ('prompt','q','alice','How to reproduce?');
        INSERT INTO claims(id,source_ref,generation,body,excerpt,kind)
        SELECT source_id,id,generation,body,body,'conclusion' FROM source_refs WHERE source_id IN ('x','y');
        INSERT INTO concepts(id,name) VALUES('k','一阶导数');
        INSERT INTO mentions(claim,concept,label) VALUES ('x','k','变化率'),('y','k','导函数');
        INSERT INTO public_answers(id,question,version,requester,fingerprint,sources,status)
        VALUES('a','prompt',1,'alice','f','[]','published');
        INSERT INTO answer_blocks(id,answer,position,body)
        VALUES('joint','a',1,'combined result'),('either','a',2,'independent result');
        INSERT INTO block_inputs(block,source_ref,generation,group_no)
        SELECT 'joint',id,generation,1 FROM source_refs WHERE source_id IN ('x','y')
        UNION ALL SELECT 'either',id,generation,CASE source_id WHEN 'x' THEN 1 ELSE 2 END
        FROM source_refs WHERE source_id IN ('x','y');
    "#).execute(pool).await?;
    Ok(())
}

async fn failures(pool: &PgPool) -> Result {
    answered_question(pool).await?;
    let p = HashMap::new();
    let combined = HashMap::from([("q".into(), "combined".into())]);
    let initial = query(pool, "/public-answers/a", &p).await?;
    let changes = query(pool, "/changes", &p).await?;
    assert!(changes["changes"].as_array().unwrap().iter().any(|c| {
        c["kind"] == "answer"
            && c["id"] == "a"
            && c["itemId"] == "q"
            && c["status"] == "published"
            && c["version"] == initial["answer"]["version"]
            && c["usedVersion"] == initial["answer"]["revision"]
    }));
    let mut cursor = HashMap::from([
        ("cursor".into(), changes["cursor"].as_str().unwrap().into()),
        (
            "instanceId".into(),
            changes["instanceId"].as_str().unwrap().into(),
        ),
    ]);

    // Both sources are ordinary posts. No status or version transition on
    // either post can serve as a substitute for checking the new objection.
    sqlx::query(
        "INSERT INTO evidence(id,item,author,source,outcome,body,used_version,linked_version)
         VALUES('f','x','alice','independent','failure','failed under the stated conditions',1,1)",
    )
    .execute(pool)
    .await?;
    let updated = query(pool, "/public-answers/a", &p).await?;
    let answer = &updated["answer"];
    assert!(answer["revision"].as_i64().unwrap() > initial["answer"]["revision"].as_i64().unwrap());
    assert_eq!(answer["answer"], "independent result");
    assert_eq!(answer["sources"].as_array().unwrap().len(), 1);
    assert_eq!(answer["sources"][0]["id"], "y");
    assert_eq!(query(pool, "/search", &combined).await?["items"], json!([]));
    let changes = query(pool, "/changes", &cursor).await?;
    assert!(changes["changes"].as_array().unwrap().iter().any(|c| {
        c["kind"] == "answer"
            && c["id"] == "a"
            && c["status"] == "published"
            && c["version"] == answer["version"]
            && c["usedVersion"] == answer["revision"]
    }));
    cursor.insert("cursor".into(), changes["cursor"].as_str().unwrap().into());

    // A failed public practice with no mirrored evidence row must also count.
    sqlx::raw_sql(
        r#"
        INSERT INTO practices(id,author,entry,source)
        VALUES ('p','bob','{"outcome":"failure"}','independent');
        INSERT INTO practice_links(practice,item,version,used_version) VALUES ('p','y',1,1);
    "#,
    )
    .execute(pool)
    .await?;
    assert_eq!(
        query(pool, "/public-answers/a", &p)
            .await
            .unwrap_err()
            .status,
        404
    );
    assert_eq!(query(pool, "/items/q", &p).await?["answers"], json!([]));
    let changes = query(pool, "/changes", &cursor).await?;
    assert!(
        changes["changes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| { c["kind"] == "answer" && c["id"] == "a" && c["status"] == "invalidated" })
    );

    // A replacement statement may cite both the original observation and
    // the failure in the same group. It must not inherit the other group.
    sqlx::raw_sql(
        "INSERT INTO public_answers(id,question,version,requester,fingerprint,sources,status)
         VALUES('replacement','prompt',1,'alice','new-fingerprint','[]','published');
         INSERT INTO answer_blocks(id,answer,position,body)
         VALUES('revised','replacement',1,'Alpha failed in the repeat trial');
         INSERT INTO block_inputs(block,source_ref,generation)
         SELECT 'revised',id,generation FROM source_refs WHERE source_id IN ('x','f');",
    )
    .execute(pool)
    .await?;
    let revised = query(pool, "/public-answers/replacement", &p).await?;
    assert_eq!(
        revised["answer"]["answer"],
        "Alpha failed in the repeat trial"
    );
    assert_eq!(revised["answer"]["sources"].as_array().unwrap().len(), 2);
    Ok(())
}

async fn claim_failure(pool: &PgPool) -> Result {
    migrate(pool).await?;
    seed(pool, true).await?;
    sqlx::raw_sql(
        "INSERT INTO items(id,title,body,author)
         VALUES('trial','Trial','Heat increased. Pressure dropped.','alice');
         INSERT INTO revisions(item,version,title,body,status,actor)
         SELECT id,version,title,body,status,author FROM items WHERE id='trial';
         INSERT INTO questions(id,item,author,body)
         VALUES('results','trial','alice','What changed?'),
               ('pressure-only','trial','alice','What happened to pressure?');
         INSERT INTO claims(id,source_ref,generation,body,excerpt,kind)
         SELECT v.claim,s.id,s.generation,v.quote,v.quote,'observation'
         FROM source_refs s CROSS JOIN (VALUES ('heat','Heat increased.'),('pressure','Pressure dropped.')) v(claim,quote)
         WHERE s.kind='item' AND s.item='trial';
         INSERT INTO public_answers(id,question,version,requester,fingerprint,sources,status)
         VALUES('both','results',1,'alice','both','[]','published'),
               ('single','pressure-only',1,'alice','single','[]','published');
         INSERT INTO answer_blocks(id,answer,position,body)
         VALUES('hot','both',1,'Heat increased.'),('low','both',2,'Pressure dropped.'),
               ('repeat','single',1,'Pressure dropped.');
         INSERT INTO block_inputs(block,source_ref,generation,claim,claim_version)
         SELECT v.block,c.source_ref,c.generation,c.id,c.version
         FROM claims c JOIN (VALUES ('hot','heat'),('low','pressure'),('repeat','pressure')) v(block,claim)
         ON v.claim=c.id;",
    )
    .execute(pool)
    .await?;
    let p = HashMap::new();
    let before = query(pool, "/public-answers/both", &p).await?;
    let unaffected = query(pool, "/public-answers/single", &p).await?;
    assert_eq!(before["answer"]["blocks"].as_array().unwrap().len(), 2);
    assert_eq!(before["answer"]["sources"].as_array().unwrap().len(), 2);
    assert_eq!(unaffected["answer"]["questionId"], "pressure-only");
    assert_eq!(unaffected["answer"]["itemId"], "trial");

    sqlx::query(
        "INSERT INTO evidence(id,item,author,source,outcome,body,used_version,linked_version,claim_id)
         VALUES('negative','trial','bob','independent','failure','Heat stayed constant.',1,1,'heat')",
    )
    .execute(pool)
    .await?;
    let updated = query(pool, "/public-answers/both", &p).await?;
    let answer = &updated["answer"];
    assert!(answer["revision"].as_i64().unwrap() > before["answer"]["revision"].as_i64().unwrap());
    assert_eq!(answer["answer"], "Pressure dropped.");
    assert_eq!(answer["blocks"].as_array().unwrap().len(), 1);
    assert_eq!(answer["blocks"][0]["id"], "low");
    assert_eq!(answer["sources"].as_array().unwrap().len(), 1);
    assert_eq!(answer["sources"][0]["claim"], "pressure");
    assert_eq!(query(pool, "/public-answers/single", &p).await?, unaffected);
    let detail = query(pool, "/items/trial", &p).await?;
    assert_eq!(detail["evidence"][0]["claimId"], "heat");
    assert_eq!(detail["item"]["body"], "Heat increased. Pressure dropped.");
    assert_eq!(detail["item"]["questions"].as_array().unwrap().len(), 2);
    assert_eq!(detail["answers"].as_array().unwrap().len(), 2);
    sqlx::query("UPDATE items SET status='withdrawn' WHERE id='trial'")
        .execute(pool)
        .await?;
    assert_eq!(query(pool, "/questions", &p).await?["questions"], json!([]));
    for route in ["/public-answers/both", "/public-answers/single"] {
        assert_eq!(query(pool, route, &p).await.unwrap_err().status, 404);
    }
    Ok(())
}

async fn evidence(pool: &PgPool) -> Result {
    answered_question(pool).await?;
    let p = HashMap::new();
    let synonym = HashMap::from([("q".into(), "变化率".into())]);
    let combined = HashMap::from([("q".into(), "combined".into())]);
    assert_eq!(
        query(pool, "/search", &synonym).await?["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        query(pool, "/search", &combined).await?["items"][0]["id"],
        "q"
    );
    let answer = query(pool, "/public-answers/a", &p).await?;
    assert_eq!(answer["answer"]["questionId"], "prompt");
    assert_eq!(answer["answer"]["itemId"], "q");
    assert_eq!(answer["answer"]["question"], "How to reproduce?");
    assert_eq!(answer["answer"]["blocks"].as_array().unwrap().len(), 2);
    let first_revision = answer["answer"]["revision"].as_i64().unwrap();

    // The same spelling on a different concept no longer gives an unambiguous match.
    sqlx::raw_sql(
        "INSERT INTO concepts(id,name) VALUES ('other','比例');
        INSERT INTO mentions(claim,concept,label) VALUES ('y','other','变化率');",
    )
    .execute(pool)
    .await?;
    assert_eq!(query(pool, "/search", &synonym).await?["items"], json!([]));
    sqlx::query("DELETE FROM mentions WHERE concept='other'")
        .execute(pool)
        .await?;

    sqlx::query("UPDATE source_refs SET generation=generation+1 WHERE source_id='x'")
        .execute(pool)
        .await?;
    let updated = query(pool, "/public-answers/a", &p).await?;
    assert!(updated["answer"]["revision"].as_i64().unwrap() > first_revision);
    assert_eq!(updated["answer"]["answer"], "independent result");
    assert_eq!(updated["answer"]["sources"][0]["id"], "y");
    assert_eq!(query(pool, "/search", &combined).await?["items"], json!([]));
    assert_eq!(query(pool, "/search", &synonym).await?["items"], json!([]));
    let detail = query(pool, "/items/q", &p).await?;
    assert_eq!(detail["answers"][0], updated["answer"]);

    sqlx::query("UPDATE source_refs SET active=false WHERE source_id='y'")
        .execute(pool)
        .await?;
    assert_eq!(
        query(pool, "/public-answers/a", &p)
            .await
            .unwrap_err()
            .status,
        404
    );
    assert_eq!(query(pool, "/items/q", &p).await?["answers"], json!([]));
    Ok(())
}

async fn interrupted(pool: &PgPool) -> Result {
    // A conflicting object must survive untouched, with no half-installed schema.
    sqlx::query("CREATE TABLE public_changes(external_id int)")
        .execute(pool)
        .await?;
    assert!(
        migrate(pool)
            .await
            .unwrap_err()
            .message
            .contains("migration 1 ")
    );
    let rolled_back: bool = sqlx::query_scalar(
        "SELECT to_regclass('schema_migrations') IS NULL
            AND to_regclass('items') IS NULL AND to_regclass('public_changes') IS NOT NULL",
    )
    .fetch_one(pool)
    .await?;
    assert!(rolled_back);
    sqlx::query("DROP TABLE public_changes")
        .execute(pool)
        .await?;
    migrate(pool).await?;
    verify(pool).await?;
    seed(pool, false).await?;
    seed(pool, false).await?;
    let initialized: bool = sqlx::query_scalar(
        "SELECT (SELECT array_agg(id ORDER BY id) FROM users) = ARRAY['symbia']
            AND (SELECT array_agg(id ORDER BY id) FROM agents)
                = ARRAY['connector','curator','moderator','reviewer']
            AND NOT EXISTS(SELECT FROM items)
            AND NOT EXISTS(SELECT FROM questions)
            AND NOT EXISTS(SELECT FROM graph_jobs)
            AND NOT EXISTS(SELECT FROM source_refs)
            AND NOT EXISTS(SELECT FROM public_changes)",
    )
    .fetch_one(pool)
    .await?;
    assert!(initialized);
    sqlx::query(
        "INSERT INTO schema_migrations(version,name,checksum)
         SELECT max(version)+1,'future','future' FROM schema_migrations",
    )
    .execute(pool)
    .await?;
    assert!(verify(pool).await.unwrap_err().message.contains("Unknown"));
    assert!(migrate(pool).await.unwrap_err().message.contains("Unknown"));
    Ok(())
}

async fn exercise(pool: &PgPool) -> Result {
    // A read-only launch must never initialize the database.
    assert!(verify(pool).await.is_err());
    let table: Option<String> = sqlx::query_scalar("SELECT to_regclass('schema_migrations')::text")
        .fetch_one(pool)
        .await?;
    assert_eq!(table, None);
    let (first, second) = tokio::join!(migrate(pool), migrate(pool));
    first?;
    second?;
    verify(pool).await?;
    let (first, second) = tokio::join!(seed(pool, true), seed(pool, true));
    first?;
    second?;
    let p = HashMap::new();
    let state = query(pool, "/state", &p).await?;
    assert!(state["user"].is_null());
    assert_eq!(state["items"], json!([]));
    assert_eq!(state["tasks"], json!([]));
    let instance = state["instanceId"].as_str().unwrap();
    assert!(!instance.is_empty());
    assert_eq!(
        query(pool, "/changes", &p).await?,
        json!({
            "instanceId":instance, "changes":[], "cursor":"0", "hasMore":false, "reset":false
        })
    );
    assert_eq!(
        query(pool, "/feed", &p).await?,
        json!({"items":[],"nextCursor":null})
    );

    // Fixtures only exist inside this test. Tied timestamps exercise keyset pagination.
    sqlx::raw_sql(r#"
        INSERT INTO items(id,title,body,author,status)
        VALUES('origin','水温记录','记录方法','alice','published'),
              ('note','Delta','水温实验','carol','published'),
              ('guide','热传递','操作方法','bob','published'),
              ('hidden','Delta','水温实验','alice','draft'),
              ('discussion','复测记录','保留作者原文','bob','published');
        INSERT INTO revisions(item,version,title,body,conditions,status,actor)
        SELECT id,version,title,body,conditions,status,author FROM items;
        INSERT INTO questions(id,item,body,author) VALUES('prompt','discussion','需要重复几次？','bob');
        INSERT INTO item_links(item,version,target,target_version,purpose)
        VALUES('discussion',1,'origin',1,'evidence');
        INSERT INTO practices(id,author,entry,source)
        VALUES('trial','carol','{"title":"水温实验","conditions":"低压"}','test-run');
        INSERT INTO practice_links(practice,item,version) VALUES('trial','note',1);
        INSERT INTO comments(id,item,author,body) VALUES('reply','discussion','carol','重复三次');
        INSERT INTO item_images(id,item,position,caption,data) VALUES('image','origin',0,'sample','sample');
    "#).execute(pool).await?;
    migrate(pool).await?;
    seed(pool, true).await?;
    assert_eq!(query(pool, "/state", &p).await?["instanceId"], instance);
    let detail = query(pool, "/items/discussion", &p).await?;
    assert_eq!(detail["item"]["status"], "published");
    let prompt = &detail["item"]["questions"][0];
    assert_eq!(prompt["id"], "prompt");
    assert_eq!(prompt["itemId"], "discussion");
    assert_eq!(prompt["status"], "open");
    let search = HashMap::from([("q".into(), "几次".into())]);
    assert_eq!(
        query(pool, "/search", &search).await?["items"][0]["id"],
        "discussion"
    );
    assert_eq!(
        query(pool, "/questions", &search).await?["questions"][0]["id"],
        "prompt"
    );
    assert_eq!(detail["comments"][0]["body"], "重复三次");
    assert_eq!(detail["links"][0]["status"], "current");
    assert_eq!(detail["links"][0]["title"], "水温记录");
    assert_eq!(image(pool, "image").await?, b"sample");

    for (text, expected) in [("水温", 2), ("温", 2), ("deLTa", 1), ("deltaXYZ", 0)] {
        let found = query(pool, "/search", &HashMap::from([("q".into(), text.into())])).await?;
        assert_eq!(found["items"].as_array().unwrap().len(), expected, "{text}");
    }
    for q in [
        json!({"query":"水温"}),
        json!({"conditions":"低压"}),
        json!({"author":"carol"}),
    ] {
        let found = search_practices(pool, &q).await?;
        assert_eq!(found["practices"][0]["links"][0]["id"], "note");
    }
    let mut page = HashMap::from([("limit".into(), "2".into())]);
    let mut ids = HashSet::new();
    loop {
        let data = query(pool, "/feed", &page).await?;
        for item in data["items"].as_array().unwrap() {
            assert!(ids.insert(item["id"].clone()));
        }
        if let Some(next) = data["nextCursor"].as_str() {
            page.insert("cursor".into(), next.to_owned());
        } else {
            break;
        }
    }
    assert_eq!(ids.len(), 4);
    let changes = query(
        pool,
        "/changes",
        &HashMap::from([
            ("limit".into(), "2".into()),
            ("instanceId".into(), instance.into()),
        ]),
    )
    .await?;
    assert_eq!(changes["cursor"], "2");
    assert_eq!(changes["hasMore"], true);
    for params in [
        HashMap::from([("cursor".into(), "1".to_owned())]),
        HashMap::from([("cursor".into(), i64::MAX.to_string())]),
        HashMap::from([
            ("cursor".into(), "1".into()),
            ("instanceId".into(), "other".into()),
        ]),
    ] {
        assert_eq!(
            query(pool, "/changes", &params).await?,
            json!({"instanceId":instance,"changes":[],"cursor":"0","reset":true,"hasMore":false})
        );
    }

    sqlx::raw_sql(r#"
        INSERT INTO progress_revisions(item,version,item_version,event,summary,conditions,question,sources)
        SELECT 'origin',1,1,j.id,'Prior','','',
            jsonb_build_array(jsonb_build_object('kind',s.kind,'id',s.source_id,
                'sourceRef',s.id,'generation',s.generation,'version',s.version))
        FROM source_refs s JOIN graph_jobs j ON j.source_ref=s.id
        WHERE s.kind='item' AND s.source_id='origin';
    "#).execute(pool).await?;
    let progress = query(pool, "/items/origin/progress", &p).await?;
    assert_eq!(progress["current"]["summary"], "Prior");
    let detail = query(pool, "/items/origin", &p).await?;
    assert!(detail.get("reading").is_none());
    assert_eq!(
        detail["discussionProgress"],
        json!({"current":progress["current"],"pending":progress["pending"]})
    );
    sqlx::raw_sql(r#"
        INSERT INTO progress_revisions(item,version,item_version,event,summary,conditions,question,sources)
        VALUES ('origin',2,1,'e2','Invalid','','','[{"kind":"comment","id":"missing"}]');
    "#).execute(pool).await?;
    let progress = query(pool, "/items/origin/progress", &p).await?;
    assert!(progress["current"].is_null());
    assert_eq!(progress["history"][0]["summary"], "Prior");
    assert_eq!(
        query(pool, "/items/origin", &p).await?["discussionProgress"],
        json!({"current":null,"pending":progress["pending"]})
    );
    sqlx::raw_sql(
        "UPDATE items SET version=2,title='新版' WHERE id='origin';
        INSERT INTO revisions(item,version,title,body,conditions,status,actor)
        SELECT id,version,title,body,conditions,status,author FROM items WHERE id='origin';",
    )
    .execute(pool)
    .await?;
    let progress = query(pool, "/items/origin/progress", &p).await?;
    assert!(progress["current"].is_null());
    assert_eq!(progress["history"], json!([]));
    let detail = query(pool, "/items/discussion", &p).await?;
    assert_eq!(detail["links"][0]["status"], "changed");
    assert_eq!(detail["links"][0]["title"], "新版");
    assert_eq!(detail["links"][0]["version"], 1);
    assert_eq!(detail["links"][0]["currentVersion"], 2);
    sqlx::query("UPDATE items SET status='withdrawn' WHERE id='origin'")
        .execute(pool)
        .await?;
    for route in ["/items/origin", "/items/origin/progress"] {
        assert_eq!(query(pool, route, &p).await.unwrap_err().status, 404);
    }
    assert_eq!(image(pool, "image").await.unwrap_err().status, 404);
    let changes = query(pool, "/changes", &p).await?;
    for event in changes["changes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["id"] == "origin")
    {
        assert_eq!(event["status"], "withdrawn");
        assert!(event.get("itemId").is_none());
    }
    let detail = query(pool, "/items/discussion", &p).await?;
    assert_eq!(detail["links"][0]["status"], "withdrawn");
    assert_eq!(detail["links"][0]["title"], "");
    assert_eq!(detail["item"]["body"], "保留作者原文");
    assert_eq!(detail["comments"][0]["body"], "重复三次");
    assert!(!detail.to_string().contains("新版"));
    sqlx::query("UPDATE practices SET withdrawn=true WHERE id='trial'")
        .execute(pool)
        .await?;
    assert_eq!(
        search_practices(pool, &json!({"query":"水温"})).await?["practices"],
        json!([])
    );

    sqlx::query("UPDATE schema_migrations SET checksum='drift' WHERE version=1")
        .execute(pool)
        .await?;
    assert!(migrate(pool).await.unwrap_err().message.contains("drift"));
    sqlx::query("DELETE FROM schema_migrations WHERE version=1")
        .execute(pool)
        .await?;
    assert!(
        verify(pool)
            .await
            .unwrap_err()
            .message
            .contains("out-of-order")
    );
    Ok(())
}
