use chrono::{DateTime, SecondsFormat};
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool, Postgres, Transaction};
use std::collections::{HashMap, HashSet};
use symbia_contracts::{Problem, Result};

use crate::search::search;

const ITEMS: &str = include_str!("../queries/items.sql");
const HOME_LIMIT: i64 = 150;
pub(crate) const PRACTICES: &str = include_str!("../queries/practices.sql");
const VISIBLE: &str = include_str!("../queries/visible_progress.sql");
const ANSWERS: &str = r#"SELECT id,"questionId","itemId",question,version,"requestedBy",sources,answer,"createdAt",revision,blocks FROM visible_answers"#;

// Only wrap explicit, static public projections. Never serialize an entire
// table row. Nested json_agg dates stay in the original PostgreSQL format.
pub(crate) fn projection(sql: &str) -> String {
    format!("SELECT row_to_json(projected) FROM ({sql}) projected")
}

fn normalize_dates(mut row: Value) -> Value {
    for key in ["createdAt", "updatedAt", "from", "to"] {
        if let Some(text) = row.get(key).and_then(Value::as_str)
            && let Ok(date) = DateTime::parse_from_rfc3339(text)
        {
            row[key] = date
                .to_utc()
                .to_rfc3339_opts(SecondsFormat::Millis, true)
                .into();
        }
    }
    row
}

pub(crate) fn normalize(rows: Vec<Value>) -> Vec<Value> {
    rows.into_iter().map(normalize_dates).collect()
}

