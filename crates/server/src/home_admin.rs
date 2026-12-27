//! Browser-only moderation lists. Each query selects just the fields used
//! by its cards, even when the search term matches an older record.
use super::*;
use axum::extract::Query;

const PAGE: usize = 15;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct AdminQuery {
    area: String,
    filter: Option<String>,
    #[serde(default)]
    q: String,
    // The browser resolves translated action labels into their stored names.
    #[serde(default)]
    actions: String,
    cursor: Option<String>,
}

pub(super) async fn handle(
    State(site): State<Site>,
    Query(query): Query<AdminQuery>,
    headers: HeaderMap,
) -> Result<Response> {
    let member = home_insights::account(&site, &headers).await?;
    check(member.user.role == "admin", 403, "Moderator required")?;
    let filter = query.filter.as_deref().unwrap_or("all");
    let search = query.q.trim();
    let cursor = query.cursor.as_deref();
    check(
        query.q.encode_utf16().count() <= 180
            && !query.q.contains('\0')
            && query.actions.len() <= 512
            && !query.actions.contains('\0')
            && (query.actions.is_empty() || (query.area == "history" && !search.is_empty()))
            && cursor.is_none_or(|s| !s.is_empty() && s.len() <= 512 && !s.contains('\0')),
        400,
        "Invalid moderation search",
    )?;
    let limit = PAGE as i64 + 1;
    let mut rows: Vec<Value> = match query.area.as_str() {
        "members" if matches!(filter, "all" | "member" | "admin" | "banned") => {
            sqlx::query_scalar(MEMBERS)
                .bind(search)
                .bind(filter)
                .bind(cursor)
                .bind(limit)
                .fetch_all(&site.pool)
                .await?
        }
        "reports" if matches!(filter, "all" | "open" | "resolved") => {
            // The report may have been resolved since the previous page.
            // Use the priority captured at read time, not its present state.
            let (id, open) = match cursor.map(|s| s.split_once(':')) {
                None => (None, None),
                Some(Some((status @ ("open" | "resolved"), id))) if !id.is_empty() => {
                    (Some(id), Some(status == "open"))
                }
                _ => return Err(Problem::invalid()),
            };
            sqlx::query_scalar(REPORTS)
                .bind(search)
                .bind(filter)
                .bind(id)
                .bind(limit)
                .bind(open)
                .fetch_all(&site.pool)
                .await?
        }
        "history" if matches!(filter, "all" | "content" | "members" | "agents") => {
            let before = cursor
                .map(|s| {
                    s.parse::<i64>()
                        .ok()
                        .filter(|n| *n > 0)
                        .ok_or_else(Problem::invalid)
                })
                .transpose()?;
            sqlx::query_scalar(HISTORY)
                .bind(search)
                .bind(filter)
                .bind(before)
                .bind(limit)
                .bind(&query.actions)
                .fetch_all(&site.pool)
                .await?
        }
        _ => return Err(Problem::invalid()),
    };
    let next = (rows.len() > PAGE).then(|| {
        let last = &rows[PAGE - 1];
        let id = last["id"].as_str().unwrap_or_default();
        if query.area == "reports" {
            format!("{}:{id}", last["status"].as_str().unwrap_or_default())
        } else {
            id.to_owned()
        }
    });
    rows.truncate(PAGE);
    let mut page = json!({"rows":rows,"nextCursor":next});
    if query.area == "reports" && cursor.is_none() && search.is_empty() && filter == "open" {
        let pending: i64 = sqlx::query_scalar("SELECT count(*) FROM reports WHERE status='open'")
            .fetch_one(&site.pool)
            .await?;
        page["pending"] = json!(pending);
    }
    Ok(([(header::CACHE_CONTROL, "private, no-store")], Json(page)).into_response())
}

const MEMBERS: &str = r#"
    SELECT jsonb_build_object('id',id,'name',name,'role',role,'banned',banned)
    FROM users
    WHERE id<>'symbia' AND ($3::text IS NULL OR id>$3)
      AND ($2='all' OR $2=CASE WHEN banned THEN 'banned' ELSE role END)
      AND ($1='' OR strpos(lower(name),lower($1))>0 OR strpos(lower('@'||id),lower($1))>0)
    ORDER BY id LIMIT $4
"#;

// Reporter identity never participates in output or search. Only published
// posts can supply a title or author, including when searching by author.
const REPORTS: &str = r#"
    SELECT jsonb_strip_nulls(jsonb_build_object(
        'id',r.id,'reason',r.reason,'status',r.status,'available',i.id IS NOT NULL,
        'itemId',i.id,'title',i.title,'author',i.author,'authorName',u.name))
    FROM reports r
    LEFT JOIN items i ON i.id=r.item AND i.status='published'
    LEFT JOIN users u ON u.id=i.author
    WHERE ($2='all' OR r.status=$2)
      AND ($5::boolean IS NULL OR (r.status='open')<$5
           OR ((r.status='open')=$5 AND r.id>$3))
      AND ($1='' OR strpos(lower(r.id),lower($1))>0 OR strpos(lower(r.reason),lower($1))>0
           OR strpos(lower(i.title),lower($1))>0 OR strpos(lower(i.author),lower($1))>0
           OR strpos(lower(u.name),lower($1))>0)
    ORDER BY (r.status='open') DESC,r.id LIMIT $4
"#;

// Keep bigint IDs as strings all the way through the browser. A hidden or
// withdrawn item must never be searchable by the former title.
const HISTORY: &str = r#"
    WITH events AS (
        SELECT a.*, CASE WHEN a.action IN ('promote','ban','unban') THEN 'members'
                         WHEN a.action IN ('enable','disable') THEN 'agents'
                         ELSE 'content' END AS category
        FROM audit a WHERE $3::bigint IS NULL OR a.id<$3
    )
    SELECT jsonb_strip_nulls(jsonb_build_object(
        'id',a.id::text,'actor',a.actor,'actorName',actor.name,'action',a.action,
        'target',a.target,'targetName',coalesce(u.name,g.name,i.title),'createdAt',a.created_at))
    FROM events a
    LEFT JOIN users actor ON actor.id=a.actor
    LEFT JOIN users u ON a.category='members' AND u.id=a.target
    LEFT JOIN agents g ON a.category='agents' AND g.id=a.target
    LEFT JOIN items i ON a.category='content' AND i.id=a.target AND i.status='published'
    WHERE ($2='all' OR a.category=$2)
      AND ($1='' OR strpos(lower(a.actor),lower($1))>0 OR strpos(lower(actor.name),lower($1))>0
           OR strpos(lower(a.target),lower($1))>0 OR strpos(lower(coalesce(u.name,g.name,i.title)),lower($1))>0
           OR strpos(lower(a.action),lower($1))>0 OR a.action=ANY(string_to_array($5,',')))
    ORDER BY a.id DESC LIMIT $4
"#;
