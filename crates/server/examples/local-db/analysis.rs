use anyhow::{Result, ensure};
use serde_json::{Value, json};
use sqlx::{Connection, PgConnection, postgres::PgConnectOptions};
use symbia_inference::POST_REVIEW_VERSION;

const STATUS: &str = concat!(
    include_str!("analysis-posts.sql"),
    include_str!("analysis-status.sql")
);
const PLAN: &str = concat!(
    include_str!("analysis-posts.sql"),
    "SELECT id,ref,generation,action,prefix FROM posts CROSS JOIN quality ORDER BY id"
);
const SNAPSHOT: &str = concat!(
    include_str!("analysis-posts.sql"),
    "INSERT INTO local_fixture(id)
       SELECT prefix||suffix FROM quality CROSS JOIN (
           SELECT 'snapshot' AS suffix
           UNION ALL SELECT 'source:'||ref||':'||generation FROM posts WHERE action='upgrade'
       ) markers WHERE NOT EXISTS(SELECT FROM local_fixture WHERE id=prefix||'snapshot')"
);

pub(super) async fn run(options: PgConnectOptions, args: &[String]) -> Result<()> {
    let (queue, requested) = match args {
        [op] if op == "--analysis-status" => (false, None),
        [op] if matches!(op.as_str(), "--analyze-posts" | "--upgrade-post-analysis") => {
            (true, None)
        }
        [op, id]
            if matches!(op.as_str(), "--analyze-posts" | "--upgrade-post-analysis")
                && !id.trim().is_empty() =>
        {
            (true, Some(id.as_str()))
        }
        _ => anyhow::bail!(
            "Expected --analysis-status, --analyze-posts [post-id] or --upgrade-post-analysis [post-id]"
        ),
    };
    let mut db = PgConnection::connect_with(&options).await?;
    let mut tx = db.begin().await?;
    sqlx::query(if queue {
        "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE"
    } else {
        "SET TRANSACTION READ ONLY"
    })
    .execute(&mut *tx)
    .await?;
    let local: bool = sqlx::query_scalar(
        "SELECT current_database()='symbia_local_dev' AND current_user='symbia_dev'
          AND inet_server_addr()='127.0.0.1'::inet AND inet_server_port()=55437
          AND EXISTS(SELECT FROM local_fixture WHERE id='community-v1')",
    )
    .fetch_one(&mut *tx)
    .await?;
    ensure!(
        local,
        "Requires the isolated Symbia development database and test fixtures"
    );
    let report = if queue {
        enqueue(&mut tx, requested, args[0] == "--upgrade-post-analysis").await?
    } else {
        report(&mut tx).await?
    };
    tx.commit().await?;
    println!("{report}");
    Ok(())
}

async fn report(db: &mut PgConnection) -> Result<Value> {
    Ok(sqlx::query_scalar(STATUS)
        .bind(Option::<&str>::None)
        .bind(POST_REVIEW_VERSION)
        .fetch_one(db)
        .await?)
}

