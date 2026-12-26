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
 'excerpt',c.excerpt,'version',c.version,'correction',coalesce((SELECT features->>'correction' FROM search_fragments WHERE claim=c.id),''),
 'concepts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',k.id,'name',k.name,'label',m.label)
 ORDER BY k.name,k.id) FROM mentions m JOIN concepts k ON m.concept=k.id WHERE m.claim=c.id),'[]'))
FROM live_claims c JOIN source_refs s ON s.id=c.source_ref
LEFT JOIN items i ON i.id=s.item LEFT JOIN practices p ON p.id=s.practice_id
WHERE ($1::text IS NULL OR s.item=$1 OR s.source_id=$1 OR c.id=$1 OR
    c.id IN (SELECT claim FROM mentions WHERE concept=$1))
ORDER BY c.created_at DESC,c.id LIMIT $2 OFFSET $3
"#;
const RELATIONS: &str = r#"
SELECT jsonb_build_object('id',r.id,'leftClaim',r.left_claim,'rightClaim',r.right_claim,
 'leftItem',l.item,'rightItem',h.item,'leftTitle',coalesce(i.title,cl.body),
 'rightTitle',coalesce(j.title,cr.body),'kind',r.kind,'reason',r.reason,
 'conditions',r.conditions,'uncertainty',r.uncertainty,'disputed',
 r.disputed OR r.kind='conflicts' OR cl.status IS NOT DISTINCT FROM 'disputed'
 OR cr.status IS NOT DISTINCT FROM 'disputed' OR EXISTS(
    SELECT 1 FROM evidence e WHERE e.item IN(l.item,h.item) AND (e.claim_id IS NULL OR e.claim_id IN (cl.id,cr.id)) AND e.outcome IN ('failure','challenge')) OR EXISTS(
    SELECT 1 FROM practice_links pl JOIN practices pr ON pl.practice=pr.id
    WHERE pl.item IN(l.item,h.item) AND (pl.claim_id IS NULL OR pl.claim_id IN(cl.id,cr.id)) AND NOT pr.withdrawn AND pr.entry->>'outcome'='failure'))
FROM live_relations r JOIN claims cl ON cl.id=r.left_claim JOIN claims cr ON cr.id=r.right_claim
JOIN source_refs l ON l.id=cl.source_ref JOIN source_refs h ON h.id=cr.source_ref
LEFT JOIN items i ON i.id=l.item LEFT JOIN items j ON j.id=h.item
WHERE (r.left_claim=ANY($1) OR r.right_claim=ANY($1)) AND ($2::text IS NULL OR r.kind=$2)
 AND ($3='both' OR ($3='in' AND r.right_claim=ANY($1)) OR ($3='out' AND r.left_claim=ANY($1)))
ORDER BY r.created_at DESC,r.id LIMIT 160
"#;
async fn neighborhood(
    db: &mut PgConnection,
    center: Option<&str>,
    offset: i64,
    kind: Option<&str>,
    direction: &str,
) -> Result<Value> {
    let mut claims = sqlx::query_scalar::<_, Value>(CLAIMS)
        .bind(center)
        .bind(PAGE + 1)
        .bind(offset)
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
    )
    .await?;
    tx.commit().await?;
    Ok(result)
}

pub async fn detail(db: &mut PgConnection, id: &str, after: Option<&str>) -> Result<Value> {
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
    let graph = neighborhood(db, Some(id), 0, None, "both").await?;
    Ok(json!({"links":links,"backlinks":backlinks,"nextBacklinkCursor":next,"graph":graph}))
}
