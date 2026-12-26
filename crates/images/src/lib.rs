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
const MAX_BYTES: usize = 1_572_864;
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
    if text.len() > 2_100_000 {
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
    if images.len() > 4 {
        return Err(Problem::invalid());
    }
    for image in images {
        let text = image["data"]
            .as_str()
            .ok_or_else(Problem::invalid)?
            .to_owned();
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

/// Only accepts the output of prepare. Insert in the caller's transaction
/// so the item, image list and idempotency record commit together.
pub async fn attach(db: &mut PgConnection, item: &mut Value, images: &Value) -> Result<()> {
    let records = images.as_array().ok_or_else(Problem::invalid)?;
    if records.len() > 4 {
        return Err(Problem::invalid());
    }
    let target = item["id"].as_str().ok_or_else(Problem::invalid)?;
    let mut attachments = vec![];
    for (i, record) in records.iter().enumerate() {
        let bytes = STANDARD
            .decode(record["data"].as_str().ok_or_else(invalid)?)
            .map_err(|_| invalid())?;
        if format(&bytes)? != Format::Webp {
            return Err(invalid());
        }
        let caption = record["caption"].as_str().ok_or_else(Problem::invalid)?;
        let id = uuid::Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO item_images(id,item,position,caption,data) VALUES($1,$2,$3,$4,$5)",
        )
        .bind(&id)
        .bind(target)
        .bind(i as i32)
        .bind(caption)
        .bind(bytes)
        .execute(&mut *db)
        .await?;
        attachments.push(json!({"id":id,"caption":caption}));
    }
    item["images"] = Value::Array(attachments);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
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