pub(crate) async fn snapshot(pool: &PgPool) -> Result<Transaction<'_, Postgres>> {
    // All subqueries of a detail page see the same withdrawal/review state.
    Ok(pool
        .begin_with("BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .await?)
}

pub async fn items(conn: &mut PgConnection, ids: Option<&[String]>) -> Result<Vec<Value>> {
    let rows = match ids {
        Some([]) => return Ok(vec![]),
        Some(ids) => {
            let sql = format!(
                "{ITEMS} AND i.id=ANY($1::text[]) ORDER BY array_position($1::text[],i.id)"
            );
            sqlx::query_scalar(&projection(&sql))
                .bind(ids)
                .fetch_all(conn)
                .await?
        }
        None => return Ok(feed_page(conn, None, HOME_LIMIT).await?.items),
    };
    Ok(normalize(rows))
}

pub async fn tasks(
    conn: &mut PgConnection,
    owner: Option<&str>,
    admin: bool,
) -> Result<Vec<Value>> {
    let sql = projection(include_str!("../queries/tasks.sql"));
    let rows = sqlx::query_scalar(&sql)
        .bind(owner)
        .bind(admin)
        .fetch_all(conn)
        .await?;
    Ok(normalize(rows))
}

pub async fn image(pool: &PgPool, id: &str) -> Result<Vec<u8>> {
    sqlx::query_scalar(
        "SELECT im.data FROM item_images im JOIN items i ON i.id=im.item
         WHERE im.id=$1 AND i.status NOT IN ('withdrawn','draft')",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| Problem::new(404, "Image unavailable"))
}

/// Base state. The caller provides a trusted principal and augments the
/// result with session-specific data and instance capabilities.
pub async fn state(
    conn: &mut PgConnection,
    owner: Option<&str>,
    admin: bool,
    demo: bool,
) -> Result<Value> {
    let mut users: Vec<Value> =
        sqlx::query_scalar(&projection(include_str!("../queries/users.sql")))
            .bind(owner)
            .bind(admin)
            .bind(demo)
            .fetch_all(&mut *conn)
            .await?;
    let agents: Vec<Value> = sqlx::query_scalar(&projection(include_str!("../queries/agents.sql")))
        .bind(owner)
        .bind(admin)
        .fetch_all(&mut *conn)
        .await?;
    let (instance_id, version): (String, String) =
        sqlx::query_as("SELECT id,value::text FROM graph_instance CROSS JOIN change_clock")
            .fetch_one(&mut *conn)
            .await?;
    let page = feed_page(conn, None, HOME_LIMIT).await?;
    // The general directory is bounded. A page can include an author who
    // isn't among its first 1,000 users. Preserve any richer local profile.
    let known: HashSet<_> = users.iter().map(|u| u["id"].clone()).collect();
    users.extend(page.users.into_iter().filter(|u| !known.contains(&u["id"])));
    let tasks = tasks(conn, owner, admin).await?;
    Ok(json!({
        "demo": demo, "user": null, "users":users, "instanceId":instance_id, "items":page.items,
        "feedCursor":page.next, "feedVersion":version,
        "tasks":tasks, "marks":[], "notifications":[], "hasAttemptAlerts":false,
        "agents":agents, "tokens":[], "proposalCount":0,
        "experienceMode":"off", "models":["qwen/qwen3-30b-a3b-instruct-2507","openai/gpt-4.1-mini"],
        "modelsEnabled":demo, "personalReady":false, "connections":[], "modelProviders":[],
        "answersReady":demo, "githubReady":false, "publicReady":demo
    }))
}

async fn linked(conn: &mut PgConnection, sql: &str, id: &str) -> Result<Vec<Value>> {
    let rows = sqlx::query_scalar(&projection(sql))
        .bind(id)
        .fetch_all(conn)
        .await?;
    Ok(normalize(rows))
}

async fn item(conn: &mut PgConnection, id: &str) -> Result<Option<Value>> {
    Ok(linked(conn, &format!("{ITEMS} AND i.id=$1"), id)
        .await?
        .pop())
}

fn strings(value: &Value) -> Vec<&str> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect()
}

async fn detail(
    conn: &mut PgConnection,
    id: &str,
    after: Option<&str>,
    live_analysis: bool,
    discussion_enabled: bool,
) -> Result<Value> {
    let record = item(conn, id)
        .await?
        .ok_or_else(|| Problem::new(404, "Content unavailable"))?;
    let comments = linked(
        conn,
        r#"SELECT id,body,author,agent,parent,question_id AS "questionId",created_at AS "createdAt"
        FROM comments WHERE item=$1 ORDER BY created_at,id"#,
        id,
    )
    .await?;
    let evidence = linked(
        conn,
        r#"SELECT id,author,source,outcome,body,claim_id AS "claimId",created_at AS "createdAt",
        used_version AS "usedVersion",linked_version AS "linkedVersion"
        FROM evidence WHERE item=$1 ORDER BY created_at DESC"#,
        id,
    )
    .await?;
    let revisions = linked(
        conn,
        r#"SELECT version,title,body,conditions,reason,status,actor,created_at AS "createdAt"
        FROM revisions WHERE item=$1 ORDER BY version DESC"#,
        id,
    )
    .await?;
    let practices = linked(
        conn,
        &format!(
            "{PRACTICES}
        AND EXISTS(SELECT FROM practice_links l WHERE l.practice=p.id AND l.item=$1)
        ORDER BY p.created_at DESC,p.id"
        ),
        id,
    )
    .await?;
    let answers = linked(
        conn,
        &format!(r#"{ANSWERS} WHERE "itemId"=$1 ORDER BY "createdAt" DESC LIMIT 100"#),
        id,
    )
    .await?;
    let reading = if live_analysis {
        let sql = include_str!("../queries/item_reading.sql").replace("/*visible*/", VISIBLE);
        Some(
            sqlx::query_scalar::<_, Value>(&sql)
                .bind(id)
                .fetch_one(&mut *conn)
                .await?,
        )
    } else {
        None
    };
    let graph = crate::graph::detail_with_analysis(conn, id, after, reading.as_ref()).await?;
    let related = if live_analysis {
        // Supply the author and cover even when the linked post no longer
        // appears in the feed. Don't pad an empty result with tag matches.
        let mut ids = Vec::new();
        for relation in graph["graph"]["relations"].as_array().into_iter().flatten() {
            let other = if relation["leftItem"] == id {
                "rightItem"
            } else {
                "leftItem"
            };
            if let Some(peer) = relation[other].as_str()
                && !ids.iter().any(|seen| seen == peer)
            {
                ids.push(peer.to_owned());
                if ids.len() == 16 {
                    break;
                }
            }
        }
        items(conn, Some(&ids)).await?
    } else {
        let related_sql = format!(
            "{ITEMS} AND i.id <> $1 AND i.tags && $2::text[]
            ORDER BY i.updated_at DESC,i.id LIMIT 16"
        );
        normalize(
            sqlx::query_scalar(&projection(&related_sql))
                .bind(id)
                .bind(strings(&record["tags"]))
                .fetch_all(&mut *conn)
                .await?,
        )
    };
    let mut data = json!({"item":record,
        "graph":graph["graph"],"links":graph["links"],"backlinks":graph["backlinks"],"nextBacklinkCursor":graph["nextBacklinkCursor"],"comments":comments,"evidence":evidence,"practices":practices,
        "revisions":revisions,"related":related,"answers":answers});
    if let Some(reading) = reading {
        data["reading"] = reading;
    }
    if discussion_enabled && !comments.is_empty() {
        data["reading"]["discussion"] = crate::discussion::read(conn, id, &comments).await?;
    }
    // Keep get_knowledge and its public progress summary in the same
    // read-only snapshot. Only the dedicated progress route needs history.
    data["discussionProgress"] = progress(conn, id, false).await?;
    Ok(data)
}

async fn progress(conn: &mut PgConnection, id: &str, with_history: bool) -> Result<Value> {
    let sql = include_str!("../queries/progress.sql").replace("/*visible*/", VISIBLE);
    let mut row: Value = sqlx::query_scalar(&projection(&sql))
        .bind(id)
        .bind(if with_history { 11_i64 } else { 1_i64 })
        .fetch_optional(conn)
        .await?
        .ok_or_else(|| Problem::new(404, "Content unavailable"))?;
    // Never promote an older summary when the latest revision is suppressed.
    let mut cards = match row["cards"].take() {
        Value::Array(cards) => cards,
        _ => Vec::new(),
    };
    let current = if cards.first().is_some_and(|card| {
        card["version"] == row["latest"] && card["itemVersion"] == row["version"]
    }) {
        Some(cards.remove(0))
    } else {
        None
    };
    let mut result = json!({"current":current,"pending":row["pending"]});
    if with_history {
        cards.truncate(10);
        result["history"] = Value::Array(cards);
    }
    Ok(result)
}

type Params = HashMap<String, String>;
fn param<'a>(params: &'a Params, key: &str, default: &'a str) -> &'a str {
    params.get(key).map(String::as_str).unwrap_or(default)
}

fn decimal(text: &str, min: i64, max: i64) -> Result<i64> {
    let value = text.parse::<i64>().map_err(|_| Problem::invalid())?;
    if value.to_string() != text || !(min..=max).contains(&value) {
        return Err(Problem::invalid());
    }
    Ok(value)
}

async fn changes(conn: &mut PgConnection, params: &Params) -> Result<Value> {
    let instance = params.get("instanceId");
    if instance.is_some_and(|id| id.is_empty() || id.len() > 100) {
        return Err(Problem::invalid());
    }
    let after = decimal(param(params, "cursor", "0"), 0, i64::MAX)?;
    let limit = decimal(param(params, "limit", "50"), 1, 100)?;
    let sql = include_str!("../queries/changes.sql").replace("/*visible*/", VISIBLE);
    let rows: Vec<Value> = sqlx::query_scalar(&projection(&sql))
        .bind(after)
        .bind(limit + 1)
        .bind(instance)
        .fetch_all(conn)
        .await?;
    let first = rows.first().ok_or_else(Problem::unavailable)?;
    let instance_id = first["instanceId"].clone();
    if first["reset"] == true {
        return Ok(
            json!({"instanceId":instance_id,"changes":[],"cursor":"0","hasMore":false,"reset":true}),
        );
    }
    let more = rows.len() > limit as usize;
    let mut out = Vec::new();
    let mut cursor = after.to_string();
    for row in rows.into_iter().take(limit as usize) {
        let Some(current) = row["cursor"].as_str() else {
            continue;
        };
        cursor = current.to_owned();
        let mut entry =
            json!({"cursor":current,"id":row["id"],"kind":row["kind"],"status":row["status"]});
        if row["status"] == "published" {
            for (key, attr) in [
                ("item", "itemId"),
                ("version", "version"),
                ("used_version", "usedVersion"),
            ] {
                if !row[key].is_null() {
                    entry[attr] = row[key].clone();
                }
            }
        }
        out.push(entry);
    }
    Ok(json!({"instanceId":instance_id,"changes":out,"cursor":cursor,"hasMore":more,"reset":false}))
}

// The next-page boundary retains all six fractional digits. Truncating to a
// JavaScript millisecond here can silently skip adjacent rows. Cursors only
// select a position. Visibility is rechecked on every page.
type FeedCursor = (String, String, String);
struct FeedPage {
    items: Vec<Value>,
    users: Vec<Value>,
    next: Option<String>,
}

async fn feed(conn: &mut PgConnection, params: &Params) -> Result<Value> {
    if param(params, "sort", "latest") != "latest" {
        return Err(Problem::invalid());
    }
    let limit = decimal(param(params, "limit", "30"), 1, 100)?;
    let page = feed_page(conn, params.get("cursor").map(String::as_str), limit).await?;
    let mut result = json!({"items":page.items,"nextCursor":page.next});
    if !page.users.is_empty() {
        result["users"] = Value::Array(page.users);
    }
    Ok(result)
}

async fn feed_page(conn: &mut PgConnection, cursor: Option<&str>, limit: i64) -> Result<FeedPage> {
    let (since, id) = match cursor {
        None => (None, None),
        Some(text) if text.len() <= 4096 => {
            let bytes = hex::decode(text).map_err(|_| Problem::invalid())?;
            let (kind, date, id): FeedCursor =
                serde_json::from_slice(&bytes).map_err(|_| Problem::invalid())?;
            if kind != "latest" || id.contains('\0') {
                return Err(Problem::invalid());
            }
            (
                Some(
                    DateTime::parse_from_rfc3339(&date)
                        .map_err(|_| Problem::invalid())?
                        .to_utc(),
                ),
                Some(id),
            )
        }
        Some(_) => return Err(Problem::invalid()),
    };
    let sql = format!(
        r#"SELECT row_to_json(p),json_build_object('id',u.id,'name',u.name,'avatar',u.avatar)
        FROM ({ITEMS}
        AND ($1::timestamptz IS NULL OR (i.created_at,i.id) < ($1,$2))
        ORDER BY i.created_at DESC,i.id DESC LIMIT $3) p JOIN users u ON u.id=p.author
        ORDER BY p."createdAt" DESC,p.id DESC"#
    );
    let mut rows: Vec<(Value, Value)> = sqlx::query_as(&sql)
        .bind(since)
        .bind(id)
        .bind(limit + 1)
        .fetch_all(conn)
        .await?;
    let next = if rows.len() > limit as usize {
        rows.pop();
        let row = &rows[limit as usize - 1].0;
        Some(hex::encode(
            json!(["latest", row["createdAt"], row["id"]]).to_string(),
        ))
    } else {
        None
    };
    let (items, mut users): (Vec<_>, Vec<_>) = rows.into_iter().unzip();
    let mut seen = HashSet::new();
    users.retain(|u| seen.insert(u["id"].clone()));
    Ok(FeedPage {
        items: normalize(items),
        users,
        next,
    })
}

/// The path has no /api/v1 prefix. The HTTP layer handles parameter decoding
/// and session-specific state. No login, scheduler or inference hooks run here.
pub async fn query(pool: &PgPool, path: &str, params: &Params) -> Result<Value> {
    query_with_analysis(pool, path, params, false).await
}

/// The server selects the analysis mode. A request parameter cannot opt in.
pub async fn query_with_analysis(
    pool: &PgPool,
    path: &str,
    params: &Params,
    live_analysis: bool,
) -> Result<Value> {
    query_with_discussion(pool, path, params, live_analysis, false).await
}

/// Discussion synthesis is independent of article analysis. Neither mode
/// can be enabled by a query parameter or by an ordinary public read.
pub async fn query_with_discussion(
    pool: &PgPool,
    path: &str,
    params: &Params,
    live_analysis: bool,
    discussion_enabled: bool,
) -> Result<Value> {
    if path.contains('\0') || params.values().any(|v| v.contains('\0')) {
        return Err(Problem::invalid());
    }
    symbia_contracts::route("get", path, params)?;
    let segments: Vec<&str> = path.split('/').collect();
    // A standalone SELECT already has an atomic snapshot. Reserve the
    // extra BEGIN/COMMIT round trips for multi-statement projections.
    let value = match segments.as_slice() {
        ["", "items", id] if !id.is_empty() => {
            let mut tx = snapshot(pool).await?;
            let data = detail(
                &mut tx,
                id,
                params.get("backlinkCursor").map(String::as_str),
                live_analysis,
                discussion_enabled,
            )
            .await?;
            tx.commit().await?;
            data
        }
        ["", "state"] => {
            let mut tx = snapshot(pool).await?;
            let data = state(&mut tx, None, false, false).await?;
            tx.commit().await?;
            data
        }
        ["", "search"] => {
            let text = params.get("q").ok_or_else(Problem::invalid)?;
            let mut tx = snapshot(pool).await?;
            let data = search(&mut tx, text, params.contains_key("view")).await?;
            tx.commit().await?;
            data
        }
        _ => return single(&mut *pool.acquire().await?, &segments, params).await,
    };
    Ok(value)
}

async fn questions(conn: &mut PgConnection, params: &Params) -> Result<Value> {
    let status = params.get("status");
    if status.is_some_and(|s| !matches!(s.as_str(), "open" | "partial" | "resolved")) {
        return Err(Problem::invalid());
    }
    let offset = decimal(param(params, "cursor", "0"), 0, i32::MAX as i64)?;
    let limit = decimal(param(params, "limit", "40"), 1, 100)?;
    let query = param(params, "q", "").trim();
    let filter = if query.chars().nth(1).is_some() {
        "AND search_pairs(q.body) @> search_pairs($2)"
    } else {
        ""
    };
    let sql = format!(
        r#"SELECT q.*,i.title,i.version FROM public_questions q JOIN items i ON i.id=q."itemId"
       WHERE ($1::text IS NULL OR q.status=$1) AND strpos(lower(q.body),lower($2))>0 {filter}
       ORDER BY q."createdAt" DESC,q.id LIMIT $3 OFFSET $4"#
    );
    let mut rows: Vec<Value> = sqlx::query_scalar(&projection(&sql))
        .bind(status)
        .bind(query)
        .bind(limit + 1)
        .bind(offset)
        .fetch_all(conn)
        .await?;
    let next = (rows.len() > limit as usize).then_some(offset + limit);
    rows.truncate(limit as usize);
    Ok(json!({"questions":normalize(rows),"nextCursor":next}))
}

async fn single(conn: &mut PgConnection, segments: &[&str], params: &Params) -> Result<Value> {
    let value = match segments {
        ["", "items"] => json!({"items":items(conn,None).await?}),
        ["", "items", id, "progress"] if !id.is_empty() => progress(conn, id, true).await?,
        ["", "tasks"] => json!({"tasks":tasks(conn,None,false).await?}),
        ["", "changes"] => changes(conn, params).await?,
        ["", "questions"] => questions(conn, params).await?,
        ["", "feed"] => feed(conn, params).await?,
        ["", "practices", id] if !id.is_empty() => {
            let record = linked(conn, &format!("{PRACTICES} AND p.id=$1"), id)
                .await?
                .pop()
                .ok_or_else(|| Problem::new(404, "Public experience unavailable"))?;
            json!({"practice":record})
        }
        ["", "public-answers", id] if !id.is_empty() => {
            let answer = linked(conn, &format!("{ANSWERS} WHERE id=$1"), id)
                .await?
                .pop()
                .ok_or_else(|| Problem::new(404, "Public answer unavailable"))?;
            json!({"answer":answer})
        }
        _ => return Err(Problem::new(404, "Not found")),
    };
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decimal_cursor_has_no_sign_or_unsafe_conversions() {
        for text in ["", "-1", "+1", "01", "1.2", " 2", "9223372036854775808"] {
            assert!(decimal(text, 0, i64::MAX).is_err());
        }
        assert_eq!(
            decimal("9223372036854775807", 0, i64::MAX).unwrap(),
            i64::MAX
        );
    }

    #[test]
    fn dates_follow_node_pg_and_preserve_nested_json() {
        let input = "2024-12-21T18:22:06.002456+08:00";
        let row = normalize_dates(json!({"updatedAt":input,"cards":[{"createdAt":input}]}));
        assert_eq!(row["updatedAt"], "2024-12-21T10:22:06.002Z");
        assert_eq!(row["cards"][0]["createdAt"], input);
    }
}
