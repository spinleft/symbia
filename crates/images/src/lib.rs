//! The existing request signature covers the transcoded WebP bytes. This
//! server-only adapter targets the same codec as sharp 0.35.6. Uploads
//! remain disabled until the operator explicitly supplies a verified build.
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sqlx::PgConnection;
use symbia_contracts::{Problem, Result};
use tokio::sync::Semaphore;

mod vips;
static PROCESSING: Semaphore = Semaphore::const_new(2);
// The editor accepts 8K source files and encodes large ones before upload.
// Keep the JSON payload bounded independently of the source file size.
const MAX_IMAGES: usize = 5;
const MAX_BYTES: usize = 6 * 1024 * 1024;
const MAX_BASE64: usize = MAX_BYTES.div_ceil(3) * 4;
pub const ITEM_REQUEST_LIMIT: usize = MAX_IMAGES * MAX_BASE64 + 1024 * 1024;

fn invalid() -> Problem {
    Problem::new(422, "Choose a valid still JPEG, PNG or WebP image")
}

#[derive(Copy, Clone, PartialEq, Eq)]
enum Format {
    Jpeg,
    Png,
    Webp,
}

fn format(data: &[u8]) -> Result<Format> {
    if data.starts_with(&[0xff, 0xd8, 0xff]) {
        return Ok(Format::Jpeg);
    }
    if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        let mut chunks = &data[8..];
        while chunks.len() >= 12 {
            let len = u32::from_be_bytes(chunks[..4].try_into().unwrap()) as usize;
            match &chunks[4..8] {
                b"acTL" | b"fcTL" | b"fdAT" => return Err(invalid()),
                b"IEND" => return Ok(Format::Png),
                _ => (),
            }
            chunks = chunks
                .get(len.checked_add(12).ok_or_else(invalid)?..)
                .ok_or_else(invalid)?;
        }
    }
    if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") {
        if data.get(12..16) == Some(b"VP8X") && data.get(20).is_none_or(|f| f & 2 != 0) {
            return Err(invalid());
        }
        return Ok(Format::Webp);
    }
    Err(invalid())
}

fn convert(text: &str) -> Result<String> {
    if text.len() > MAX_BASE64 {
        return Err(Problem::new(413, "Image too large"));
    }
    let bytes = STANDARD.decode(text).map_err(|_| invalid())?;
    if bytes.is_empty() || bytes.len() > MAX_BYTES {
        return Err(Problem::new(413, "Image too large"));
    }
    let kind = format(&bytes)?;
    let webp = vips::encode(&bytes, kind)?;
    Ok(STANDARD.encode(webp))
}

/// Call after request validation and browser authorization, before signing
/// the request or opening a transaction. Run image processing off Tokio.
pub async fn prepare(data: &mut Value) -> Result<()> {
    let images = data["images"].as_array_mut().ok_or_else(Problem::invalid)?;
    if images.len() > MAX_IMAGES {
        return Err(Problem::invalid());
    }
    for image in images {
        // Only the edit schema accepts attachment references. Their ownership
        // is checked while holding the post lock, inside attach.
        if image["id"].is_string() && image.get("data").is_none() {
            continue;
        }
        let Some(Value::String(text)) = image.get_mut("data").map(Value::take) else {
            return Err(Problem::invalid());
        };
        let permit = PROCESSING
            .acquire()
            .await
            .map_err(|_| Problem::unavailable())?;
        let content = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            convert(&text)
        })
        .await
        .map_err(|_| Problem::unavailable())??;
        image["data"] = content.into();
    }
    Ok(())
}

