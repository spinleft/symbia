use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use std::collections::HashSet;
use symbia_contracts::{Problem, Result};

struct Migration {
    version: i32,
    name: &'static str,
    checksum: &'static str,
    sql: &'static str,
}

const PLAN: &[Migration] = include!("../migrations/manifest.rs");

fn normalize(sql: &str) -> String {
    sql.replace("\r\n", "\n").replace('\r', "\n")
}

fn validate() -> Result<()> {
    let mut names = HashSet::new();
    for (i, step) in PLAN.iter().enumerate() {
        if step.version != (i + 1) as i32
            || step.name.trim().is_empty()
            || !names.insert(step.name)
            || step.sql.trim().is_empty()
            || hex::encode(Sha256::digest(normalize(step.sql))) != step.checksum
        {
            return Err(Problem::new(500, "Invalid migration manifest"));
        }
    }
    Ok(())
}

async fn prefix(conn: &mut PgConnection) -> Result<usize> {
    let rows: Vec<(i32, String, String)> =
        sqlx::query_as("SELECT version,name,checksum FROM schema_migrations ORDER BY version")
            .fetch_all(conn)
            .await?;
    for (i, (version, name, checksum)) in rows.iter().enumerate() {
        let Some(step) = PLAN.get(i).filter(|step| step.version == *version) else {
            return Err(Problem::new(
                500,
                format!("Unknown or out-of-order migration {version}"),
            ));
        };
        if name != step.name || checksum != step.checksum {
            return Err(Problem::new(
                500,
                format!("Database migration drift at version {version}"),
            ));
        }
    }
    Ok(rows.len())
}

/// Check the entire history, even for a read-only role. Never create objects
/// or try to repair a partial schema from the query service.
pub async fn verify(pool: &PgPool) -> Result<()> {
    validate()?;
    let mut conn = pool.acquire().await?;
    if prefix(&mut conn).await? != PLAN.len() {
        return Err(Problem::new(500, "Incomplete database migration history"));
    }
    Ok(())
}

/// Serialize migrations with the schema's advisory lock. After
/// waiting on a concurrent starter we must see its committed prefix.
pub async fn migrate(pool: &PgPool) -> Result<()> {
    validate()?;
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext('symbia.schema_migrations'),hashtext(current_schema()))")
        .execute(&mut *tx).await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS schema_migrations(
        version integer PRIMARY KEY CHECK(version > 0),
        name text NOT NULL UNIQUE,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )",
    )
    .execute(&mut *tx)
    .await?;
    for step in &PLAN[prefix(&mut tx).await?..] {
        let script = normalize(step.sql);
        sqlx::raw_sql(&script)
            .execute(&mut *tx)
            .await
            .map_err(|_| {
                Problem::new(
                    500,
                    format!("Database migration {} ({}) failed", step.version, step.name),
                )
            })?;
        sqlx::query("INSERT INTO schema_migrations(version,name,checksum) VALUES($1,$2,$3)")
            .bind(step.version)
            .bind(step.name)
            .bind(step.checksum)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn manifest_is_complete_and_portable() {
        validate().unwrap();
        assert_eq!(PLAN[0].name, "baseline");
        let mut scripts: Vec<_> =
            std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/migrations"))
                .unwrap()
                .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                .filter(|name| name.ends_with(".sql"))
                .collect();
        scripts.sort();
        let expected: Vec<_> = PLAN
            .iter()
            .map(|step| format!("{:03}_{}.sql", step.version, step.name))
            .collect();
        assert_eq!(scripts, expected);
        assert_eq!(normalize("a\r\nb\rc\n"), "a\nb\nc\n");
    }
}
