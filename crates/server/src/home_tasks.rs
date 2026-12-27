//! The community task page filters the full history before taking a page.
//! Moderator evidence is available only on the explicitly requested review queue.
use super::*;
use axum::extract::Query;
use chrono::{DateTime, Utc};

const PAGE_SIZE: usize = 12;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TaskQuery {
    filter: Option<String>,
    #[serde(default)]
    q: String,
    cursor: Option<String>,
    #[serde(default)]
    review: bool,
}

// Keep the ordering key from the previous response. A task can change status
// between pages, so looking up its current priority would skip or repeat rows.
fn cursor(value: &str) -> Option<(i32, DateTime<Utc>, &str)> {
    let mut parts = value.splitn(3, ':');
    let priority = parts.next()?.parse().ok()?;
    let created = DateTime::from_timestamp_micros(parts.next()?.parse().ok()?)?;
    let id = parts.next()?;
    ((0..=2).contains(&priority) && !id.is_empty() && id.len() <= 256 && !id.contains('\0'))
        .then_some((priority, created, id))
}

pub(super) async fn handle(
    State(site): State<Site>,
    Query(query): Query<TaskQuery>,
    headers: HeaderMap,
) -> Result<Response> {
    let filter = query.filter.as_deref().unwrap_or("all");
    check(
        (matches!(filter, "all" | "mine" | "open" | "accepted")
            || (query.review && matches!(filter, "submitted" | "claimed" | "rejected")))
            && query.q.encode_utf16().count() <= 180
            && !query.q.contains('\0'),
        400,
        "Invalid task filter",
    )?;
    // Cookies alone never enable private results, including on demo sites.
    let owner = if headers.contains_key("x-symbia-account") || filter == "mine" || query.review {
        let user = home_insights::account(&site, &headers).await?.user;
        check(
            !query.review || user.role == "admin",
            403,
            "Moderator required",
        )?;
        Some(user.id)
    } else {
        None
    };
    let before = query
        .cursor
        .as_deref()
        .map(|s| cursor(s).ok_or_else(|| Problem::new(400, "Invalid task cursor")))
        .transpose()?;
    let rows = sqlx::query_as::<_, (Value, i32, DateTime<Utc>, String)>(TASKS)
        .bind(&owner)
        .bind(filter)
        .bind(query.q.trim())
        .bind(before.map(|k| k.0))
        .bind(before.map(|k| k.1))
        .bind(before.map(|k| k.2))
        .bind(PAGE_SIZE as i64 + 1)
        .bind(query.review)
        .fetch_all(&site.pool)
        .await?;
    let next = (rows.len() > PAGE_SIZE).then(|| {
        let (_, priority, created, id) = &rows[PAGE_SIZE - 1];
        format!("{priority}:{}:{id}", created.timestamp_micros())
    });
    let tasks: Vec<_> = rows.into_iter().take(PAGE_SIZE).map(|r| r.0).collect();
    let mut page = json!({"tasks":tasks,"nextCursor":next});
    if query.review && before.is_none() {
        let count: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM tasks t JOIN items i ON i.id=t.item
             WHERE t.status='submitted' AND i.status='published' AND t.owner<>$1",
        )
        .bind(&owner)
        .fetch_one(&site.pool)
        .await?;
        page["pending"] = json!(count);
    }
    Ok(([(header::CACHE_CONTROL, "private, no-store")], Json(page)).into_response())
}

const TASKS: &str = r#"
    WITH visible AS (
        SELECT t.id, t.title, t.item AS "itemId", i.title AS "itemTitle",
               t.status, t.owner, u.name AS "ownerName", t.created_at AS "createdAt",
               CASE WHEN $8 THEN (t.status='submitted')::int
                    WHEN t.status='claimed' AND t.owner=$1 THEN 2
                    WHEN t.status='open' THEN 1 ELSE 0 END AS priority,
               CASE WHEN $8 OR t.status='accepted' OR t.owner=$1 THEN t.result END AS result,
               CASE WHEN $8 OR t.status='accepted' OR t.owner=$1 THEN t.source END AS source,
               CASE WHEN $8 OR t.status='accepted' OR t.owner=$1 THEN t.challenge END AS challenge
        FROM tasks t JOIN items i ON i.id=t.item
        LEFT JOIN users u ON $8 AND u.id=t.owner
        WHERE i.status NOT IN ('draft','withdrawn')
          AND CASE WHEN $2='mine' THEN t.owner=$1 WHEN $2='all' THEN TRUE ELSE t.status=$2 END
          AND ($3='' OR strpos(lower(t.title),lower($3))>0 OR strpos(lower(i.title),lower($3))>0
              OR ($8 AND (strpos(lower(t.owner),lower($3))>0 OR strpos(lower(u.name),lower($3))>0)))
    )
    SELECT jsonb_strip_nulls(to_jsonb(v)-'priority'), priority, "createdAt", id
    FROM visible v
    WHERE $4::int IS NULL OR (priority,"createdAt",id)<($4,$5,$6)
    ORDER BY priority DESC,"createdAt" DESC,id DESC LIMIT $7
"#;
