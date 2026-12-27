//! The two private review queues share one slot format and visibility rule.
use super::*;
pub use symbia_images::Destination::{Automation, Proposal};

const PENDING: &str = "SELECT 'proposal/'||id||'/'||revision AS slot, true AS proposal
    FROM agent_proposals WHERE owner=$1 AND status='pending' AND expires_at>now()
    UNION ALL SELECT 'draft/'||id||'/'||revision, false
    FROM automation_drafts WHERE owner=$1 AND status='pending'";

pub struct Summary {
    pub proposals: i64,
    pub drafts: i64,
    pub pending: i64,
    pub later: Vec<String>,
}

// Keep the original per-queue totals, including postponed reviews. Only a
// deferral for this owner and this exact revision hides a pending review.
pub async fn summary(db: &mut Db, owner: &str) -> Result<Summary> {
    let (proposals, drafts, pending, later) = sqlx::query_as(&format!(
        "SELECT count(*) FILTER (WHERE p.proposal), count(*) FILTER (WHERE NOT p.proposal),
            count(*) FILTER (WHERE d.slot IS NULL),
            COALESCE(array_agg(d.slot ORDER BY d.slot) FILTER (WHERE d.slot IS NOT NULL), ARRAY[]::text[])
         FROM ({PENDING}) p LEFT JOIN deferred_reviews d ON d.owner=$1 AND d.slot=p.slot"
    ))
    .bind(owner)
    .fetch_one(db)
    .await?;
    Ok(Summary {
        proposals,
        drafts,
        pending,
        later,
    })
}

pub async fn defer(pool: &PgPool, owner: &str, slot: &str) -> Result<()> {
    if slot.is_empty() {
        sqlx::query("DELETE FROM deferred_reviews WHERE owner=$1")
            .bind(owner)
            .execute(pool)
            .await?;
    } else {
        let result = sqlx::query(&format!(
            "INSERT INTO deferred_reviews(owner,slot)
            SELECT $1,slot FROM ({PENDING}) available WHERE slot=$2
            ON CONFLICT(owner,slot) DO UPDATE SET slot=excluded.slot"
        ))
        .bind(owner)
        .bind(slot)
        .execute(pool)
        .await?;
        check(result.rows_affected() == 1, 409, "Draft changed")?;
    }
    Ok(())
}

// Check after locking the source, so even an approval page left open in a
// different tab cannot accidentally publish an older, superseded draft.
pub async fn ensure_review_ready(db: &mut Db, owner: &str, slot: &str) -> Result<()> {
    let editing: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT FROM composer_drafts WHERE owner=$1 AND slot=$2)")
            .bind(owner)
            .bind(slot)
            .fetch_one(&mut *db)
            .await?;
    check(
        !editing,
        409,
        "Save or discard the working copy before review",
    )
}

pub async fn image(pool: &PgPool, owner: &str, id: &str) -> Result<Vec<u8>> {
    sqlx::query_scalar(
        "SELECT i.data FROM pending_images i WHERE i.id=$1 AND (
           EXISTS(SELECT FROM automation_drafts d WHERE d.id=i.draft_id AND d.owner=$2
                  AND d.status='pending' AND d.action='post')
           OR EXISTS(SELECT FROM agent_proposals p WHERE p.id=i.proposal_id AND p.owner=$2
                  AND p.status='pending' AND p.target->>'action'='article'
                  AND p.expires_at>clock_timestamp()))",
    )
    .bind(id)
    .bind(owner)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| Problem::new(404, "Image unavailable"))
}

pub async fn review_images(
    db: &mut Db,
    destination: symbia_images::Destination<'_>,
    post: bool,
    current: &V,
    data: &V,
) -> Result<V> {
    let attached = current.as_array().is_some_and(|images| !images.is_empty());
    let images = data.get("images");
    check(
        (images.is_none() || (post && data["action"] == "edit"))
            && (data.get("confirmImages").is_none() || (post && data["action"] == "approve")),
        400,
        "Images can only be edited on a post draft",
    )?;
    // A client that does not display images must neither discard them in an
    // edit nor silently publish them as part of an otherwise text-only draft.
    if attached {
        check(
            match s(data, "action") {
                "edit" => images.is_some(),
                "approve" => data["confirmImages"] == true,
                "ignore" => true,
                _ => false,
            },
            400,
            "Review the attached images first",
        )?;
    }
    if let Some(images) = images {
        for image in images.as_array().into_iter().flatten() {
            safe_summary(&image["caption"])?;
        }
        return symbia_images::replace(db, destination, current, images).await;
    }
    Ok(current.clone())
}

pub async fn verify_links(db: &mut Db, links: &V) -> Result<()> {
    if let Some(links) = links.as_array().filter(|a| !a.is_empty()) {
        let mut seen = HashSet::new();
        for link in links {
            check(
                seen.insert((s(link, "target"), s(link, "purpose"))),
                400,
                "Duplicate reference",
            )?;
        }
        let valid: bool = sqlx::query_scalar(
            "SELECT NOT EXISTS(
                SELECT FROM jsonb_to_recordset($1) AS l(target text, version int, purpose text)
                LEFT JOIN items i ON i.id=l.target AND i.version=l.version AND i.status='published'
                WHERE i.id IS NULL OR (l.purpose='evidence' AND NOT evidence_current(i.id,i.version)))"
        ).bind(json!(links)).fetch_one(&mut *db).await?;
        check(valid, 409, "A cited source changed. Review the references.")?;
    }
    Ok(())
}