/// The caller holds the owner-checked parent row lock. Never resolve an
/// attachment by its ID alone, even when the same owner has several drafts.
#[derive(Clone, Copy)]
pub enum Destination<'a> {
    Item(&'a str),
    Automation(&'a str),
    Proposal(&'a str),
}

impl<'a> Destination<'a> {
    fn location(self) -> (&'static str, &'static str, &'a str) {
        match self {
            Self::Item(id) => ("item_images", "item", id),
            Self::Automation(id) => ("pending_images", "draft_id", id),
            Self::Proposal(id) => ("pending_images", "proposal_id", id),
        }
    }

    /// Give published images fresh IDs. The private ones are removed by the
    /// parent status change in the same transaction.
    pub async fn publish(self, db: &mut PgConnection, item: &str) -> Result<()> {
        let ("pending_images", column, key) = self.location() else {
            return Err(Problem::invalid());
        };
        sqlx::query(&format!(
            "INSERT INTO item_images(id,item,position,caption,data)
             SELECT gen_random_uuid()::text,$2,position,caption,data FROM pending_images WHERE {column}=$1"
        ))
        .bind(key)
        .bind(item)
        .execute(db)
        .await?;
        Ok(())
    }
}

/// Keep the first placement's ID stable. A legacy cover can also be placed
/// inline, so additional placements copy the same post's bytes in PostgreSQL.
async fn retain(
    db: &mut PgConnection,
    destination: Destination<'_>,
    id: &str,
    position: i32,
    caption: &str,
) -> Result<String> {
    let (table, parent, target) = destination.location();
    let moved = sqlx::query(&format!(
        "UPDATE {table} SET position=$3,caption=$4 WHERE {parent}=$1 AND id=$2 AND position<0"
    ))
    .bind(target)
    .bind(id)
    .bind(position)
    .bind(caption)
    .execute(&mut *db)
    .await?;
    if moved.rows_affected() == 1 {
        return Ok(id.to_owned());
    }
    let copy = uuid::Uuid::new_v4().to_string();
    let inserted = sqlx::query(&format!(
        "INSERT INTO {table}(id,{parent},position,caption,data)
         SELECT $5,{parent},$3,$4,data FROM {table} WHERE {parent}=$1 AND id=$2 AND position>=0"
    ))
    .bind(target)
    .bind(id)
    .bind(position)
    .bind(caption)
    .bind(&copy)
    .execute(&mut *db)
    .await?;
    if inserted.rows_affected() != 1 {
        return Err(Problem::new(409, "Attachment unavailable on this post"));
    }
    Ok(copy)
}

/// Only accepts the output of prepare. Replace in the caller's transaction
/// so the item, image list and idempotency record commit together.
pub async fn attach(db: &mut PgConnection, item: &mut Value, images: &Value) -> Result<()> {
    let target = item["id"].as_str().ok_or_else(Problem::invalid)?;
    item["images"] = replace(db, Destination::Item(target), &item["images"], images).await?;
    Ok(())
}

/// Pending reviews use the same prepared bytes, ordering and retention rules
/// as published posts. Table and column names come only from Destination.
pub async fn replace(
    db: &mut PgConnection,
    destination: Destination<'_>,
    current: &Value,
    images: &Value,
) -> Result<Value> {
    let records = images.as_array().ok_or_else(Problem::invalid)?;
    if records.len() > MAX_IMAGES {
        return Err(Problem::invalid());
    }
    if current == images {
        return Ok(current.clone());
    }
    let (table, parent, target) = destination.location();
    let replacing = current.as_array().is_some_and(|a| !a.is_empty());
    if replacing {
        // Free all nonnegative slots before reordering UNIQUE(parent, position).
        sqlx::query(&format!(
            "UPDATE {table} SET position=-position-1 WHERE {parent}=$1"
        ))
        .bind(target)
        .execute(&mut *db)
        .await?;
    }
    let mut attachments = vec![];
    for (i, record) in records.iter().enumerate() {
        let caption = record["caption"].as_str().ok_or_else(Problem::invalid)?;
        if let Some(id) = record["id"].as_str() {
            let id = retain(db, destination, id, i as i32, caption).await?;
            attachments.push(json!({"id":id,"caption":caption}));
            continue;
        }
        let bytes = STANDARD
            .decode(record["data"].as_str().ok_or_else(invalid)?)
            .map_err(|_| invalid())?;
        if format(&bytes)? != Format::Webp {
            return Err(invalid());
        }
        let id = uuid::Uuid::new_v4().to_string();
        sqlx::query(&format!(
            "INSERT INTO {table}(id,{parent},position,caption,data) VALUES($1,$2,$3,$4,$5)"
        ))
        .bind(&id)
        .bind(target)
        .bind(i as i32)
        .bind(caption)
        .bind(bytes)
        .execute(&mut *db)
        .await?;
        attachments.push(json!({"id":id,"caption":caption}));
    }
    if replacing {
        sqlx::query(&format!(
            "DELETE FROM {table} WHERE {parent}=$1 AND position<0"
        ))
        .bind(target)
        .execute(&mut *db)
        .await?;
    }
    Ok(Value::Array(attachments))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn item_schema_fits_all_encoded_images() {
        let images = &symbia_contracts::SPEC["paths"]["/items"]["post"]["requestBody"]["content"]["application/json"]
            ["schema"]["properties"]["images"];
        assert_eq!(images["maxItems"], MAX_IMAGES);
        assert_eq!(
            images["items"]["properties"]["data"]["maxLength"],
            MAX_BASE64
        );
        let largest = STANDARD.encode(vec![0; MAX_BYTES]);
        assert_eq!(largest.len(), MAX_BASE64);
        assert_eq!(convert(&largest).unwrap_err().status, 422);
    }

    #[test]
    fn rejects_bad_uploads_before_decoder() {
        for bytes in [
            &b"<svg></svg>"[..],
            b"GIF89a",
            b"RIFF0000WEBPVP8X0000\x02",
            b"\x89PNG\r\n\x1a\n0000acTL0000",
        ] {
            assert_eq!(convert(&STANDARD.encode(bytes)).unwrap_err().status, 422);
        }
        assert_eq!(
            convert(&STANDARD.encode(vec![1u8; MAX_BYTES + 1]))
                .unwrap_err()
                .status,
            413
        );
    }
}
