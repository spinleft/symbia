use sqlx::PgPool;
use symbia_postgres::{migrate, seed, verify};

mod support;

async fn setup(pool: &PgPool) {
    migrate(pool).await.unwrap();
    verify(pool).await.unwrap();
    seed(pool, true).await.unwrap();
}

async fn keys(pool: &PgPool) -> Vec<String> {
    sqlx::query_scalar("SELECT owner||':'||key FROM personal_knowledge ORDER BY owner,key")
        .fetch_all(pool)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn private_source_changes_purge_merged_knowledge_without_touching_other_users() {
    support::isolated(|pool| async move {
        setup(&pool).await;
        sqlx::raw_sql(r#"
            INSERT INTO experiences(id,owner,space,title,summary,conditions,outcome,origin,fingerprint)
            VALUES ('x','alice','personal','Trial','A','Initial','partial','manual','1'),
                   ('y','alice','personal','Test','B','Initial','success','manual','2'),
                   ('z','bob','personal','Trial','C','Initial','success','manual','3');
            INSERT INTO items(id,title,body,author) VALUES ('x','Article','Public','alice');
            INSERT INTO personal_knowledge(owner,key,payload) VALUES
                ('alice','merged','{"statement":"Private conclusion","evidence":[
                    {"source":"item","id":"x","item":"x"},
                    {"source":"experience","id":"x","excerpt":"A"}]}'),
                ('alice','public','{"evidence":[{"source":"item","id":"x","item":"x"}]}'),
                ('alice','second','{"evidence":[{"source":"experience","id":"y"}]}'),
                ('bob','merged','{"evidence":[{"source":"experience","id":"z"}]}');
            UPDATE experiences SET summary='New result', revision=revision+1 WHERE id='x';
        "#).execute(&pool).await.unwrap();
        assert_eq!(keys(&pool).await, ["alice:public", "alice:second", "bob:merged"]);
        sqlx::query("DELETE FROM experiences WHERE id='y'").execute(&pool).await.unwrap();
        assert_eq!(keys(&pool).await, ["alice:public", "bob:merged"]);
        sqlx::query("DELETE FROM users WHERE id='bob'").execute(&pool).await.unwrap();
        assert_eq!(keys(&pool).await, ["alice:public"]);
    }).await;
}

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn unbookmark_only_affects_its_owner_but_post_revisions_invalidate_all_readers() {
    support::isolated(|pool| async move {
        setup(&pool).await;
        sqlx::raw_sql(r#"
            INSERT INTO items(id,title,body,author)
            VALUES ('p','Published','Original','alice'),('q','Other','Other','bob'),
                   ('removed','Removed','Soon gone','carol');
            INSERT INTO marks VALUES ('bob','like','p'),('bob','bookmark','p'),('carol','bookmark','p');
            INSERT INTO personal_knowledge(owner,key,payload) VALUES
                ('alice','own','{"evidence":[{"source":"item","id":"p","item":"p"}]}'),
                ('bob','own','{"evidence":[{"source":"item","id":"q","item":"q"}]}'),
                ('bob','saved','{"evidence":[{"source":"claim","id":"c","item":"p"}]}'),
                ('carol','saved','{"evidence":[{"source":"claim","id":"c","item":"p"}]}'),
                ('carol','own','{"evidence":[{"source":"item","id":"removed","item":"removed"}]}');
            DELETE FROM marks WHERE kind='like';
            UPDATE items SET version=version,status='published' WHERE id='p';
        "#).execute(&pool).await.unwrap();
        assert_eq!(keys(&pool).await.len(), 5);
        sqlx::query("DELETE FROM marks WHERE owner='bob' AND kind='bookmark' AND target='p'")
            .execute(&pool).await.unwrap();
        assert_eq!(keys(&pool).await, ["alice:own", "bob:own", "carol:own", "carol:saved"]);
        sqlx::query("UPDATE items SET version=version+1 WHERE id='p'").execute(&pool).await.unwrap();
        assert_eq!(keys(&pool).await, ["bob:own", "carol:own"]);
        sqlx::query("UPDATE items SET status='withdrawn' WHERE id='q'").execute(&pool).await.unwrap();
        assert_eq!(keys(&pool).await, ["carol:own"]);
        sqlx::query("DELETE FROM items WHERE id='removed'").execute(&pool).await.unwrap();
        assert!(keys(&pool).await.is_empty());
    }).await;
}

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn public_relationships_require_explicit_propositional_equivalence() {
    support::isolated(|pool| async move {
        setup(&pool).await;
        sqlx::raw_sql(r#"
            INSERT INTO items(id,title,body,author)
            VALUES ('a','A','First trial','alice'),('b','B','Second trial','bob');
            INSERT INTO revisions(item,version,title,body,status,actor)
                SELECT id,version,title,body,status,author FROM items;
            INSERT INTO claims(id,source_ref,generation,body,excerpt,kind)
                SELECT item,id,generation,body,body,'method' FROM source_refs WHERE kind='item';
            INSERT INTO relations(left_claim,right_claim,kind,reason) VALUES ('a','b','supports','Related outcomes');
        "#).execute(&pool).await.unwrap();
        let equivalent = || sqlx::query_scalar::<_,bool>(
            "SELECT r.same_proposition FROM live_relations l JOIN relations r USING(id)"
        ).fetch_one(&pool);
        assert!(!equivalent().await.unwrap());
        sqlx::query("UPDATE relations SET same_proposition=true").execute(&pool).await.unwrap();
        assert!(equivalent().await.unwrap());
    }).await;
}
