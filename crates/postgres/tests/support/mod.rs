// All destructive test operations are confined to the freshly created schema.
// Failure (including panic) must still drop only that schema.
use sqlx::PgPool;
use sqlx::postgres::PgConnectOptions;

pub async fn isolated<F, Fut>(test: F)
where
    F: FnOnce(PgPool) -> Fut + 'static,
    Fut: Future<Output = ()> + 'static,
{
    let options: PgConnectOptions = std::env::var("TEST_DATABASE_URL").unwrap().parse().unwrap();
    let admin = PgPool::connect_with(options.clone()).await.unwrap();
    let name: String = sqlx::query_scalar("SELECT current_database()")
        .fetch_one(&admin)
        .await
        .unwrap();
    assert!(
        name.ends_with("_test"),
        "expected a dedicated *_test database"
    );
    let schema = format!("symbia_test_{}", uuid::Uuid::new_v4().simple());
    sqlx::query(&format!("CREATE SCHEMA {schema}"))
        .execute(&admin)
        .await
        .unwrap();
    let local = tokio::task::LocalSet::new();
    let task = local.spawn_local({
        let schema = schema.clone();
        async move {
            let pool = PgPool::connect_with(options.options([("search_path", schema.as_str())]))
                .await
                .unwrap();
            let name: String = sqlx::query_scalar("SELECT current_schema()")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(name, schema);
            test(pool.clone()).await;
            pool.close().await;
        }
    });
    let result = local.run_until(task).await;
    sqlx::query(&format!("DROP SCHEMA {schema} CASCADE"))
        .execute(&admin)
        .await
        .unwrap();
    result.unwrap();
}
