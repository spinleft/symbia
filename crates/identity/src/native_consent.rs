//! The system browser confirms a native login. Its URL contains only a public
//! request ID. The code, device credentials and API session never travel in URLs.
use super::*;
use axum::{extract::DefaultBodyLimit, response::Html};

pub(super) fn router() -> Router<Auth> {
    Router::new()
        .route("/native/authorize/{id}", get(authorize))
        .route("/native/github/{id}", get(github))
        .route("/native/approve", post(approve))
        .route(
            "/native/consent.js",
            get(|| async {
                (
                    [(CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("native_consent.js"),
                )
            }),
        )
        .layer(DefaultBodyLimit::max(2048))
        .route_layer(axum::middleware::from_fn(no_query))
}

fn expired() -> Problem {
    Problem::new(410, "native_request_expired")
}

// Check again after the GitHub exchange. Never hold a lock over an HTTP call.
pub(super) async fn pending(tx: &mut PgConnection, id: &str) -> Result<String> {
    if !nonce(id) {
        return Err(Problem::invalid());
    }
    sqlx::query_scalar(
        "SELECT code_hash FROM native_logins WHERE id=$1 AND code_hash IS NOT NULL
         AND NOT denied AND attempts<5 AND approved_session IS NULL
         AND device_session IS NULL AND expires_at>clock_timestamp() FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(tx)
    .await?
    .ok_or_else(expired)
}

async fn browser_session(a: &Auth, h: &HeaderMap) -> Result<(SessionTx, User)> {
    let (mut tx, user) = a.session_transaction(h).await?;
    let ordinary = sqlx::query_scalar::<_, bool>(
        "SELECT NOT native_device AND parent_digest IS NULL FROM auth_sessions WHERE digest=$1",
    )
    .bind(a.session_hash(h))
    .fetch_one(&mut *tx)
    .await?;
    if !ordinary {
        return Err(Problem::new(403, "browser_session_required"));
    }
    Ok((tx, user))
}

fn esc(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn page(body: &str) -> Html<String> {
    Html(format!(
        r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
<title>登录共栖应用</title><link rel="icon" href="/mark.svg">
<link rel="stylesheet" href="/connect/consent.css"></head><body>
<main class="consent-page"><header><span class="brand"><img src="/mark.svg" alt="">Symbia</span></header>
<section class="consent-box"><h1>登录共栖应用</h1>{body}
<p class="consent-notice" id="status" role="status"></p></section></main>
<script src="/native/consent.js" defer></script></body></html>"#
    ))
}

pub(super) fn unavailable() -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        page("<p>此站点暂时无法使用 GitHub 登录。请联系站点管理员。</p>"),
    )
        .into_response()
}

fn inactive() -> Response {
    (
        StatusCode::GONE,
        page("<p>登录请求已过期或已处理。请返回应用查看登录状态，或重新发起登录。</p>"),
    )
        .into_response()
}

pub(super) fn failed(a: &Auth, id: &str) -> Result<Response> {
    set_cookie(
        redirect(&format!("/native/authorize/{id}")),
        a.cookie("native_failed", id, 60),
    )
}

async fn authorize(
    State(a): State<Auth>,
    Path(id): Path<String>,
    h: HeaderMap,
) -> Result<Response> {
    if h.contains_key(AUTHORIZATION) || !nonce(&id) {
        return Err(Problem::invalid());
    }
    if let Err(err) = pending(&mut *a.pool.acquire().await?, &id).await {
        if err.status == 410 {
            return Ok(inactive());
        }
        return Err(err);
    }
    if cookie(&h, &a.name("native_failed")) == Some(&id) {
        let retry = page(&format!(
            r#"<p>GitHub 登录已取消或未成功。应用尚未获得授权。</p>
<p id="login"><a href="/native/authorize/{id}">返回并重新核对账号</a></p>"#
        ));
        return set_cookie(retry, a.cookie("native_failed", "", 0));
    }
    let user = match browser_session(&a, &h).await {
        Ok((_, user)) => user,
        Err(err) if err.status == 403 => {
            return Ok(page(&format!(
                r#"<p>请先登录共栖网站，再输入应用显示的登录码。只有在自己的设备上发起登录时才继续。</p>
<div class="consent-actions"><button id="github" data-request="{id}"
 type="submit" disabled>使用 GitHub 登录</button></div>
<noscript>请启用浏览器脚本以登录和授权应用。</noscript>"#
            )).into_response());
        }
        Err(err) => return Err(err),
    };
    Ok(page(&format!(
        r#"<p>授权后，应用可使用你的账号查看私密内容、编辑、发布和管理设置，并在这台设备上保持登录。</p>
<section id="decision" data-request="{id}" data-account="{account}">
<div class="consent-facts"><span>网站</span><span>{site}</span>
<span>账号</span><span><bdi>{name}</bdi> · {account}</span></div>
<p id="login"><a href="/native/github/{id}">切换 GitHub 账号</a></p>
<label class="consent-space">应用中显示的 8 位登录码
<input id="code" type="text" spellcheck="false" autocapitalize="characters" autocomplete="off"
 maxlength="16" aria-describedby="warning"></label>
<p id="warning">只输入你在自己设备上发起登录时看到的码。不要使用别人发来的码，也不要把登录码告诉他人。</p>
<div class="consent-actions"><button type="button" id="deny" disabled>拒绝</button>
<button type="submit" id="allow" disabled>授权登录</button></div>
<noscript>请启用浏览器脚本以确认登录。当前尚未授权。</noscript></section>"#,
        site = esc(&a.origin),
        account = esc(&user.id),
        name = esc(&user.name),
    )).into_response())
}

async fn github(State(a): State<Auth>, Path(id): Path<String>, h: HeaderMap) -> Result<Response> {
    match providers::begin_flow(a, "github".into(), h, Some(id)).await {
        Err(err) if err.status == 410 => Ok(inactive()),
        result => result,
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Decision {
    id: String,
    code: String,
    approve: bool,
}

async fn approve(
    State(a): State<Auth>,
    h: HeaderMap,
    Json(input): Json<Decision>,
) -> Result<Json<Value>> {
    if h.get_all(ORIGIN).iter().count() != 1
        || h[ORIGIN].to_str().ok() != Some(a.origin.as_str())
        || h.get_all("sec-fetch-site")
            .iter()
            .any(|v| v != "same-origin")
    {
        return Err(Problem::new(403, "Invalid origin"));
    }
    // A different tab may have switched accounts after this page was shown.
    // session_transaction compares this header to the locked session owner.
    if !h.contains_key("x-symbia-account") {
        return Err(Problem::new(409, "Account changed"));
    }
    let (mut tx, user) = browser_session(&a, &h).await?;
    let expected = pending(&mut tx, &input.id).await?;
    let mut code = input.code.to_ascii_uppercase();
    code.retain(|ch| !ch.is_ascii_whitespace() && ch != '-');
    if input.approve && digest(&code) != expected {
        let denied: bool = sqlx::query_scalar(
            "UPDATE native_logins SET attempts=attempts+1, denied=attempts+1>=5
             WHERE id=$1 RETURNING denied",
        )
        .bind(input.id)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        return Err(if denied {
            expired()
        } else {
            Problem::new(400, "invalid_code")
        });
    }
    sqlx::query(
        "UPDATE native_logins SET denied=NOT $2, approved_session=CASE WHEN $2 THEN $3 END,
         first_login=$2 AND first_login AND first_login_owner IS NOT DISTINCT FROM $4
         WHERE id=$1 AND expires_at>clock_timestamp() RETURNING id",
    )
    .bind(input.id)
    .bind(input.approve)
    .bind(a.session_hash(&h))
    .bind(user.id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(expired)?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true,"approved":input.approve})))
}
