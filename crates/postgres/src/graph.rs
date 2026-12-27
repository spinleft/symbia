//! One bounded neighborhood. Public excerpts always come from a live source.
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool};
use std::collections::HashMap;
use symbia_contracts::{Problem, Result};

const PAGE: i64 = 40;
const CLAIMS: &str = r#"
SELECT jsonb_build_object('id',c.id,'sourceRef',s.id,'sourceVersion',s.version,
 'sourceId',s.source_id,'sourceKind',s.kind,'item',s.item,'author',s.author,'title',
 coalesce(i.title,p.entry->>'title',''),'body',c.body,'kind',c.kind,'status',c.status,'conditions',c.conditions,
 'excerpt',c.excerpt,'version',c.version,'correction',coalesce(f.features->>'correction',''),
 'proposition',CASE WHEN c.kind IN ('method','observation','report')
                      AND jsonb_typeof(f.features->'proposition')='string' THEN f.features->>'proposition' END,
 'concepts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',k.id,'name',k.name,'label',m.label)
 ORDER BY k.name,k.id) FROM mentions m JOIN concepts k ON m.concept=k.id WHERE m.claim=c.id),'[]'))
FROM live_claims c JOIN source_refs s ON s.id=c.source_ref
LEFT JOIN search_fragments f ON f.claim=c.id AND f.source_ref=s.id AND f.generation=s.generation
LEFT JOIN items i ON i.id=s.item LEFT JOIN practices p ON p.id=s.practice_id
CROSS JOIN LATERAL (SELECT btrim(f.features->>'proposition',E' \t\r\n') AS statement) t
WHERE ($1::text IS NULL OR s.item=$1 OR s.source_id=$1 OR c.id=$1 OR
    c.id IN (SELECT claim FROM mentions WHERE concept=$1))
 AND (NOT $5 OR (s.kind='item' AND ($1 IS NULL OR s.item=$1) AND f.strategy=2))
 AND ($4::text IS NULL OR (
    -- Only the community list requires a formal statement. Keep all live
    -- material available for graph review and for tracing evidence.
    s.kind='item' AND i.status='published' AND i.version=s.version AND i.author=s.author
    AND c.kind IN ('method','observation','report')
    AND btrim(c.excerpt,E' \t\r\n')<>'' AND strpos(i.body,c.excerpt)>0
    AND coalesce(f.features->>'correction','')=''
    AND jsonb_typeof(f.features->'proposition')='string'
    AND length(t.statement) BETWEEN 1 AND 240 AND t.statement !~ E'[\r\n]|[?？]$'
    AND t.statement IS NOT JSON OBJECT AND t.statement IS NOT JSON ARRAY
    AND ($4='' OR strpos(lower(t.statement),lower($4))>0
        OR strpos(lower(i.title),lower($4))>0
        OR strpos(lower(c.excerpt),lower($4))>0 OR strpos(lower(c.conditions),lower($4))>0)
    -- Match the completed article parts and receipts in item_reading.sql.
    AND (NOT $5 OR (
        SELECT bool_and(g.status='done' AND u.id IS NOT NULL)
        FROM graph_jobs g LEFT JOIN usage_ledger u ON u.id=g.debit AND u.event=g.id
          AND u.provider='gateway' AND u.payer='official' AND u.purpose='maintenance' AND u.run_status='succeeded'
        WHERE g.source_ref=s.id AND g.generation=s.generation AND g.status<>'obsolete'
          AND g.stage IN ('extract','reassess','backfill')
          AND (g.strategy=2 OR g.status IN ('pending','running'))
    ))))
