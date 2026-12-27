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
    mod support {
        include!("../tests/support/mod.rs");
    }

    #[tokio::test]
    #[ignore = "Requires an isolated *_test database"]
    async fn discussion_upgrade_enqueues_existing_eligible_threads_once() {
        support::isolated(|pool| async move {
            let mut tx = pool.begin().await.unwrap();
            for step in &PLAN[..13] {
                sqlx::raw_sql(step.sql).execute(&mut *tx).await.unwrap();
            }
            sqlx::raw_sql(
                "INSERT INTO users(id,name) VALUES ('owner','Owner'),('symbia','System');
                 INSERT INTO items(id,title,body,author,status) VALUES
                    ('live','Visible','Text','owner','published'),('empty','No replies','Text','owner','published'),
                    ('bot','System only','Text','owner','published'),('hidden','Hidden','Text','owner','withdrawn');
                 INSERT INTO revisions(item,version,title,body,status,actor)
                    SELECT id,version,title,body,status,author FROM items;
                 INSERT INTO comments(id,item,author,body) VALUES
                    ('one','live','owner','First'),('two','live','owner','Second'),
                    ('system','bot','symbia','Official'),('old','hidden','owner','Prior comment');",
            )
            .execute(&mut *tx)
            .await
            .unwrap();
            tx.commit().await.unwrap();
            let mut tx = pool.begin().await.unwrap();
            sqlx::raw_sql(PLAN[13].sql).execute(&mut *tx).await.unwrap();
            let queued: Vec<String> = sqlx::query_scalar(
                "SELECT item FROM discussion_jobs WHERE status='pending' AND debit IS NULL",
            ).fetch_all(&mut *tx).await.unwrap();
            assert_eq!(queued, ["live"]);
            tx.rollback().await.unwrap();
        }).await;
    }

    #[tokio::test]
    #[ignore = "Requires an isolated *_test database"]
    async fn knowledge_upgrade_preserves_grants_without_replaying_or_guessing_origins() {
        support::isolated(|pool| async move {
            let mut tx = pool.begin().await.unwrap();
            for step in &PLAN[..14] {
                sqlx::raw_sql(step.sql).execute(&mut *tx).await.unwrap();
            }
            sqlx::raw_sql(
                r#"INSERT INTO users(id,name) VALUES ('owner','Owner');
                   INSERT INTO items(id,title,body,author,status) VALUES
                     ('old','Old post','Original passage','owner','published');
                   INSERT INTO knowledge_rules(owner,revision,connection_id,model,grant_version,policy_revision)
                     SELECT id,'prior','custom','current-model','grant',model_policy_revision FROM users WHERE id='owner';
                   INSERT INTO knowledge_initializations(owner,first_revision,total) VALUES ('owner','prior',1);
                   INSERT INTO personal_knowledge(owner,key,payload) VALUES ('owner','old',
                     '{"statement":"Observation","evidence":[{"source":"item","id":"old","item":"old",
                       "stance":"support","excerpt":"Original passage"}]}');"#,
            )
            .execute(&mut *tx)
            .await
            .unwrap();
            tx.commit().await.unwrap();
            let mut tx = pool.begin().await.unwrap();
            sqlx::raw_sql(PLAN[14].sql).execute(&mut *tx).await.unwrap();
            let valid: bool = sqlx::query_scalar(
                r#"SELECT EXISTS (
                     SELECT FROM knowledge_rules r
                     JOIN knowledge_initializations h ON h.owner=r.owner AND h.first_revision=r.revision
                     JOIN attributed_knowledge k ON k.owner=r.owner
                     WHERE r.owner='owner' AND r.revision='prior' AND h.total=1
                       AND k.payload='{"statement":"Observation","mode":"unknown","evidence":[
                         {"source":"item","id":"old","item":"old","mode":"unknown",
                          "stance":"support","excerpt":"Original passage"}]}'::jsonb
                   ) AND NOT EXISTS (SELECT FROM knowledge_jobs WHERE owner='owner')
                     AND NOT EXISTS (SELECT FROM usage_ledger WHERE payer='owner')"#,
            )
            .fetch_one(&mut *tx)
            .await
            .unwrap();
            assert!(valid);
            tx.rollback().await.unwrap();
        }).await;
    }

    #[tokio::test]
    #[ignore = "Requires an isolated *_test database"]
    async fn personal_library_upgrade_preserves_sources_without_expanding_consent() {
        support::isolated(|pool| async move {
            let mut tx = pool.begin().await.unwrap();
            for step in &PLAN[..16] {
                sqlx::raw_sql(step.sql).execute(&mut *tx).await.unwrap();
            }
            sqlx::raw_sql(
                "INSERT INTO users(id,name) VALUES ('a','Alice'),('b','Bob');
                 INSERT INTO knowledge_rules(owner,connection_id,model,grant_version,policy_revision)
                    SELECT id,'demo','demo','v',0 FROM users;
                 INSERT INTO experiences(id,owner,space,title,summary,conditions,outcome,origin,fingerprint)
                    VALUES ('original','a','personal','T','same','','success','manual','1'),
                           ('copy','a','old','T','same','','success','mcp','1'),
                           ('linked','a','linked','T','same','','success','mcp','1'),
                           ('conflict','a','other','T','different','','success','mcp','1'),
                           ('unique','a','old','T','unique','','success','mcp','2'),
                           ('unrelated','b','personal','T','same','','success','manual','1');
                 INSERT INTO experience_events VALUES ('a','old','c','event','sig','copy');
                 INSERT INTO automation_projects(id,owner,name) VALUES ('p','a','Project');
                 INSERT INTO automation_sources(id,owner,project_id,kind,experience_id)
                    VALUES ('s','a','p','experience','linked');
                 INSERT INTO auth_tokens(id,owner_id,digest,name,space,scopes) VALUES
                    ('old','a','1','old','old','{experience:write}'),
                    ('reader','a','2','read','personal','{experience:read}'),
                    ('public','a','3','public','personal','{read}'),
                    ('other','b','4','reader','personal','{experience:read}');
                 INSERT INTO mcp_clients VALUES ('client','Agent','{}',true,now()+interval '1 hour');
                 INSERT INTO mcp_grants(id,client_id,owner_id,resource,scopes,access_hash,access_expires,expires_at)
                    VALUES ('grant','client','a','mcp','{experience:read}','h',now(),now());
                 INSERT INTO mcp_used_refresh VALUES ('receipt','grant');
                 INSERT INTO mcp_codes VALUES ('code','client','a','mcp','uri','pkce','old','{experience:read}',now());
                 INSERT INTO auth_sessions VALUES ('session','a',now());
                 INSERT INTO mcp_consent(request_hash,browser_hash,session_hash,client_id,resource,redirect_uri,challenge,scopes,expires_at)
                    VALUES ('request','browser','session','client','mcp','uri','pkce','{experience:read}',now());",
            ).execute(&mut *tx).await.unwrap();
            sqlx::raw_sql(PLAN[16].sql).execute(&mut *tx).await.unwrap();
            let valid: bool = sqlx::query_scalar(
                "SELECT (SELECT array_agg(id ORDER BY id) FROM experiences WHERE owner='a' AND space='personal')
                       = ARRAY['conflict','linked','original','unique']
                    AND (SELECT fingerprint='1' FROM experiences WHERE id='original')
                    AND (SELECT experience='original' FROM experience_events WHERE event_hash='event')
                    AND (SELECT experience_id='linked' FROM automation_sources WHERE id='s')
                    AND (SELECT array_agg(id ORDER BY id) FROM auth_tokens) = ARRAY['other','public']
                    AND NOT EXISTS (SELECT FROM mcp_grants)
                    AND NOT EXISTS (SELECT FROM mcp_used_refresh)
                    AND NOT EXISTS (SELECT FROM mcp_codes)
                    AND NOT EXISTS (SELECT FROM mcp_consent)
                    AND (SELECT array_agg(owner) FROM knowledge_rules)=ARRAY['b']
                    AND (SELECT array_agg(owner) FROM knowledge_jobs)=ARRAY['b']
                    AND (SELECT model_policy_revision=1 FROM users WHERE id='a')
                    AND (SELECT model_policy_revision=0 FROM users WHERE id='b')",
            ).fetch_one(&mut *tx).await.unwrap();
            assert!(valid);
            tx.rollback().await.unwrap();
        }).await;
    }

    #[tokio::test]
    #[ignore = "Requires an isolated *_test database"]
    async fn personal_upgrade_never_infers_unlimited_from_prior_grants() {
        support::isolated(|pool| async move {
            let mut tx = pool.begin().await.unwrap();
            for step in &PLAN[..15] {
                sqlx::raw_sql(step.sql).execute(&mut *tx).await.unwrap();
            }
            sqlx::raw_sql(
                "INSERT INTO users(id,name) VALUES ('owner','Owner');
                 INSERT INTO auth_connections(owner_id,id,provider,name,encrypted,monthly_limit) VALUES
                    ('owner','openrouter','openrouter','OAuth','oauth',NULL),
                    ('owner','other','openrouter','Manual','manual',15.75);
                 INSERT INTO personal_token_settings(owner,monthly_limit,enabled) VALUES ('owner',42000,false);
                 INSERT INTO automation_projects(id,owner,name) VALUES ('project','owner','Project');
                 INSERT INTO automation_rules(id,owner,project_id,action,model,connection_id,grant_version,
                        monthly_limit,time_zone,expires_at)
                    VALUES ('rule','owner','project','post','test','demo','version',0,'UTC',now());",
            )
            .execute(&mut *tx)
            .await
            .unwrap();
            sqlx::raw_sql(PLAN[15].sql).execute(&mut *tx).await.unwrap();
            let unchanged: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT FROM auth_connections WHERE id='openrouter' AND NOT monthly_unlimited AND monthly_limit IS NULL)
                    AND EXISTS(SELECT FROM auth_connections WHERE id='other' AND NOT monthly_unlimited AND monthly_limit=15.75)
                    AND EXISTS(SELECT FROM personal_token_settings WHERE NOT enabled AND NOT monthly_unlimited AND monthly_limit=42000)
                    AND EXISTS(SELECT FROM automation_rules WHERE NOT monthly_unlimited AND monthly_limit=0)"
            ).fetch_one(&mut *tx).await.unwrap();
            assert!(unchanged);
            for invalid in [
                "UPDATE auth_connections SET monthly_unlimited=true WHERE id='openrouter'",
                "UPDATE auth_connections SET monthly_limit=NULL WHERE id='other'",
                "UPDATE personal_token_settings SET monthly_limit=NULL",
                "UPDATE automation_rules SET monthly_unlimited=true",
            ] {
                sqlx::query("SAVEPOINT invalid").execute(&mut *tx).await.unwrap();
                let error = sqlx::query(invalid).execute(&mut *tx).await.unwrap_err();
                assert!(error.as_database_error().unwrap().is_check_violation());
                sqlx::query("ROLLBACK TO invalid").execute(&mut *tx).await.unwrap();
            }
            tx.rollback().await.unwrap();
        }).await;
    }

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
