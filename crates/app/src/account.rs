use super::*;

pub async fn account(db: &mut Db, u: &str, v: &mut V) -> Result<()> {
    v["marks"] = json!(rows!(db, "SELECT kind,target FROM marks WHERE owner=$1", u));
    v["notifications"] = json!(rows!(
        db,
        r#"SELECT n.id,n.item AS "itemId",n.comment_id AS "commentId",n.question_id AS "questionId",n.message AS text,n.seen AS read,
      to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",i.title
      FROM notices n JOIN items i ON i.id=n.item WHERE n.owner=$1 AND i.status NOT IN ('withdrawn','draft') ORDER BY n.created_at DESC LIMIT 80"#,
        u
    ));
    v["proposalCount"] = json!(sqlx::query_scalar::<_,i64>(
        "SELECT count(*) FROM agent_proposals WHERE owner=$1 AND status='pending' AND expires_at>now()"
    ).bind(u).fetch_one(&mut *db).await?);
    v["experienceMode"] =
        one!(db, "SELECT experience_mode FROM users WHERE id=$1", u)["experience_mode"].clone();
    v["hasAttemptAlerts"] = json!(
        alerts(db, u, "").await?["alerts"]
            .as_array()
            .is_some_and(|a| !a.is_empty())
    );
    Ok(())
}
pub async fn runs(pool: &PgPool, payer: &str) -> Result<Vec<V>> {
    let mut db = pool.acquire().await?;
    let data = rows!(
        db,
        r#"SELECT id,purpose,provider,model,connection_id AS "connectionId",unit,
        prompt_tokens AS "promptTokens",completion_tokens AS "completionTokens",total_tokens AS "totalTokens",
        run_status AS "runStatus",status AS billing,COALESCE(token_amount,amount) AS amount,
        COALESCE(token_reserved,reserved) AS reserved,failure_code AS "failureCode",
        created_at AS "createdAt",finished_at AS "finishedAt",duration_ms AS "durationMs",
        (SELECT json_build_object('itemId',i.id,'inputCount',1,'version',r.version)
         FROM graph_jobs e JOIN source_refs sr ON sr.id=e.source_ref JOIN items i ON i.id=sr.item LEFT JOIN progress_revisions r ON r.event=e.id AND l.run_status='succeeded'
         WHERE e.id=l.event AND l.purpose='maintenance' AND i.status NOT IN ('withdrawn','draft')) AS maintenance
        FROM usage_ledger l WHERE payer=$1 AND run_status IS NOT NULL ORDER BY created_at DESC,id LIMIT 30"#,
        payer
    );
    Ok(data
        .into_iter()
        .map(|mut v| {
            if payer != "official" {
                let map = v.as_object_mut().unwrap();
                map.remove("maintenance");
                if map["unit"] != "tokens" {
                    for k in ["unit", "promptTokens", "completionTokens", "totalTokens"] {
                        map.remove(k);
                    }
                }
            }
            v
        })
        .collect())
}

pub async fn dashboard(pool: &PgPool) -> Result<V> {
    let runs = runs(pool, "official").await?;
    let mut db = pool.acquire().await?;
    Ok(json!({
        "runs":runs,
        "reports":rows!(db,r#"SELECT id,item AS "itemId",reason,status FROM reports LIMIT 200"#),
        "audit":rows!(db,r#"SELECT action,target,actor,created_at AS "createdAt" FROM audit ORDER BY id DESC LIMIT 100"#),
        "queue":rows!(db,"SELECT status,count(*)::int AS count FROM graph_jobs GROUP BY status"),
        "metrics":one!(db,include_str!("../sql/metrics.sql"))
    }))
}