ORDER BY CASE WHEN $5 AND $4 IS NULL THEN f.position END,c.created_at DESC,c.id LIMIT $2 OFFSET $3
"#;
const RELATIONS: &str = r#"
SELECT jsonb_build_object('id',r.id,'leftClaim',r.left_claim,'rightClaim',r.right_claim,
 'leftItem',l.item,'rightItem',h.item,'leftTitle',coalesce(i.title,cl.body),
 'rightTitle',coalesce(j.title,cr.body),'kind',r.kind,'reason',r.reason,
 'leftExcerpt',CASE WHEN $4 THEN cl.excerpt END,'rightExcerpt',CASE WHEN $4 THEN cr.excerpt END,
 'leftPoint',CASE WHEN $4 THEN coalesce(nullif(fl.features->>'proposition',''),cl.body) END,
 'rightPoint',CASE WHEN $4 THEN coalesce(nullif(fr.features->>'proposition',''),cr.body) END,
 'conditions',r.conditions,'uncertainty',r.uncertainty,'disputed',
 r.disputed OR r.kind='conflicts' OR cl.status IS NOT DISTINCT FROM 'disputed'
 OR cr.status IS NOT DISTINCT FROM 'disputed' OR EXISTS(
    SELECT 1 FROM evidence e WHERE e.item IN(l.item,h.item) AND (e.claim_id IS NULL OR e.claim_id IN (cl.id,cr.id)) AND e.outcome IN ('failure','challenge')) OR EXISTS(
    SELECT 1 FROM practice_links pl JOIN practices pr ON pl.practice=pr.id
    WHERE pl.item IN(l.item,h.item) AND (pl.claim_id IS NULL OR pl.claim_id IN(cl.id,cr.id)) AND NOT pr.withdrawn AND pr.entry->>'outcome'='failure'))
FROM live_relations r JOIN claims cl ON cl.id=r.left_claim JOIN claims cr ON cr.id=r.right_claim
LEFT JOIN search_fragments fl ON $4 AND fl.claim=cl.id AND fl.generation=cl.generation
LEFT JOIN search_fragments fr ON $4 AND fr.claim=cr.id AND fr.generation=cr.generation
JOIN source_refs l ON l.id=cl.source_ref JOIN source_refs h ON h.id=cr.source_ref
LEFT JOIN items i ON i.id=l.item LEFT JOIN items j ON j.id=h.item
WHERE (r.left_claim=ANY($1) OR r.right_claim=ANY($1)) AND ($2::text IS NULL OR r.kind=$2)
 AND ($3='both' OR ($3='in' AND r.right_claim=ANY($1)) OR ($3='out' AND r.left_claim=ANY($1)))
 AND (NOT $4 OR (
    l.kind='item' AND h.kind='item' AND l.item<>h.item
    AND i.status='published' AND j.status='published'
    AND EXISTS (
      SELECT FROM graph_jobs g JOIN usage_ledger u ON u.id=g.debit AND u.event=g.id
      WHERE g.source_ref=CASE WHEN r.left_claim=ANY($1) THEN h.id ELSE l.id END
        AND g.generation=CASE WHEN r.left_claim=ANY($1) THEN h.generation ELSE l.generation END
        AND g.strategy=2 AND g.stage IN ('extract','reassess','backfill') AND g.status='done'
        AND u.payer='official' AND u.purpose='maintenance'
        AND u.provider='gateway' AND u.run_status='succeeded')))
ORDER BY r.created_at DESC,r.id LIMIT 160
"#;
async fn neighborhood(
    db: &mut PgConnection,
    center: Option<&str>,
    offset: i64,
    kind: Option<&str>,
    direction: &str,
    browse_query: Option<&str>,
    article_only: bool,
) -> Result<Value> {
    let mut claims = sqlx::query_scalar::<_, Value>(CLAIMS)
        .bind(center)
        .bind(PAGE + 1)
        .bind(offset)
        .bind(browse_query)
        .bind(article_only)
        .fetch_all(&mut *db)
        .await?;
    let more = claims.len() > PAGE as usize;
    claims.truncate(PAGE as usize);
    let ids = claims
        .iter()
        .filter_map(|c| c["id"].as_str())
        .collect::<Vec<_>>();
    let concepts = sqlx::query_scalar::<_, Value>(
        r#"SELECT to_jsonb(k) FROM concepts k
 WHERE k.id IN (SELECT concept FROM mentions WHERE claim=ANY($1)) ORDER BY k.name,k.id"#,
    )
    .bind(&ids)
    .fetch_all(&mut *db)
    .await?;
    let relations = sqlx::query_scalar::<_, Value>(RELATIONS)
        .bind(&ids)
        .bind(kind)
        .bind(direction)
        .bind(article_only)
        .fetch_all(&mut *db)
        .await?;
    Ok(
        json!({"claims":claims,"concepts":concepts,"relations":relations,"nextCursor":more.then_some(offset+PAGE)}),
    )
}
pub async fn query(pool: &PgPool, params: &HashMap<String, String>) -> Result<Value> {
    symbia_contracts::route("get", "/graph", params)?;
    let get = |k: &str| params.get(k).map(String::as_str).filter(|s| !s.is_empty());
    let direction = get("direction").unwrap_or("both");
    if !matches!(direction, "in" | "out" | "both")
        || params.values().any(|v| v.len() > 180 || v.contains('\0'))
    {
        return Err(Problem::invalid());
    }
    let offset = get("cursor")
        .unwrap_or("0")
        .parse::<u32>()
        .map_err(|_| Problem::invalid())?;
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let result = neighborhood(
        &mut tx,
        get("center"),
        offset.into(),
        get("kind"),
        direction,
        None,
        false,
    )
    .await?;
    tx.commit().await?;
    Ok(result)
}

