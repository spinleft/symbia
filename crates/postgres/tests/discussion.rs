use serde_json::{Value, json};
use sqlx::PgPool;
use symbia_postgres::{migrate, query, query_with_discussion, seed};
mod support;

async fn fixture(pool: &PgPool) {
    migrate(pool).await.unwrap();
    seed(pool, true).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO items(id,title,body,author) VALUES
            ('post','Topic','Body','alice'),('other','Elsewhere','Body','carol');
         INSERT INTO revisions(item,version,title,body,status,actor)
            SELECT id,version,title,body,status,author FROM items;
         INSERT INTO questions(id,item,body,author) VALUES ('topic','post','How?','alice');
         INSERT INTO comments(id,item,question_id,author,body) VALUES
            ('one','post','topic','bob','First measurement'),
            ('two','post',NULL,'carol','Second measurement'),
            ('bot','post',NULL,'symbia','Official response'),
            ('alien','other',NULL,'bob','First measurement');",
    )
    .execute(pool)
    .await
    .unwrap();
}

async fn read(pool: &PgPool) -> Value {
    let detail = query_with_discussion(pool, "/items/post", &Default::default(), false, true)
        .await
        .unwrap();
    assert!(detail["reading"].get("status").is_none());
    detail["reading"]["discussion"].clone()
}

