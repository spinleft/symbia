//! One private working copy per account, editor target and source revision.
use super::*;
use axum::extract::Query;
use tokio::sync::Semaphore;

static TRANSFERS: Semaphore = Semaphore::const_new(3);

const PENDING: &str = "SELECT 'proposal/'||id||'/'||revision AS slot FROM agent_proposals
    WHERE owner=$1 AND status='pending' AND expires_at>now()
    UNION ALL SELECT 'draft/'||id||'/'||revision FROM automation_drafts WHERE owner=$1 AND status='pending'";

pub(super) async fn deferred(pool: &PgPool, owner: &str) -> Result<Vec<String>> {
    Ok(sqlx::query_scalar(&format!(
        "SELECT slot FROM deferred_reviews WHERE owner=$1 AND slot IN ({PENDING})"
    ))
    .bind(owner)
    .fetch_all(pool)
    .await?)
}

pub(super) async fn defer(State(site): State<Site>, req: Request) -> Result<Response> {
    let member = home_insights::account(&site, req.headers()).await?;
    let owner = &member.user.id;
    let bytes = axum::body::to_bytes(req.into_body(), 1024)
        .await
        .map_err(|_| Problem::invalid())?;
    let Target { slot } = serde_json::from_slice(&bytes).map_err(|_| Problem::invalid())?;
    if slot.is_empty() {
        sqlx::query("DELETE FROM deferred_reviews WHERE owner=$1")
            .bind(owner)
            .execute(&site.pool)
            .await?;
    } else {
        let result = sqlx::query(&format!(
            "INSERT INTO deferred_reviews(owner,slot)
            SELECT $1,slot FROM ({PENDING}) available WHERE slot=$2
            ON CONFLICT(owner,slot) DO UPDATE SET slot=excluded.slot"
        ))
        .bind(owner)
        .bind(slot)
        .execute(&site.pool)
        .await?;
        check(result.rows_affected() == 1, 409, "Draft changed")?;
    }
    Ok(Json(json!({"ok":true})).into_response())
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Target {
    slot: String,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    revision: Option<String>,
    snapshot: Value,
    // Omitted when typing in a draft with unchanged images.
    images: Option<Vec<String>>,
}

fn valid_slot(slot: &str) -> bool {
    if slot == "new" {
        return true;
    }
    let Some(key) = ["post:", "pending:proposal/", "pending:draft/"]
        .iter()
        .find_map(|prefix| slot.strip_prefix(prefix))
    else {
        return false;
    };
    key.split_once('/').is_some_and(|(id, version)| {
        !id.is_empty()
            && id.len() <= 160
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            && version
                .parse::<i32>()
                .is_ok_and(|v| v > 0 && v.to_string() == version)
    })
}

fn validate(change: &Change) -> Result<()> {
    let data = &change.snapshot;
    if data.is_null() {
        return check(
            change.images.is_none() && change.revision.is_some(),
            400,
            "Invalid discard",
        );
    }
    check(
        data["title"]
            .as_str()
            .is_some_and(|s| s.chars().count() <= 180)
            && data["doc"]["type"] == "doc"
            && data["items"].as_array().is_some_and(|items| {
                items.len() <= 100
                    && items.iter().all(|id| {
                        id.as_str()
                            .is_some_and(|id| !id.is_empty() && id.len() <= 160)
                    })
            })
            && data.to_string().len() <= 1024 * 1024,
        422,
        "Invalid working copy",
    )?;
    if let Some(images) = &change.images {
        check(images.len() <= 5, 413, "Too many images")?;
        for image in images {
            let (mime, encoded) = image.split_once(',').ok_or_else(Problem::invalid)?;
            check(
                matches!(
                    mime,
                    "data:image/png;base64" | "data:image/jpeg;base64" | "data:image/webp;base64"
                ) && !encoded.is_empty()
                    && encoded.len() <= 8 * 1024 * 1024
                    && encoded
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=')),
                422,
                "Invalid private attachment",
            )?;
        }
    }
    Ok(())
}

// Serialize writes against the source's lifecycle trigger. A pending review
// may be edited, withdrawn or deleted while an upload is in progress.
async fn lock_source(tx: &mut sqlx::PgConnection, owner: &str, slot: &str) -> Result<()> {
    if slot == "new" {
        return Ok(());
    }
    let (kind, key) = slot.rsplit_once(':').ok_or_else(Problem::invalid)?;
    let (id, version) = key.rsplit_once('/').ok_or_else(Problem::invalid)?;
    let query = match kind {
        "post" => {
            "SELECT id FROM items WHERE author=$1 AND id=$2 AND version=$3 AND agent IS NULL AND status='published' FOR SHARE"
        }
        "pending" if id.starts_with("proposal/") => {
            "SELECT id FROM agent_proposals WHERE owner=$1 AND id=$2 AND revision=$3 AND status='pending' AND expires_at>now() FOR SHARE"
        }
        "pending" => {
            "SELECT id FROM automation_drafts WHERE owner=$1 AND id=$2 AND revision=$3 AND status='pending' FOR SHARE"
        }
        _ => return Err(Problem::invalid()),
    };
    let row = sqlx::query(query)
        .bind(owner)
        .bind(id.rsplit('/').next().unwrap_or_default())
        .bind(version.parse::<i32>().map_err(|_| Problem::invalid())?)
        .fetch_optional(tx)
        .await?;
    check(row.is_some(), 409, "Source changed")
}

async fn save(pool: &PgPool, owner: &str, slot: &str, change: Change) -> Result<Value> {
    validate(&change)?;
    let conflict = || Problem::new(409, "Working copy changed");
    if change.snapshot.is_null() {
        let n = sqlx::query(
            "DELETE FROM composer_drafts WHERE owner=$1 AND slot=$2 AND revision::text=$3",
        )
        .bind(owner)
        .bind(slot)
        .bind(change.revision)
        .execute(pool)
        .await?;
        // Updating an article or review already removed its old copy.
        if n.rows_affected() == 0
            && sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT FROM composer_drafts WHERE owner=$1 AND slot=$2)",
            )
            .bind(owner)
            .bind(slot)
            .fetch_one(pool)
            .await?
        {
            return Err(conflict());
        }
        return Ok(Value::Null);
    }
    let images = change.images.map(|v| json!(v));
    let mut tx = pool.begin().await?;
    lock_source(&mut tx, owner, slot).await?;
    // A stale editor must not recreate a working copy after another tab has
    // published or discarded it. INSERT and UPDATE have distinct preconditions.
    let revision: Option<String> = if let Some(previous) = change.revision {
        sqlx::query_scalar(
            "UPDATE composer_drafts SET snapshot=$3,images=coalesce($4,images),
            revision=gen_random_uuid(),updated_at=now() WHERE owner=$1 AND slot=$2
            AND revision::text=$5 RETURNING revision::text",
        )
        .bind(owner)
        .bind(slot)
        .bind(change.snapshot)
        .bind(images)
        .bind(previous)
        .fetch_optional(&mut *tx)
        .await?
    } else {
        sqlx::query_scalar("INSERT INTO composer_drafts(owner,slot,snapshot,images)
            VALUES($1,$2,$3,coalesce($4,'[]'::jsonb)) ON CONFLICT DO NOTHING RETURNING revision::text")
            .bind(owner).bind(slot).bind(change.snapshot).bind(images).fetch_optional(&mut *tx).await?
    };
    tx.commit().await?;
    Ok(json!({"revision":revision.ok_or_else(conflict)?}))
}

