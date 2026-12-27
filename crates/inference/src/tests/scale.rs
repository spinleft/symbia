//! Set TEST_DATABASE_URL to a local *_test database and SYMBIA_BENCH_ROWS=10000.
//! cargo test -p symbia-inference --lib explain_graph -- --ignored --nocapture
//! All fixture rows are rolled back. No calls, credentials or external models.
use super::*;

#[tokio::test]
#[ignore = "Manual PostgreSQL EXPLAIN benchmark, opt in with SYMBIA_BENCH_ROWS"]
async fn explain_graph() {
    let Ok(rows) = std::env::var("SYMBIA_BENCH_ROWS") else {
        return;
    };
    let rows = rows
        .parse::<i32>()
        .expect("SYMBIA_BENCH_ROWS must be an integer");
    assert!((10_000..=1_000_000).contains(&rows));
    support::isolated(move |pool| async move {
        symbia_postgres::migrate(&pool).await.unwrap();
        symbia_postgres::seed(&pool, true).await.unwrap();
        measure(&pool, rows).await.unwrap();
    })
    .await
}

fn scans(node: &V) {
    let rows = node["Actual Rows"].as_f64().unwrap_or_default()
        + node["Rows Removed by Filter"].as_f64().unwrap_or_default();
    let loops = node["Actual Loops"].as_f64().unwrap_or_default();
    if rows * loops >= 500. || node["Node Type"] == "Seq Scan" && rows > 50. {
        println!(
            "  {} {} {} rows={rows} loops={loops}",
            s(node, "Node Type"),
            s(node, "Relation Name"),
            s(node, "Index Name")
        );
    }
    for child in array(&node["Plans"]) {
        scans(child);
    }
}
fn report(name: &str, doc: &V) {
    let plan = &doc[0]["Plan"];
    println!(
        "{name}: execution={}ms planning={}ms hits={} reads={} rows={}",
        doc[0]["Execution Time"],
        doc[0]["Planning Time"],
        plan["Shared Hit Blocks"],
        plan["Shared Read Blocks"],
        plan["Actual Rows"]
    );
    scans(plan);
}

async fn measure(pool: &PgPool, rows: i32) -> Result<()> {
    let mut tx = pool.begin().await?;
    let start = std::time::Instant::now();
    run!(tx,"INSERT INTO practices(id,author,entry,source)
        SELECT x::text,CASE WHEN x%2=0 THEN 'alice' ELSE 'bob' END,
            jsonb_build_object('title','Trial '||x,'summary','Change one factor, keep the rest fixed.'),'manual'
        FROM generate_series(1,$1) x",rows);
    run!(
        tx,
        "INSERT INTO claims(id,source_ref,generation,body,excerpt,kind)
        SELECT source_id,id,generation,body,body,'report' FROM source_refs"
    );
    run!(
        tx,
        "INSERT INTO search_fragments SELECT id,source_ref,generation,0,1,'{}'::jsonb FROM claims"
    );
    run!(tx,"INSERT INTO fragment_features(claim,channel,feature)
        SELECT id,channel,feature FROM claims CROSS JOIN LATERAL
        (VALUES ('method','optimization'),('goal','group-'||(id::int%1000)),('word','trial')) v(channel,feature)");
    run!(
        tx,
        "INSERT INTO graph_jobs(source_ref,generation,stage,claim)
        SELECT source_ref,generation,'first',id FROM claims"
    );
    // Clock time advances during one large fixture transaction. Make all
    // jobs explicitly due at its stable snapshot timestamp.
    run!(tx, "UPDATE graph_jobs SET run_at=now()");
    for table in [
        "graph_jobs",
        "source_refs",
        "claims",
        "fragment_features",
        "search_fragments",
        "practices",
    ] {
        run!(tx, &format!("ANALYZE {table}"));
    }
    println!(
        "{rows} sources and claims, {} pending, {} feature postings. Preparation: {:?}",
        rows * 2,
        rows * 3,
        start.elapsed()
    );
    let query = one!(tx, "SELECT id,source_ref FROM claims WHERE id='1'");
    let explain = "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)";
    let candidates = format!("{explain} {}", include_str!("../../sql/candidates.sql"));
    let claim = format!("{explain} {}", include_str!("../../sql/claim.sql"));
    for i in 1..=3 {
        let plan: V = sqlx::query_scalar(&candidates)
            .bind(s(&query, "source_ref"))
            .bind("1")
            .bind(Vec::<String>::new())
            .bind(None::<&str>)
            .fetch_one(&mut *tx)
            .await?;
        report(&format!("retrieval #{i}"), &plan);
        assert!(plan[0]["Plan"]["Actual Rows"].as_u64().unwrap() <= 10);
        let plan: V = sqlx::query_scalar(&claim)
            .bind("first")
            .bind(false)
            .fetch_one(&mut *tx)
            .await?;
        report(&format!("first queue #{i}"), &plan);
        assert_eq!(plan[0]["Plan"]["Actual Rows"], 1);
    }
    tx.rollback().await?;
    Ok(())
}
