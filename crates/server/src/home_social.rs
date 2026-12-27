//! The bell is a small browser-session projection. Older message bodies
//! require a checked account header and an owner-scoped cursor.
use super::*;

fn private(body: Value) -> Response {
    ([(header::CACHE_CONTROL, "private, no-store")], Json(body)).into_response()
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct MarkRead {
    id: String,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct History {
    before: String,
    #[serde(default)]
    unread: bool,
}

pub(super) async fn inbox(State(site): State<Site>, req: Request) -> Result<Response> {
    if req.method() == Method::GET && req.uri().query().is_some() {
        let owner = home_insights::account(&site, req.headers()).await?.user.id;
        let axum::extract::Query(query) = axum::extract::Query::<History>::try_from_uri(req.uri())
            .map_err(|_| Problem::invalid())?;
        check(
            !query.before.is_empty() && query.before.len() <= 160,
            400,
            "Invalid notification cursor",
        )?;
        let (notifications, next) = symbia_app::notification_page(
            &mut *site.pool.acquire().await?,
            &owner,
            Some(&query.before),
            query.unread,
        )
        .await?;
        return Ok(private(
            json!({"notifications":notifications,"noticeCursor":next}),
        ));
    }
    let user = if req.method() == Method::POST {
        let member = home_insights::account(&site, req.headers()).await?;
        let body = axum::body::to_bytes(req.into_body(), 512)
            .await
            .map_err(|_| Problem::invalid())?;
        let MarkRead { id } = serde_json::from_slice(&body).map_err(|_| Problem::invalid())?;
        check(
            !id.is_empty() && id.len() <= 160,
            400,
            "Invalid notification",
        )?;
        sqlx::query("UPDATE notices SET seen=true WHERE id=$1 AND owner=$2")
            .bind(id)
            .bind(&member.user.id)
            .execute(&site.pool)
            .await?;
        member.user
    } else {
        let headers = req.headers();
        check(
            !site.readonly
                && !headers.contains_key(header::AUTHORIZATION)
                && header_value(headers, "sec-fetch-site").is_none_or(|v| v == "same-origin"),
            403,
            "Browser only",
        )?;
        let Some(member) = site
            .auth
            .resolve(headers)
            .await?
            .filter(|m| m.scopes.is_none() && !m.user.banned)
        else {
            return Ok(private(json!({})));
        };
        member.user
    };
    // The latest visible notification can change even when the unread
    // total stays the same. Match notification_page's order for ties.
    let mut db = site.pool.acquire().await?;
    let (count, latest, revision): (i64, Option<String>, String) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM notices n JOIN items i ON n.item=i.id
            WHERE n.owner=$1 AND NOT n.seen AND i.status NOT IN ('withdrawn','draft')),
            (SELECT n.id FROM notices n JOIN items i ON n.item=i.id
             WHERE n.owner=$1 AND i.status NOT IN ('withdrawn','draft')
             ORDER BY n.created_at DESC,n.id DESC LIMIT 1),
            (SELECT model_policy_revision::text FROM users WHERE id=$1)",
    )
    .bind(&user.id)
    .fetch_one(&mut *db)
    .await?;
    let reviews = symbia_app::pending::summary(&mut db, &user.id).await?;
    let mut result = json!({"id":user.id,"admin":user.role=="admin","unread":count,
        "latestNoticeId":latest,"drafts":reviews.drafts,"pendingCount":reviews.pending,
        "experienceRevision":revision});
    if !reviews.later.is_empty() {
        result["later"] = json!(reviews.later);
    }
    Ok(private(result))
}

// Only the signed-in account's relationships. Never accept another owner ID.
pub(super) async fn people(State(site): State<Site>, headers: HeaderMap) -> Result<Response> {
    let owner = home_insights::account(&site, &headers).await?.user.id;
    let people: Vec<Value> = sqlx::query_scalar(
        "WITH people AS (
          SELECT target AS id, true AS following FROM marks WHERE owner=$1 AND kind='creator'
          UNION ALL
          SELECT owner AS id, false AS following FROM marks WHERE target=$1 AND kind='creator'
        )
        SELECT jsonb_build_object('id',u.id,'name',u.name,'avatar',u.avatar,'bio',u.bio,
          'following',bool_or(p.following),'follower',bool_or(NOT p.following),
          'canFollow', EXISTS(SELECT FROM items WHERE author=u.id AND status NOT IN ('draft','withdrawn'))
            OR EXISTS(SELECT FROM comments c JOIN items i ON i.id=c.item WHERE c.author=u.id AND i.status NOT IN ('draft','withdrawn'))
            OR EXISTS(SELECT FROM practices WHERE author=u.id AND NOT withdrawn))
        FROM people p JOIN users u ON p.id=u.id
        WHERE NOT u.banned AND u.id<>$1 AND u.id<>'symbia'
        GROUP BY u.id ORDER BY u.name,u.id"
    ).bind(&owner).fetch_all(&site.pool).await?;
    Ok(private(json!({"people":people})))
}