pub(super) async fn handle(
    State(site): State<Site>,
    Query(target): Query<Target>,
    req: Request,
) -> Result<Response> {
    let member = home_insights::account(&site, req.headers()).await?;
    let owner = &member.user.id;
    let slot = &target.slot;
    check(valid_slot(slot), 400, "Invalid working copy target")?;
    let _permit = TRANSFERS
        .try_acquire()
        .map_err(|_| Problem::new(429, "Busy"))?;
    let result = if req.method() == Method::POST {
        let bytes = tokio::time::timeout(
            Duration::from_secs(60),
            axum::body::to_bytes(req.into_body(), symbia_images::ITEM_REQUEST_LIMIT),
        )
        .await
        .map_err(|_| Problem::new(408, "Timeout"))?
        .map_err(|_| Problem::new(413, "Working copy too large"))?;
        let change = serde_json::from_slice(&bytes).map_err(|_| Problem::invalid())?;
        drop(bytes);
        save(&site.pool, owner, slot, change).await?
    } else {
        let mut copy:Value=sqlx::query_scalar(
            "SELECT jsonb_build_object('revision',revision,'snapshot',snapshot,'images',images)
            FROM composer_drafts WHERE owner=$1 AND slot=$2 AND
            (slot NOT LIKE 'pending:proposal/%' OR EXISTS(
                SELECT FROM agent_proposals p WHERE p.owner=$1 AND p.status='pending' AND p.expires_at>now()
                AND 'pending:proposal/'||p.id||'/'||p.revision=$2))",
        )
        .bind(owner)
        .bind(slot)
        .fetch_optional(&site.pool)
        .await?
        .unwrap_or(Value::Null);
        if let Some(items) = copy["snapshot"]["items"]
            .as_array()
            .filter(|a| !a.is_empty())
        {
            let ids = items.iter().filter_map(Value::as_str).collect::<Vec<_>>();
            let posts = home_collection::collected(&site.pool, &ids).await?;
            copy["collected"] = Value::Array(posts);
        }
        copy
    };
    Ok(([(header::CACHE_CONTROL, "private, no-store")], Json(result)).into_response())
}
