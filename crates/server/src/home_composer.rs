//! One private working copy per account, editor target and source revision.
use super::*;
use axum::extract::Query;
use tokio::sync::Semaphore;
use uuid::Uuid;

static TRANSFERS: Semaphore = Semaphore::const_new(3);
const MAX_STORED: i64 = 100;

// Share the same visibility check between the list and the full document.
// The cleanup trigger removes superseded copies, but an untouched proposal
// may pass its expiry time without a write.
const VISIBLE: &str = "
    d.owner=$1 AND (
      d.slot='new' OR d.slot LIKE 'new:%'
      OR (d.slot LIKE 'post:%' AND EXISTS (
        SELECT FROM items i WHERE i.id=split_part(substr(d.slot,6),'/',1)
          AND i.author=$1 AND i.status='published' AND i.agent IS NULL
          AND 'post:'||i.id||'/'||i.version=d.slot))
      OR (d.slot LIKE 'pending:proposal/%' AND EXISTS (
        SELECT FROM agent_proposals p WHERE p.id=split_part(d.slot,'/',2)
          AND p.owner=$1 AND p.status='pending' AND p.expires_at>now()
          AND 'pending:proposal/'||p.id||'/'||p.revision=d.slot))
      OR (d.slot LIKE 'pending:draft/%' AND EXISTS (
        SELECT FROM automation_drafts a WHERE a.id=split_part(d.slot,'/',2)
          AND a.owner=$1 AND a.status='pending'
          AND 'pending:draft/'||a.id||'/'||a.revision=d.slot))
    )";

pub(super) async fn drafts(State(site): State<Site>, req: Request) -> Result<Response> {
    let member = home_insights::account(&site, req.headers()).await?;
    let owner = &member.user.id;
    // Count photo nodes (including existing attachments) and the cover from
    // the document. Listing drafts never loads the large private upload array.
    let rows: Vec<Value> = sqlx::query_scalar(&format!(
        r#"SELECT jsonb_build_object(
             'slot',d.slot,'revision',d.revision,'title',d.snapshot->>'title',
             'updatedAt',d.updated_at,
             'imageCount',jsonb_array_length(jsonb_path_query_array(
               d.snapshot,'strict $.doc.** ? (@.type == "photo")'
             ))+CASE WHEN jsonb_typeof(d.snapshot->'cover')='object' THEN 1 ELSE 0 END)
           FROM composer_drafts d WHERE {VISIBLE}
           ORDER BY d.updated_at DESC,d.slot"#
    ))
    .bind(owner)
    .fetch_all(&site.pool)
    .await?;
    Ok((
        [(header::CACHE_CONTROL, "private, no-store")],
        Json(json!({"owner":owner,"maxStored":MAX_STORED,"drafts":rows})),
    )
        .into_response())
}

pub(super) async fn defer(State(site): State<Site>, req: Request) -> Result<Response> {
    let member = home_insights::account(&site, req.headers()).await?;
    let bytes = axum::body::to_bytes(req.into_body(), 1024)
        .await
        .map_err(|_| Problem::invalid())?;
    let Target { slot } = serde_json::from_slice(&bytes).map_err(|_| Problem::invalid())?;
    symbia_app::pending::defer(&site.pool, &member.user.id, &slot).await?;
    Ok(Json(json!({"ok":true})).into_response())
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Target {
    slot: String,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Change {
    revision: Option<String>,
    snapshot: Value,
    // Omitted when typing in a draft with unchanged images.
    images: Option<Vec<String>>,
    move_to: Option<String>,
}

fn stored_slot(slot: &str) -> bool {
    slot.strip_prefix("new:")
        .is_some_and(|id| Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id))
}

fn valid_slot(slot: &str) -> bool {
    if slot == "new" || stored_slot(slot) {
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
            change.images.is_none() && change.revision.is_some() && change.move_to.is_none(),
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
    if slot == "new" || stored_slot(slot) {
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
    let target = change.move_to.as_deref().unwrap_or(slot);
    if change.move_to.is_some() {
        check(
            slot == "new" && stored_slot(target),
            400,
            "Invalid draft target",
        )?;
    }
    let images = change.images.map(|v| json!(v));
    let mut tx = pool.begin().await?;
    lock_source(&mut tx, owner, slot).await?;
    // Serialize creation with moving the automatic 'new' slot. A move
    // changes the slot and revision in one write, preserving unseen images
    // and leaving the original intact on any collision or stale revision.
    if change.move_to.is_some()
        || (change.revision.is_none() && (slot == "new" || stored_slot(slot)))
    {
        sqlx::query("SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE")
            .bind(owner)
            .fetch_one(&mut *tx)
            .await?;
        if stored_slot(target) {
            let count: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM composer_drafts WHERE owner=$1 AND slot LIKE 'new:%'",
            )
            .bind(owner)
            .fetch_one(&mut *tx)
            .await?;
            check(count < MAX_STORED, 409, "Draft box full")?;
        }
        if change.move_to.is_some() {
            let taken: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT FROM composer_drafts WHERE owner=$1
                 AND (slot=$2 OR (slot='new' AND $3)))",
            )
            .bind(owner)
            .bind(target)
            .bind(change.revision.is_none())
            .fetch_one(&mut *tx)
            .await?;
            check(!taken, 409, "Working copy changed")?;
        }
    }
    // A stale editor must not recreate a working copy after another tab has
    // published or discarded it. INSERT and UPDATE have distinct preconditions.
    let revision: Option<String> = if let Some(previous) = change.revision {
        sqlx::query_scalar(
            "UPDATE composer_drafts SET slot=$6,snapshot=$3,images=coalesce($4,images),
            revision=gen_random_uuid(),updated_at=now() WHERE owner=$1 AND slot=$2
            AND revision::text=$5 RETURNING revision::text",
        )
        .bind(owner)
        .bind(slot)
        .bind(change.snapshot)
        .bind(images)
        .bind(previous)
        .bind(target)
        .fetch_optional(&mut *tx)
        .await?
    } else {
        sqlx::query_scalar("INSERT INTO composer_drafts(owner,slot,snapshot,images)
            VALUES($1,$2,$3,coalesce($4,'[]'::jsonb)) ON CONFLICT DO NOTHING RETURNING revision::text")
            .bind(owner).bind(target).bind(change.snapshot).bind(images).fetch_optional(&mut *tx).await?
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
        let mut copy: Value = sqlx::query_scalar(&format!(
            "SELECT jsonb_build_object('revision',revision,'snapshot',snapshot,'images',images)
             FROM composer_drafts d WHERE {VISIBLE} AND d.slot=$2"
        ))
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