async fn enqueue(db: &mut PgConnection, requested: Option<&str>, upgrade: bool) -> Result<Value> {
    // Coordinate with normal publication and claims. If the queue changed
    // since planning, fail this transaction rather than replaying a paid call.
    sqlx::query("SET LOCAL lock_timeout='3s'")
        .execute(&mut *db)
        .await?;
    sqlx::query(
        "SELECT s.id FROM source_refs s JOIN items i ON i.id=s.item AND i.version=s.version
        WHERE i.status='published' AND s.kind='item' AND s.active AND ($1::text IS NULL OR i.id=$1)
        ORDER BY s.id FOR SHARE OF i FOR UPDATE OF s",
    )
    .bind(requested)
    .fetch_all(&mut *db)
    .await?;
    let plan = sqlx::query_as::<_, (String, Option<String>, Option<i32>, String, String)>(PLAN)
        .bind(requested)
        .bind(POST_REVIEW_VERSION)
        .fetch_all(&mut *db)
        .await?;
    ensure!(
        requested.is_none() || !plan.is_empty(),
        "No such published test post"
    );
    let mut queued = vec![];
    let mut skipped = vec![];
    // Even when piloting a single post, freeze the complete eligible batch
    // before dispatch. Edits create a new source ref, and later posts (even
    // those without any concepts) must never be part of this upgrade.
    if upgrade && plan.iter().any(|(_, _, _, action, _)| action == "upgrade") {
        sqlx::query(SNAPSHOT)
            .bind(Option::<&str>::None)
            .bind(POST_REVIEW_VERSION)
            .execute(&mut *db)
            .await?;
    }
    for (id, source, generation, action, prefix) in plan {
        let handle = if upgrade {
            action == "upgrade"
        } else {
            matches!(action.as_str(), "replace_demo" | "new")
        };
        if !handle {
            skipped.push(json!({"id":id,"reason":action}));
            continue;
        }
        let (Some(source), Some(mut generation)) = (source, generation) else {
            anyhow::bail!("Missing graph source for {id}");
        };
        if upgrade {
            // Marker, supersession and queue registration are one transaction.
            // No manual retry may allocate a second paid generation.
            let marked = sqlx::query(
                "INSERT INTO local_fixture(id) SELECT $1::text
                 WHERE EXISTS(SELECT FROM local_fixture WHERE id=$2)
                 ON CONFLICT DO NOTHING",
            )
            .bind(format!("{prefix}done:{source}"))
            .bind(format!("{prefix}source:{source}:{generation}"))
            .execute(&mut *db)
            .await?
            .rows_affected();
            ensure!(
                marked == 1,
                "Upgrade snapshot or generation changed, please check status"
            );
        }
        if upgrade || action == "replace_demo" {
            // register_graph_source carries unfinished tasks forward by
            // default. Retire unmatched old tasks first. The generation update
            // invalidates old progress and links, preserving all history.
            sqlx::query(
                "UPDATE graph_jobs SET status='obsolete'
                WHERE source_ref=$1 AND generation=$2 AND status IN ('pending','no_candidate')",
            )
            .bind(&source)
            .bind(generation)
            .execute(&mut *db)
            .await?;
            generation = sqlx::query_scalar(
                "UPDATE source_refs SET generation=generation+1
                WHERE id=$1 AND generation=$2 AND active AND kind='item' RETURNING generation",
            )
            .bind(&source)
            .bind(generation)
            .fetch_one(&mut *db)
            .await?;
        }
        // The trigger creates reassess on a new generation and extract on
        // initial publication. Claim that single untouched root for this run.
        let claimed = sqlx::query(
            "UPDATE graph_jobs SET stage='extract',strategy=2
            WHERE source_ref=$1 AND generation=$2 AND stage IN ('extract','reassess')
              AND strategy=1 AND part=0 AND claim IS NULL AND input_key='' AND status='pending'
              AND attempts=0 AND debit IS NULL",
        )
        .bind(&source)
        .bind(generation)
        .execute(&mut *db)
        .await?
        .rows_affected();
        ensure!(
            claimed == 1,
            "Expected one unclaimed extraction for {id}, found {claimed}"
        );
        queued.push(json!({"id":id,"generation":generation}));
    }
    Ok(json!({"queued":queued,"skipped":skipped}))
}

#[cfg(test)]
mod tests {
    use super::*;
    mod support {
        include!("../../../postgres/tests/support/mod.rs");
    }

