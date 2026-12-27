//! Search public posts for the editor. Match the author and every term before
//! pagination. No draft content, personal data or session is needed.
use super::*;
use axum::extract::Query;
use chrono::{DateTime, Utc};

const PAGE: usize = 20;

const POSTS: &str = "SELECT jsonb_build_object(
            'id',i.id,'title',i.title,'version',i.version,'createdAt',i.created_at,
            'author',i.author,'authorName',u.name,'body',i.body,
            'images',(SELECT jsonb_build_array(jsonb_build_object('id',im.id))
                FROM item_images im WHERE im.item=i.id ORDER BY im.position LIMIT 1),
            'questions',CASE WHEN i.body='' THEN (
                SELECT jsonb_agg(jsonb_build_object('body',q.body) ORDER BY q.created_at,q.id)
                FROM questions q WHERE q.item=i.id) END)
         FROM items i JOIN users u ON u.id=i.author AND NOT u.banned
         WHERE i.status='published' AND i.agent IS NULL AND i.author<>'symbia'";

// Restore the entire collection in one bounded query, rechecking visibility
// even for posts that are already in the browser's cached home feed.
pub(super) async fn collected(pool: &PgPool, ids: &[&str]) -> Result<Vec<Value>> {
    Ok(sqlx::query_scalar(&format!("{POSTS} AND i.id=ANY($1)"))
        .bind(ids)
        .fetch_all(pool)
        .await?)
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct CollectionQuery {
    #[serde(default)]
    q: String,
    author: Option<String>,
    before: Option<String>,
}

fn valid_id(id: &str, limit: usize) -> bool {
    !id.trim().is_empty() && id.encode_utf16().count() <= limit && !id.chars().any(char::is_control)
}

pub(super) async fn handle(
    State(site): State<Site>,
    Query(query): Query<CollectionQuery>,
) -> Result<Response> {
    check(
        query.q.encode_utf16().count() <= 240
            && !query.q.contains('\0')
            && query.author.as_deref().is_none_or(|id| valid_id(id, 100)),
        400,
        "Invalid collection query",
    )?;
    let mut at = None;
    let mut id = None;
    if let Some(before) = &query.before {
        let (time, key) = before.split_once('|').ok_or_else(Problem::invalid)?;
        check(valid_id(key, 160), 400, "Invalid collection cursor")?;
        at = Some(
            time.parse::<DateTime<Utc>>()
                .map_err(|_| Problem::invalid())?,
        );
        id = Some(key);
    }
    // Preserve the exact timestamp from PostgreSQL, including microseconds,
    // so advancing still works when the last post is edited or withdrawn.
    let terms: Vec<&str> = query.q.split_whitespace().collect();
    let mut items: Vec<Value> = sqlx::query_scalar(&format!(
        "{POSTS}
           AND ($1::text IS NULL OR i.author=$1)
           AND ($3::timestamptz IS NULL OR (i.created_at,i.id)<($3,$4))
           AND NOT EXISTS (
               SELECT FROM unnest($2::text[]) AS term
               WHERE strpos(lower(i.title),lower(term))=0
                 AND strpos(lower(u.name),lower(term))=0
                 AND strpos(lower(i.body),lower(term))=0
                 AND NOT EXISTS (SELECT FROM questions q
                    WHERE q.item=i.id AND strpos(lower(q.body),lower(term))>0))
         ORDER BY i.created_at DESC,i.id DESC LIMIT $5"
    ))
    .bind(query.author)
    .bind(terms)
    .bind(at)
    .bind(id)
    .bind((PAGE + 1) as i64)
    .fetch_all(&site.pool)
    .await?;
    let next = if items.len() > PAGE {
        items.truncate(PAGE);
        let last = &items[PAGE - 1];
        Some(format!(
            "{}|{}",
            last["createdAt"]
                .as_str()
                .ok_or_else(Problem::unavailable)?,
            last["id"].as_str().ok_or_else(Problem::unavailable)?
        ))
    } else {
        None
    };
    Ok(Json(json!({"items":items,"next":next})).into_response())
}