async fn event(pool: &PgPool) -> String {
    sqlx::query_scalar("SELECT id FROM discussion_jobs WHERE item='post'")
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn complete(pool: &PgPool, blocks: &Value) {
    sqlx::query(
        "WITH receipt AS (
            INSERT INTO usage_ledger(id,event,actor,workload,provider,model,run_status,status)
            SELECT 'receipt',id,'alice','discussion','gateway','discussion-model','succeeded','charged'
            FROM discussion_jobs WHERE item='post' RETURNING id
         )
         UPDATE discussion_jobs SET status='done',debit=receipt.id,blocks=$1,total=2,included=2
         FROM receipt WHERE item='post'",
    )
    .bind(blocks)
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL *_test database (TEST_DATABASE_URL)"]
async fn validate_entire_summary_against_the_current_comments_and_run() {
    support::isolated(|pool| async move {
        fixture(&pool).await;
        let blocks = json!([
            {"body":"First","sources":[{"id":"one","excerpt":"First measurement"}]},
            {"body":"Second","sources":[{"id":"two","excerpt":"Second"}]}
        ]);
        complete(&pool, &blocks).await;
        let plain = query(&pool, "/items/post", &Default::default())
            .await
            .unwrap();
        assert!(plain.get("reading").is_none());
        let expected = json!({"status":"done","model":"discussion-model","blocks":blocks,
                              "included":2,"total":2,"partial":false});
        assert_eq!(read(&pool).await, expected);
        let both = query_with_discussion(&pool, "/items/post", &Default::default(), true, true)
            .await
            .unwrap();
        assert_eq!(both["reading"]["discussion"], expected);
        assert_eq!(both["reading"]["status"], "pending");
        assert_eq!(both["reading"]["summary"], "");

        for invalid in [
            json!([{"id":"alien","excerpt":"First"}]),
            json!([{"id":"bot","excerpt":"Official"}]),
            json!([{"id":"two","excerpt":"First measurement"}]),
            json!([{"id":"one","excerpt":"Firstmeasurement"}]),
            json!([{"id":"one","excerpt":"First"},{"id":"one","excerpt":"measurement"}]),
            json!([{"id":"two","excerpt":"Second","extra":"internal"}]),
            json!([]),
            json!(null),
        ] {
            let mut bad = blocks.clone();
            bad[1]["sources"] = invalid;
            sqlx::query("UPDATE discussion_jobs SET blocks=$1 WHERE item='post'")
                .bind(bad)
                .execute(&pool)
                .await
                .unwrap();
            let failed = read(&pool).await;
            assert_eq!(failed["status"], "failed");
            assert_eq!(failed["blocks"], json!([]));
        }
        sqlx::query("UPDATE discussion_jobs SET blocks='[]' WHERE item='post'")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(read(&pool).await["status"], "empty");
        sqlx::query(
            "UPDATE discussion_jobs SET blocks=$1,included=1,partial=true WHERE item='post'",
        )
        .bind(&blocks)
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(read(&pool).await["status"], "failed");
        sqlx::query("UPDATE discussion_jobs SET blocks=$1 WHERE item='post'")
            .bind(json!([blocks[0]]))
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(read(&pool).await["partial"], true);
        for field in [
            "workload",
            "event",
            "provider",
            "model",
            "status",
            "run_status",
            "purpose",
            "payer",
        ] {
            let value = if field == "run_status" {
                "discarded"
            } else {
                ""
            };
            let old: String = sqlx::query_scalar(&format!(
                "SELECT {field} FROM usage_ledger WHERE id='receipt'"
            ))
            .fetch_one(&pool)
            .await
            .unwrap();
            let update = format!("UPDATE usage_ledger SET {field}=$1 WHERE id='receipt'");
            sqlx::query(&update)
                .bind(value)
                .execute(&pool)
                .await
                .unwrap();
            assert_eq!(read(&pool).await["status"], "failed", "{field}");
            sqlx::query(&update).bind(old).execute(&pool).await.unwrap();
        }
        assert_eq!(read(&pool).await["status"], "done");
    })
    .await;
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL *_test database (TEST_DATABASE_URL)"]
async fn coalesce_thread_changes_and_fence_old_events() {
    support::isolated(|pool| async move {
        fixture(&pool).await;
        let old = event(&pool).await;
        complete(&pool, &json!([{"body":"First","sources":[{"id":"one","excerpt":"First"}]}])).await;
        sqlx::raw_sql(
            "UPDATE items SET body='A revision',title=title,version=version+1 WHERE id='post';
             UPDATE comments SET body=body WHERE item='post';
             UPDATE source_refs SET generation=generation WHERE item='post';
             INSERT INTO comments(id,item,author,body) VALUES ('third','other','alice','Third');"
        ).execute(&pool).await.unwrap();
        assert_eq!(event(&pool).await, old);
        assert_eq!(read(&pool).await["status"], "done");

        let insert = |id:&'static str| sqlx::query(
            "INSERT INTO comments(id,item,question_id,parent,author,body)
             VALUES($1,'post','topic','one','alice','Follow-up')"
        ).bind(id).execute(&pool);
        let (a,b) = tokio::join!(insert("reply"),insert("reply2"));
        a.unwrap();
        b.unwrap();
        let next = event(&pool).await;
        assert_ne!(next, old);
        let pending = read(&pool).await;
        assert_eq!(pending["status"], "pending");
        assert_eq!(pending["blocks"], json!([]));
        assert_eq!(pending["total"], 4);
        assert_eq!(sqlx::query("UPDATE discussion_jobs SET status='done' WHERE id=$1")
            .bind(&old).execute(&pool).await.unwrap().rows_affected(),0);
        let parent:String = sqlx::query_scalar("SELECT parent FROM discussion_comments WHERE id='reply'")
            .fetch_one(&pool).await.unwrap();
        assert_eq!(parent,"one");
        sqlx::query("UPDATE items SET title='Different topic' WHERE id='post'")
            .execute(&pool).await.unwrap();
        assert_ne!(event(&pool).await,next);
        sqlx::raw_sql(
            "UPDATE comments SET body='Changed' WHERE id='one';
             UPDATE source_refs SET active=false WHERE kind='comment' AND source_id='two';
             UPDATE source_refs SET correction='Incorrect',generation=generation+1 WHERE source_id='reply';"
        ).execute(&pool).await.unwrap();
        assert_eq!(read(&pool).await["total"], 1);
        sqlx::query("UPDATE source_refs SET active=false WHERE source_id='reply2'")
            .execute(&pool).await.unwrap();
        assert_eq!(read(&pool).await["status"], "empty");
        sqlx::query("UPDATE source_refs SET active=true WHERE source_id='two'")
            .execute(&pool).await.unwrap();
        assert_eq!(read(&pool).await["status"], "pending");
        sqlx::query("UPDATE items SET status='withdrawn' WHERE id='post'")
            .execute(&pool).await.unwrap();
        assert!(query_with_discussion(&pool,"/items/post",&Default::default(),false,true)
            .await.is_err());
        let jobs: Vec<String> = sqlx::query_scalar("SELECT item FROM discussion_jobs")
            .fetch_all(&pool).await.unwrap();
        assert_eq!(jobs,["other"]);
    }).await;
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL *_test database (TEST_DATABASE_URL)"]
async fn withdrawing_a_thread_does_not_invert_the_correction_lock_order() {
    support::isolated(|pool| async move {
        fixture(&pool).await;
        // A correction locks its own source first. Withdrawal locks the post,
        // and only the subsequent revision retires the entire set of sources.
        let mut correction = pool.begin().await.unwrap();
        sqlx::query("SELECT id FROM source_refs WHERE source_id='one' FOR UPDATE")
            .execute(&mut *correction)
            .await
            .unwrap();
        let mut withdrawal = pool.begin().await.unwrap();
        sqlx::raw_sql(
            "SELECT id FROM items WHERE id='post' FOR UPDATE;
             UPDATE items SET status='withdrawn',version=version+1 WHERE id='post';",
        )
        .execute(&mut *withdrawal)
        .await
        .unwrap();
        let retire = async move {
            sqlx::query(
                "INSERT INTO revisions(item,version,title,body,status,actor)
                 SELECT id,version,title,body,status,author FROM items WHERE id='post'",
            )
            .execute(&mut *withdrawal)
            .await?;
            withdrawal.commit().await
        };
        let correct = async move {
            sqlx::query(
                "UPDATE source_refs SET generation=generation+1,correction='Context changed'
                 WHERE source_id='one'",
            )
            .execute(&mut *correction)
            .await?;
            correction.commit().await
        };
        let (a, b) = tokio::join!(retire, correct);
        a.unwrap();
        b.unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM discussion_jobs WHERE item='post'")
                .fetch_one(&pool)
                .await
                .unwrap(),
            0
        );
    })
    .await;
}