    #[tokio::test]
    #[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
    async fn quality_upgrade_freezes_first_batch_and_counts_all_retries() {
        support::isolated(|pool| async move {
            symbia_postgres::migrate(&pool).await.unwrap();
            symbia_postgres::seed(&pool, true).await.unwrap();
            let mut db = pool.begin().await.unwrap();
            sqlx::raw_sql(include_str!("upgrade-test.sql"))
                .execute(&mut *db)
                .await
                .unwrap();
            let current = format!("reviewed_v{POST_REVIEW_VERSION}");
            let previous = format!("reviewed_v{}", POST_REVIEW_VERSION - 1);
            sqlx::query(
                "UPDATE graph_jobs SET result=CASE WHEN debit='run-fresh' THEN $1 ELSE $2 END
                 WHERE stage='extract'",
            )
            .bind(&current)
            .bind(&previous)
            .execute(&mut *db)
            .await
            .unwrap();
            // Prior snapshots and completion markers must survive this upgrade.
            sqlx::query(
                "INSERT INTO local_fixture
                 SELECT 'post-quality-v'||n||':'||marker FROM generate_series(1,$1::int-1) n
                 CROSS JOIN (SELECT 'snapshot' AS marker UNION ALL
                   SELECT 'done:'||id FROM source_refs WHERE kind='item' AND item='a') markers",
            )
            .bind(POST_REVIEW_VERSION)
            .execute(&mut *db)
            .await
            .unwrap();
            // Only exact, previously reviewed versions can enter the batch.
            let unsupported = [None, Some(1), Some(POST_REVIEW_VERSION + 1)];
            let reviews = (2..=POST_REVIEW_VERSION).rev().map(Some);
            for version in unsupported.into_iter().chain(reviews) {
                sqlx::query("UPDATE graph_jobs SET result=$1 WHERE debit='run-b'")
                    .bind(version.map(|v| format!("reviewed_v{v}")))
                    .execute(&mut *db)
                    .await
                    .unwrap();
                let eligible = version.is_some_and(|v| (2..POST_REVIEW_VERSION).contains(&v));
                assert_eq!(
                    report(&mut db).await.unwrap()["upgradeEligible"],
                    if eligible { 2 } else { 1 },
                    "Unexpected upgrade eligibility for {version:?}"
                );
            }
            // Never mix review versions, unreviewed or misbilled chunks.
            for (result, debit) in [
                (Some("reviewed_v2"), "run-a-tail"),
                (None, "run-a-tail"),
                (Some(current.as_str()), "run-a-tail"),
                (Some(previous.as_str()), "run-a"),
            ] {
                sqlx::query("UPDATE graph_jobs SET result=$1,debit=$2 WHERE id='a-tail'")
                    .bind(result)
                    .bind(debit)
                    .execute(&mut *db)
                    .await
                    .unwrap();
                let check = enqueue(&mut db, Some("a"), true).await.unwrap();
                assert_eq!(check["queued"], json!([]));
                assert_eq!(check["skipped"][0]["reason"], "incomplete");
            }
            sqlx::query("UPDATE graph_jobs SET debit='run-a-tail' WHERE id='a-tail'")
                .execute(&mut *db)
                .await
                .unwrap();
            let status = report(&mut db).await.unwrap();
            assert_eq!(status["upgradeEligible"], 2);
            assert_eq!(status["summarized"], 3);
            assert_eq!(status["quotedResults"], 1);
            assert_eq!(status["indexedPoints"], 1);
            assert_eq!(status["concepts"], 6);
            assert!(
                status["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|post| post["id"] == "fresh"
                        && post["action"] == "current_quality"
                        && post["points"] == 0
                        && post["concepts"] == 2)
            );
            assert_eq!(status["edges"], 2);
            assert_eq!(status["relations"], 1);
            assert_eq!(status["calls"], 10);
            assert_eq!(status["tokens"], 80);
            assert_eq!(status["failedAttempts"], 2);
            assert_eq!(
                enqueue(&mut db, None, false).await.unwrap()["queued"],
                json!([])
            );
            let pilot = enqueue(&mut db, Some("a"), true).await.unwrap();
            assert_eq!(pilot["queued"], json!([{"id":"a","generation":2}]));
            assert_eq!(
                enqueue(&mut db, Some("a"), true).await.unwrap()["queued"],
                json!([])
            );
            // A freshly completed post with zero concepts is indistinguishable
            // by content, but still cannot be picked up by the frozen batch.
            sqlx::raw_sql(
                "INSERT INTO items(id,title,body,author) VALUES('late','Title','Result','alice');
                 INSERT INTO revisions(item,version,title,body,status,actor)
                    SELECT id,version,title,body,status,author FROM items WHERE id='late';
                 INSERT INTO usage_ledger(id,event,provider,run_status,status,total_tokens)
                    SELECT s.item,j.id,'gateway','succeeded','charged',10
                    FROM source_refs s JOIN graph_jobs j ON j.source_ref=s.id
                    WHERE s.kind='item' AND s.item IN ('late','a') AND j.status='pending';
                 UPDATE graph_jobs j SET strategy=2,status='done',debit=u.id,
                    result=(SELECT result FROM graph_jobs WHERE debit=CASE
                        WHEN u.id='late' THEN 'run-a' ELSE 'run-fresh' END)
                    FROM usage_ledger u WHERE u.event=j.id AND j.status='pending';",
            )
            .execute(&mut *db)
            .await
            .unwrap();
            let rest = enqueue(&mut db, None, true).await.unwrap();
            assert_eq!(rest["queued"], json!([{"id":"b","generation":2}]));
            assert_eq!(
                enqueue(&mut db, None, true).await.unwrap()["queued"],
                json!([])
            );
            let after = report(&mut db).await.unwrap();
            assert_eq!(after["upgradeEligible"], 0);
            assert_eq!(after["concepts"], 2);
            assert!(
                after["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|post| post["id"] == "late" && post["action"] == "outside_batch")
            );
            assert_eq!(after["relations"], 0);
            assert_eq!(after["tokens"], 70);
            let history: i64 = sqlx::query_scalar("SELECT count(*) FROM usage_ledger")
                .fetch_one(&mut *db)
                .await
                .unwrap();
            assert_eq!(history, 12);
            let versions: Vec<i64> = sqlx::query_scalar(
                "SELECT count(f.id) FROM generate_series(1,$1::int) n
                 LEFT JOIN local_fixture f ON f.id LIKE 'post-quality-v'||n||':%'
                 GROUP BY n ORDER BY n",
            )
            .bind(POST_REVIEW_VERSION)
            .fetch_all(&mut *db)
            .await
            .unwrap();
            // 1 snapshot + 1 done per old version. New: 1 snapshot + 2 sources + 2 done.
            let (&new_count, old_counts) = versions.split_last().unwrap();
            assert_eq!(new_count, 5);
            assert!(old_counts.iter().all(|&count| count == 2));
            db.rollback().await.unwrap();
        })
        .await;
    }

    #[tokio::test]
    #[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
    async fn upgrades_only_public_demo_generations_once() {
        support::isolated(|pool| async move {
            symbia_postgres::migrate(&pool).await.unwrap();
            symbia_postgres::seed(&pool, true).await.unwrap();
            let mut db = pool.begin().await.unwrap();
            sqlx::raw_sql(
                "CREATE TABLE local_fixture(id text PRIMARY KEY);
                 INSERT INTO items(id,title,body,author,status) VALUES
                    ('demo','Demo','Published','alice','published'),
                    ('review','Review','Reviewed','bob','published'),
                    ('new','New','Pending','bob','published'),
                    ('draft','Draft','Private','alice','draft');
                 INSERT INTO revisions(item,version,title,body,status,actor)
                    SELECT id,version,title,body,status,author FROM items;
                 INSERT INTO comments(id,item,author,body) VALUES('comment','demo','bob','Test');
                 INSERT INTO usage_ledger(id,event,provider,run_status,status)
                    SELECT s.item,j.id,'demo','succeeded','charged'
                    FROM source_refs s JOIN graph_jobs j ON j.source_ref=s.id
                    WHERE s.kind='item' AND s.item IN ('review','demo');
                 UPDATE graph_jobs j SET status='done',debit=u.id FROM usage_ledger u WHERE u.event=j.id;
                 INSERT INTO claims(id,source_ref,generation,body,excerpt,kind,status)
                    SELECT item,id,generation,body,body,'report',CASE item WHEN 'demo' THEN 'candidate' ELSE 'reviewed' END
                    FROM source_refs WHERE kind='item' AND item IN ('review','demo');"
            ).execute(&mut *db).await.unwrap();
            let queued=enqueue(&mut db,Some("demo"),false).await.unwrap();
            assert_eq!(queued["queued"],json!([{"id":"demo","generation":2}]));
            let next=enqueue(&mut db,None,false).await.unwrap();
            assert_eq!(next["queued"],json!([{"id":"new","generation":1}]));
            assert_eq!(enqueue(&mut db,None,false).await.unwrap()["queued"],json!([]));
            let report = report(&mut db).await.unwrap();
            assert_eq!(report["posts"],3);
            assert_eq!(report["pending"],2);
            assert_eq!(report["skipped"],1);
            assert_eq!(report["eligible"],0);
            assert_eq!(report["analyzed"],0);
            let history: (i64,i64,i64,i64)=sqlx::query_as(
                "SELECT (SELECT count(*) FROM claims),(SELECT count(*) FROM live_claims),
                   (SELECT count(*) FROM usage_ledger),
                   (SELECT count(*) FROM graph_jobs j JOIN source_refs s ON j.source_ref=s.id
                     WHERE s.kind='comment' AND j.strategy=1)"
            ).fetch_one(&mut *db).await.unwrap();
            assert_eq!(history,(2,1,2,1));
            db.rollback().await.unwrap();
        }).await;
    }
}