/// Search the browsable subset before pagination, sharing graph visibility,
/// source revisions and relationship checks with the public graph reader.
pub async fn browse(pool: &PgPool, query: &str, cursor: u32, live_analysis: bool) -> Result<Value> {
    if query.chars().count() > 240 || query.contains('\0') {
        return Err(Problem::invalid());
    }
    let mut tx = crate::public::snapshot(pool).await?;
    let page = neighborhood(
        &mut tx,
        None,
        cursor.into(),
        None,
        "both",
        Some(query.trim()),
        live_analysis,
    )
    .await?;
    tx.commit().await?;
    Ok(page)
}

pub async fn detail(db: &mut PgConnection, id: &str, after: Option<&str>) -> Result<Value> {
    detail_with_analysis(db, id, after, None).await
}

pub(crate) async fn detail_with_analysis(
    db: &mut PgConnection,
    id: &str,
    after: Option<&str>,
    reading: Option<&Value>,
) -> Result<Value> {
    // A post may cite the same source for both purposes. Include both
    // columns in the cursor and never paginate by the number of AI edges.
    let (purpose, child) = match after {
        None => ("", ""),
        Some(value) => value
            .split_once(':')
            .filter(|(p, id)| {
                matches!(*p, "evidence" | "reading") && !id.is_empty() && id.len() <= 160
            })
            .ok_or_else(Problem::invalid)?,
    };
    let links=sqlx::query_scalar::<_,Value>(r#"
 SELECT jsonb_build_object('target',t.id,'title',CASE WHEN l.state='withdrawn' THEN '' ELSE t.title END,
 'version',l.target_version,'currentVersion',t.version,'purpose',l.purpose,
 'status',l.state,'note',l.note)
 FROM link_status l JOIN items t ON t.id=l.target JOIN items i ON i.id=l.item AND i.version=l.version
 WHERE l.item=$1 ORDER BY l.target,l.purpose"#).bind(id).fetch_all(&mut *db).await?;
    let mut backlinks=sqlx::query_scalar::<_,Value>(r#"
 SELECT jsonb_build_object('target',i.id,'title',i.title,'version',l.version,'currentVersion',i.version,
 'purpose',l.purpose,'status',l.state,'note',l.note)
 FROM link_status l JOIN items i ON i.id=l.item AND i.version=l.version
 WHERE l.target=$1 AND i.status NOT IN ('withdrawn','draft')
 AND (l.item,l.purpose)>($2,$3)
 ORDER BY l.item,l.purpose LIMIT $4"#).bind(id).bind(child).bind(purpose).bind(PAGE+1).fetch_all(&mut *db).await?;
    let more = backlinks.len() > PAGE as usize;
    backlinks.truncate(PAGE as usize);
    let next = backlinks.last().filter(|_| more).and_then(|last| {
        Some(format!(
            "{}:{}",
            last["purpose"].as_str()?,
            last["target"].as_str()?
        ))
    });
    let graph = if reading.is_some_and(|r| r["status"] != "done") {
        json!({"claims":[],"concepts":[],"relations":[],"nextCursor":null})
    } else {
        neighborhood(db, Some(id), 0, None, "both", None, reading.is_some()).await?
    };
    Ok(json!({"links":links,"backlinks":backlinks,"nextBacklinkCursor":next,"graph":graph}))
}
