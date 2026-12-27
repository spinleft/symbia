use serde_json::json;
use std::collections::HashMap;
use symbia_postgres::{migrate, query, seed};

mod support;

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL *_test database (TEST_DATABASE_URL)"]
async fn state_continues_to_the_oldest_public_post_without_rounding_the_cursor() {
    support::isolated(|pool| async move {
        migrate(&pool).await.unwrap();
        seed(&pool, true).await.unwrap();
        // All posts share the same public millisecond. Some pairs also share
        // the same exact timestamp across the 150th and later boundaries.
        sqlx::raw_sql(
            r#"
            INSERT INTO users(id,name,avatar) VALUES('older','Older author','avatar');
            INSERT INTO items(id,title,body,author,status,created_at)
            SELECT 'p-'||lpad(n::text,3,'0'),'Post','Body',
                CASE WHEN n<=101 THEN 'older' ELSE 'alice' END,
                CASE WHEN n<=101 THEN 'draft' ELSE 'published' END,
                '2026-01-01T00:00:00Z'::timestamptz+((n+1)/2)*interval '1 microsecond'
            FROM generate_series(1,251) n;
            INSERT INTO items(id,title,body,author,status)
            VALUES ('invisible','Draft','Body','alice','draft'),
                   ('gone','Withdrawn','Body','alice','withdrawn');
            "#,
        )
        .execute(&pool)
        .await
        .unwrap();
        let state = query(&pool, "/state", &HashMap::new()).await.unwrap();
        assert_eq!(state["items"].as_array().unwrap().len(), 150);
        assert!(state["feedCursor"].is_null());
        sqlx::query("UPDATE items SET status='published' WHERE author='older'")
            .execute(&pool)
            .await
            .unwrap();
        let head = query(&pool, "/state", &HashMap::new()).await.unwrap();
        assert_ne!(head["feedVersion"], state["feedVersion"]);
        assert_eq!(head["items"], state["items"]);
        let mut cursor = head["feedCursor"].clone();
        let mut items = head["items"].as_array().unwrap().clone();
        for count in [50, 50, 1] {
            let params = HashMap::from([
                ("sort".into(), "latest".into()),
                ("limit".into(), "50".into()),
                ("cursor".into(), cursor.as_str().unwrap().into()),
            ]);
            let page = query(&pool, "/feed", &params).await.unwrap();
            assert_eq!(page["items"].as_array().unwrap().len(), count);
            assert_eq!(
                page["users"],
                json!([{"id":"older","name":"Older author","avatar":"avatar"}])
            );
            items.extend_from_slice(page["items"].as_array().unwrap());
            cursor = page["nextCursor"].clone();
        }
        assert!(cursor.is_null());
        assert_eq!(items.len(), 251);
        for (i, item) in items.iter().enumerate() {
            assert_eq!(item["id"], format!("p-{:03}", 251 - i));
            assert_eq!(item["createdAt"], "2026-01-01T00:00:00.000Z");
        }
    })
    .await;
}
