//! Browser-only, account-bound edits to public member profiles.
use super::*;
use axum::extract::Path;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use image::{
    DynamicImage, ImageDecoder,
    codecs::jpeg::{JpegDecoder, JpegEncoder},
};
use serde::Deserialize;
use std::io::Cursor;
use tokio::sync::Semaphore;
use uuid::Uuid;

const MAX_BYTES: usize = 512 * 1024;
const MAX_BASE64: usize = MAX_BYTES.div_ceil(3) * 4;
static PROCESSING: Semaphore = Semaphore::const_new(2);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    name: String,
    bio: String,
    #[serde(default)]
    avatar: Avatar,
}

// An absent avatar is a text-only edit. An explicit null clears the photo,
// including an avatar inherited from the sign-in provider.
#[derive(Default, Deserialize)]
#[serde(untagged)]
enum Avatar {
    #[default]
    #[serde(skip)]
    Keep,
    Remove,
    Upload(String),
}

fn invalid_image() -> Problem {
    Problem::new(422, "Choose a square JPEG up to 512 pixels")
}

fn jpeg(upload: &str) -> Result<Vec<u8>> {
    let text = upload
        .strip_prefix("data:image/jpeg;base64,")
        .ok_or_else(invalid_image)?;
    check(text.len() <= MAX_BASE64, 413, "Avatar too large")?;
    let input = STANDARD.decode(text).map_err(|_| invalid_image())?;
    check(input.len() <= MAX_BYTES, 413, "Avatar too large")?;
    if !input.starts_with(&[0xff, 0xd8, 0xff]) || !input.ends_with(&[0xff, 0xd9]) {
        return Err(invalid_image());
    }
    // Check the dimensions before allocating the pixel buffer. Only decoded
    // pixels are re-encoded, so camera metadata never reaches a public URL.
    let decoder = JpegDecoder::new(Cursor::new(input)).map_err(|_| invalid_image())?;
    let (width, height) = decoder.dimensions();
    if width != height || !(1..=512).contains(&width) {
        return Err(invalid_image());
    }
    let pixels = DynamicImage::from_decoder(decoder).map_err(|_| invalid_image())?;
    let mut bytes = vec![];
    JpegEncoder::new_with_quality(&mut bytes, 90)
        .encode_image(&pixels)
        .map_err(|_| invalid_image())?;
    check(bytes.len() <= MAX_BYTES, 413, "Avatar too large")?;
    Ok(bytes)
}

fn validate(name: &str, bio: &str) -> Result<()> {
    check(
        !name.trim().is_empty()
            && name.chars().count() <= 32
            && !name.contains(['\u{2028}', '\u{2029}'])
            && !name.chars().any(char::is_control),
        400,
        "Invalid nickname",
    )?;
    check(
        bio.chars().count() <= 160 && !bio.chars().any(|c| c.is_control() && c != '\n'),
        400,
        "Invalid bio",
    )
}

async fn update(pool: &PgPool, owner: &str, edit: Edit) -> Result<()> {
    let normalized = edit.bio.replace("\r\n", "\n");
    validate(&edit.name, &normalized)?;
    let name = edit.name.trim();
    let bio = normalized.trim();

    let change = !matches!(edit.avatar, Avatar::Keep);
    let upload = if let Avatar::Upload(data) = edit.avatar {
        let permit = PROCESSING
            .acquire()
            .await
            .map_err(|_| Problem::unavailable())?;
        let bytes = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            jpeg(&data)
        })
        .await
        .map_err(|_| Problem::unavailable())??;
        Some((Uuid::new_v4(), bytes))
    } else {
        None
    };
    // Lock the owner before replacing the image. Text-only changes preserve
    // the current URL, even if another tab uploaded a newer photo meanwhile.
    let url = upload.as_ref().map(|(id, _)| format!("/home/avatar/{id}"));
    let mut tx = pool.begin().await?;
    let updated = sqlx::query(
        "UPDATE users SET name=$2,bio=$3,profile_edited=true,
         avatar=CASE WHEN $4 THEN $5 ELSE avatar END WHERE id=$1 AND NOT banned",
    )
    .bind(owner)
    .bind(name)
    .bind(bio)
    .bind(change)
    .bind(url)
    .execute(&mut *tx)
    .await?;
    check(updated.rows_affected() == 1, 403, "Account unavailable")?;
    if let Some((id, bytes)) = upload {
        sqlx::query(
            "INSERT INTO user_avatars(owner,id,data) VALUES($1,$2,$3)
             ON CONFLICT(owner) DO UPDATE SET id=excluded.id,data=excluded.data",
        )
        .bind(owner)
        .bind(id)
        .bind(bytes)
        .execute(&mut *tx)
        .await?;
    } else if change {
        sqlx::query("DELETE FROM user_avatars WHERE owner=$1")
            .bind(owner)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

pub(super) async fn handle(State(site): State<Site>, req: Request) -> Result<Response> {
    let member = home_insights::account(&site, req.headers()).await?;
    let owner = &member.user.id;
    if req.method() == Method::POST {
        let bytes = axum::body::to_bytes(req.into_body(), MAX_BASE64 + 4096)
            .await
            .map_err(|_| Problem::new(413, "Profile too large"))?;
        let edit = serde_json::from_slice(&bytes).map_err(|_| Problem::invalid())?;
        update(&site.pool, owner, edit).await?;
    }
    let user: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',id,'name',name,'bio',bio,'avatar',avatar)
         FROM users WHERE id=$1 AND NOT banned",
    )
    .bind(owner)
    .fetch_optional(&site.pool)
    .await?
    .ok_or_else(|| Problem::new(403, "Account unavailable"))?;
    Ok((
        [(header::CACHE_CONTROL, "private, no-store")],
        Json(json!({"user":user})),
    )
        .into_response())
}

pub(super) async fn avatar(State(site): State<Site>, Path(id): Path<String>) -> Result<Response> {
    let id = Uuid::parse_str(&id).map_err(|_| Problem::new(404, "Avatar not found"))?;
    let bytes: Vec<u8> = sqlx::query_scalar(
        "SELECT a.data FROM user_avatars a JOIN users u ON u.id=a.owner
         WHERE a.id=$1 AND NOT u.banned",
    )
    .bind(id)
    .fetch_optional(&site.pool)
    .await?
    .ok_or_else(|| Problem::new(404, "Avatar not found"))?;
    Ok(([(header::CONTENT_TYPE, "image/jpeg")], bytes).into_response())
}

#[test]
fn text_limits_count_unicode_characters_and_only_the_bio_is_multiline() {
    assert!(validate(&"🍃".repeat(32), &"字".repeat(160)).is_ok());
    assert!(validate(&"🍃".repeat(33), "").is_err());
    assert!(validate("昵称", &"字".repeat(161)).is_err());
    assert!(validate("昵称", "第一行\n第二行").is_ok());
    for name in ["\n昵称", "昵称\t", "上\u{2028}下", "上\u{2029}下", "  "] {
        assert!(validate(name, "").is_err());
    }
}
