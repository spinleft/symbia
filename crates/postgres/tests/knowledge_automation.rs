use sqlx::PgPool;
use symbia_postgres::{migrate, seed, verify};

mod support;

async fn setup(pool: &PgPool) {
    migrate(pool).await.unwrap();
    verify(pool).await.unwrap();
    seed(pool, true).await.unwrap();
}

async fn run(pool: &PgPool, sql: &str) {
    sqlx::raw_sql(sql).execute(pool).await.unwrap();
}

async fn authorize(pool: &PgPool) {
    run(
        pool,
        "INSERT INTO knowledge_rules(owner,connection_id,model,grant_version,policy_revision)
         SELECT id,'personal','model','grant',model_policy_revision FROM users
         WHERE id IN ('alice','bob')",
    )
    .await;
}

async fn jobs(pool: &PgPool) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT concat_ws(':',owner,kind,target,version,status) FROM knowledge_jobs
         ORDER BY owner,kind,target,version",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn publication_and_explicit_bookmark_queue_only_the_acting_users_current_version() {
    support::isolated(|pool| async move {
        setup(&pool).await;
        run(
            &pool,
            "
            INSERT INTO items(id,title,body,author,created_at)
            VALUES ('old','Title','Body','alice','2001-01-01');
        ",
        )
        .await;
        authorize(&pool).await;
        run(
            &pool,
            "
            INSERT INTO items(id,title,body,author,agent,status) VALUES
                ('robot','Title','Body','alice','curator','published'),
                ('p','Title','Body','alice',NULL,'draft'),
                ('other','Title','Body','carol',NULL,'published');
            INSERT INTO marks VALUES ('bob','like','old'),('bob','bookmark','missing'),
                ('carol','bookmark','old');
        ",
        )
        .await;
        assert!(jobs(&pool).await.is_empty());
        run(
            &pool,
            "
            UPDATE items SET status='published' WHERE id='p';
            INSERT INTO marks VALUES ('alice','bookmark','p'),('alice','bookmark','old'),
                ('bob','bookmark','old'),('bob','bookmark','p');
            UPDATE knowledge_jobs SET status='succeeded' WHERE owner='alice' AND kind='post';
            UPDATE items SET version=version,status=status WHERE id='p';
            DELETE FROM marks WHERE target='p' AND owner='alice';
            INSERT INTO marks VALUES ('alice','bookmark','p');
        ",
        )
        .await;
        assert_eq!(
            jobs(&pool).await,
            [
                "alice:bookmark:old:1:pending",
                "alice:post:p:1:succeeded",
                "bob:bookmark:old:1:pending",
                "bob:bookmark:p:1:pending",
            ]
        );
        run(
            &pool,
            "
            UPDATE knowledge_jobs SET status='running' WHERE target='p' AND owner='bob';
            UPDATE items SET version=version+1,body='Changed' WHERE id='p';
            DELETE FROM items WHERE id='old';
        ",
        )
        .await;
        assert_eq!(jobs(&pool).await, ["alice:post:p:2:pending"]);
        run(
            &pool,
            "UPDATE items SET status='withdrawn' WHERE id='p';
            INSERT INTO marks VALUES ('bob','bookmark','p') ON CONFLICT DO NOTHING;",
        )
        .await;
        assert!(jobs(&pool).await.is_empty());
    })
    .await;
}

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn undo_and_rebookmark_create_fresh_work_without_affecting_the_author_or_other_marks() {
    support::isolated(|pool| async move {
        setup(&pool).await;
        authorize(&pool).await;
        run(
            &pool,
            "
            INSERT INTO items(id,title,body,author) VALUES ('p','Title','Body','alice');
            INSERT INTO marks VALUES ('bob','bookmark','p'),('bob','like','p');
            INSERT INTO marks VALUES ('bob','bookmark','p') ON CONFLICT DO NOTHING;
            DELETE FROM marks WHERE kind='like';
            UPDATE knowledge_jobs SET status='running';
        ",
        )
        .await;
        assert_eq!(
            jobs(&pool).await,
            ["alice:post:p:1:running", "bob:bookmark:p:1:running"]
        );
        let previous: String =
            sqlx::query_scalar("SELECT id FROM knowledge_jobs WHERE owner='bob'")
                .fetch_one(&pool)
                .await
                .unwrap();
        run(
            &pool,
            "DELETE FROM marks WHERE owner='bob' AND kind='bookmark';",
        )
        .await;
        assert_eq!(jobs(&pool).await, ["alice:post:p:1:running"]);
        run(&pool, "INSERT INTO marks VALUES ('bob','bookmark','p');").await;
        let current: String = sqlx::query_scalar("SELECT id FROM knowledge_jobs WHERE owner='bob'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_ne!(current, previous);
        assert_eq!(
            jobs(&pool).await,
            ["alice:post:p:1:running", "bob:bookmark:p:1:pending"]
        );
    })
    .await;
}

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn personal_experience_scope_and_job_lifetime_follow_source_transactions() {
    support::isolated(|pool| async move {
        setup(&pool).await;
        authorize(&pool).await;
        run(&pool, "
            INSERT INTO items(id,title,body,author) VALUES ('same','Title','Body','alice');
            INSERT INTO experiences(id,owner,space,title,summary,conditions,outcome,origin,fingerprint)
            VALUES ('same','alice','personal','Trial','Result','Initial','success','manual','1'),
                   ('other','carol','personal','Trial','Result','Initial','success','manual','3'),
                   ('b','bob','personal','Trial','Result','Initial','success','manual','4');
            UPDATE experiences SET revision=revision+1,summary='New result' WHERE id='same';
            DELETE FROM experiences WHERE id='b';
        ").await;
        let err = sqlx::query("UPDATE experiences SET space='project' WHERE id='same'")
            .execute(&pool).await.unwrap_err();
        assert_eq!(err.as_database_error().unwrap().constraint(),Some("experiences_personal"));
        assert_eq!(jobs(&pool).await, ["alice:experience:same:2:pending","alice:post:same:1:pending"]);
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("DELETE FROM experiences WHERE id='same'").execute(&mut *tx).await.unwrap();
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM knowledge_jobs")
            .fetch_one(&mut *tx).await.unwrap();
        assert_eq!(count, 1);
        tx.rollback().await.unwrap();
        assert_eq!(jobs(&pool).await.len(), 2);
        run(&pool, "DELETE FROM experiences WHERE id='same';").await;
        assert_eq!(jobs(&pool).await, ["alice:post:same:1:pending"]);
    }).await;
}

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn one_running_job_per_owner_and_no_reuse_after_policy_or_authorization_changes() {
    support::isolated(|pool| async move {
        setup(&pool).await;
        authorize(&pool).await;
        run(&pool, "
            INSERT INTO items(id,title,body,author) VALUES
                ('a','Title','Body','alice'),('b','Title','Body','alice'),('c','Title','Body','bob');
            UPDATE knowledge_jobs SET status='running' WHERE target IN ('a','c');
        ").await;
        let err = sqlx::query("UPDATE knowledge_jobs SET status='running' WHERE target='b'")
            .execute(&pool).await.unwrap_err();
        assert!(err.as_database_error().unwrap().is_unique_violation());
        run(&pool, "
            UPDATE users SET model_policy_revision=model_policy_revision+1 WHERE id='alice';
            UPDATE users SET banned=true WHERE id='bob';
            UPDATE users SET banned=false WHERE id='bob';
            UPDATE items SET version=2;
        ").await;
        assert!(jobs(&pool).await.is_empty());
        authorize(&pool).await;
        assert!(jobs(&pool).await.is_empty());
        run(&pool, "
            UPDATE items SET version=3;
            UPDATE users SET experience_mode='off' WHERE id='alice';
            UPDATE users SET experience_mode='manual' WHERE id='alice';
        ").await;
        assert_eq!(jobs(&pool).await, ["bob:post:c:3:pending"]);
        run(&pool, "
            DELETE FROM knowledge_rules WHERE owner='bob';
            INSERT INTO knowledge_rules(owner,connection_id,model,grant_version,policy_revision)
            VALUES ('alice','personal','model','stale',0);
            UPDATE items SET version=4;
        ").await;
        assert!(jobs(&pool).await.is_empty());
    }).await;
}
