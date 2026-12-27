//! Bootstrap only the isolated Windows development cluster started by tools/local/dev.ps1.
use anyhow::{Context, Result, ensure};
use sqlx::{Connection, PgConnection, PgPool, postgres::PgConnectOptions};
use std::{env, fs, process::Command};

#[path = "local-db/analysis.rs"]
mod analysis;

#[tokio::main]
async fn main() -> Result<()> {
    let args = env::args().skip(1).collect::<Vec<_>>();
    let testing = args.first().is_some_and(|arg| arg == "--test-db");
    let db = if testing {
        "symbia_local_test"
    } else {
        "symbia_local_dev"
    };
    let options = PgConnectOptions::new()
        .host("127.0.0.1")
        .port(55437)
        .username("symbia_dev")
        .password(&env::var("SYMBIA_LOCAL_PASSWORD")?);
    // Reporting and queueing must never bootstrap a missing database,
    // migrate it, or import data into it.
    if !args.is_empty() && !testing {
        return analysis::run(options.database(db), &args).await;
    }
    let mut admin = PgConnection::connect_with(&options.clone().database("postgres")).await?;
    let exists: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT FROM pg_database WHERE datname=$1)")
            .bind(db)
            .fetch_one(&mut admin)
            .await?;
    if !exists {
        sqlx::query(&format!("CREATE DATABASE {db}"))
            .execute(&mut admin)
            .await?;
    }
    admin.close().await?;
    if testing {
        return Ok(());
    }
    let pool = PgPool::connect_with(options.database(db)).await?;
    symbia_postgres::migrate(&pool).await?;
    symbia_postgres::seed(&pool, true).await?;

    // Mark success inside the same transaction. A restart must not restore
    // deleted bookmarks, overwrite edited posts or create duplicate replies.
    let mut tx = pool.begin().await?;
    sqlx::query("CREATE TABLE IF NOT EXISTS local_fixture (id text PRIMARY KEY)")
        .execute(&mut *tx)
        .await?;
    if sqlx::query("INSERT INTO local_fixture VALUES ('community-v1') ON CONFLICT DO NOTHING")
        .execute(&mut *tx)
        .await?
        .rows_affected()
        == 1
    {
        let script = Command::new("node")
            .arg("tools/local/seed-content.mjs")
            .output()
            .context("Node.js is required on first launch")?;
        ensure!(
            script.status.success(),
            "{}",
            String::from_utf8_lossy(&script.stderr)
        );
        sqlx::raw_sql(std::str::from_utf8(&script.stdout)?)
            .execute(&mut *tx)
            .await
            .context("Importing posts and images")?;
        sqlx::raw_sql(&fs::read_to_string("tools/local/seed-social.sql")?)
            .execute(&mut *tx)
            .await
            .context("Importing community interactions")?;
        println!("Imported local test data.");
    }
    // An owner-edited, unpublished post. This creates no token, model or
    // automation permission. Never recreate a reviewed or expired fixture.
    if sqlx::query("INSERT INTO local_fixture VALUES ('pending-review-v1') ON CONFLICT DO NOTHING")
        .execute(&mut *tx)
        .await?
        .rows_affected()
        == 1
    {
        let payload = serde_json::json!({
            "title":"剪桥上的风声时，我把接缝藏进了车流里",
            "body":"桥上风大，两段录音拼在一起，风声忽然变轻。我把剪辑点向后移了一点，等车流声连起来，再让两段声音慢慢交叠。\n\n![](attachment:1)\n\n戴上耳机重听，风声顺多了。可车轮经过桥缝的节奏还是断了一拍。你们会怎么选剪辑点？\n\n[symbia-cover]: attachment:0"
        });
        sqlx::query("INSERT INTO agent_proposals(id,owner,connection,space,event_hash,signature,target,public_payload,reason,revision)
            VALUES('local-bridge-review','alice','本地测试助手','personal','local-bridge-v1','local-bridge-v1',
                '{\"action\":\"article\"}',$1,'风声变得连贯，车轮声却断了一拍。把两种听感写在一起，方便大家判断剪辑点。',2)")
            .bind(payload).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO pending_images(id,proposal_id,position,caption,data)
            VALUES(gen_random_uuid()::text,'local-bridge-review',0,'戴上耳机，反复听桥缝附近的车轮声。',$1)")
            .bind(fs::read("tools/local/seed-content/sound.webp")?).execute(&mut *tx).await?;
        println!("Imported one private test proposal for alice.");
    }
    tx.commit().await?;
    let counts: serde_json::Value = sqlx::query_scalar(
        "SELECT json_build_object('posts', (SELECT count(*) FROM items WHERE status='published'),
          'images',(SELECT count(*) FROM item_images),'comments',(SELECT count(*) FROM comments),
          'bookmarks',(SELECT count(*) FROM marks WHERE kind='bookmark'),
          'experiences',(SELECT count(*) FROM experiences),
          'proposals',(SELECT count(*) FROM agent_proposals WHERE status='pending' AND expires_at>now()))",
    )
    .fetch_one(&pool)
    .await?;
    println!("{db} ready: {counts}");
    pool.close().await;
    Ok(())
}
