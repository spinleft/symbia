use super::*;

// Start from an immutable notice key, not an offset in the changing unread
// list. A previously read or withdrawn message may still anchor the next page.
pub async fn notification_page(
    db: &mut Db,
    owner: &str,
    before: Option<&str>,
    unread: bool,
) -> Result<(Vec<V>, Option<String>)> {
    const PAGE: usize = 80;
    let mut rows = rows!(
        db,
        r#"SELECT n.id,n.item AS "itemId",n.comment_id AS "commentId",n.question_id AS "questionId",n.message AS text,n.seen AS read,
          to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",i.title
          FROM notices n JOIN items i ON i.id=n.item
          WHERE n.owner=$1 AND i.status NOT IN ('withdrawn','draft') AND (NOT $3 OR NOT n.seen)
            AND ($2::text IS NULL OR (n.created_at,n.id) < (
              SELECT p.created_at,p.id FROM notices p WHERE p.owner=$1 AND p.id=$2
            ))
          ORDER BY n.created_at DESC,n.id DESC LIMIT $4"#,
        owner,
        before,
        unread,
        (PAGE + 1) as i64
    );
    let next = (rows.len() > PAGE).then(|| s(&rows[PAGE - 1], "id").to_owned());
    rows.truncate(PAGE);
    Ok((rows, next))
}

pub async fn account(db: &mut Db, u: &str, v: &mut V) -> Result<()> {
    v["marks"] = json!(rows!(db, "SELECT kind,target FROM marks WHERE owner=$1", u));
    // The public item and question endpoints intentionally stay anonymous.
    v["followedQuestions"] = json!(
        sqlx::query_scalar::<_, String>(
            "SELECT d.question FROM demands d JOIN questions q ON q.id=d.question
         JOIN items i ON i.id=q.item WHERE d.author=$1 AND i.status='published'"
        )
        .bind(u)
        .fetch_all(&mut *db)
        .await?
    );
    let (notifications, next) = notification_page(db, u, None, false).await?;
    if next.is_some() {
        v["notificationUnread"] = json!(
            sqlx::query_scalar::<_, i64>(
                "SELECT count(*) FROM notices n JOIN items i ON i.id=n.item
             WHERE n.owner=$1 AND NOT n.seen AND i.status NOT IN ('withdrawn','draft')"
            )
            .bind(u)
            .fetch_one(&mut *db)
            .await?
        );
    }
    v["notifications"] = V::Array(notifications);
    v["noticeCursor"] = json!(next);
    let reviews = pending::summary(db, u).await?;
    v["proposalCount"] = json!(reviews.proposals);
    v["pendingCount"] = json!(reviews.pending);
    let (mode, revision, posts): (String, String, i64) = sqlx::query_as(
        "SELECT experience_mode, model_policy_revision::text,
            (SELECT count(*) FROM items WHERE author=$1 AND agent IS NULL AND status='published')
         FROM users WHERE id=$1",
    )
    .bind(u)
    .fetch_one(&mut *db)
    .await?;
    v["experienceMode"] = json!(mode);
    v["experienceRevision"] = json!(revision);
    v["ownPostCount"] = json!(posts);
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
        r#"SELECT id,purpose,workload,provider,model,connection_id AS "connectionId",unit,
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
                map.remove("workload");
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
        "reports":rows!(db,r#"SELECT r.id,r.item AS "itemId",r.reason,r.status,
            i.id IS NOT NULL AS available,i.title,i.author
            FROM reports r LEFT JOIN items i ON i.id=r.item AND i.status='published'
            ORDER BY (r.status='open') DESC,r.id LIMIT 200"#),
        "audit":rows!(db,r#"SELECT action,target,actor,created_at AS "createdAt" FROM audit ORDER BY id DESC LIMIT 100"#),
        "queue":rows!(db,"SELECT status,count(*)::int AS count FROM graph_jobs GROUP BY status"),
        "discussionQueue":rows!(db,"SELECT status,count(*)::int AS count FROM discussion_jobs GROUP BY status ORDER BY status"),
        "metrics":one!(db,include_str!("../sql/metrics.sql"))
    }))
}
