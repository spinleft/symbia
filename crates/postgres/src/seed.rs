use sqlx::PgPool;
use symbia_contracts::Result;

/// Set up the public AI identities without creating posts, sources or events.
/// A separate demo database also needs a few principals for its login switcher.
pub async fn seed(pool: &PgPool, demo: bool) -> Result<()> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext('symbia.seed'),hashtext(current_schema()))")
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO users(id,name) VALUES('symbia','Symbia') ON CONFLICT DO NOTHING")
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO agents(id,name,role) SELECT lower(role),role,role
         FROM unnest(ARRAY['Curator','Connector','Moderator','Reviewer']) AS role ON CONFLICT DO NOTHING",
    )
    .execute(&mut *tx)
    .await?;
    if demo {
        sqlx::query(
            "INSERT INTO users(id,name,role) VALUES
             ('alice','林屿','admin'),('bob','阿澈','member'),('carol','闻溪','member')
             ON CONFLICT DO NOTHING",
        )
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}
