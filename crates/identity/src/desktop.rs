//! Explicit, in-memory desktop preview. No credential used here is accepted
//! by REST or MCP. Restarting this process removes every pending request and grant.
use super::*;
use axum::{Extension, body::Body, extract::DefaultBodyLimit, http::Request, response::Html};
use chrono::{DateTime, Utc};
use tower::ServiceExt;

pub(super) fn enabled(demo: bool, site: &Url) -> bool {
    env("SYMBIA_NATIVE_AUTH") == "on"
        && env("SYMBIA_ENV") != "production"
        && (demo
            || site.scheme() == "https"
            || matches!(site.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
}

pub(super) fn router(api: Router) -> Router<Auth> {
    Router::new()
        .route("/desktop/request", post(start))
        .route("/desktop/authorize/{id}", get(preview))
        .route("/desktop/approve", post(approve))
        .route(
            "/desktop/consent.js",
            get(|| async {
                (
                    [(CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("desktop.js"),
                )
            }),
        )
        .route("/desktop/connections", get(connections))
        .route("/desktop/revoke", post(revoke))
        .route("/desktop/exchange", post(exchange))
        .route("/desktop/status", get(status))
        .route("/desktop/disconnect", post(disconnect))
        .route("/desktop/attempts/search", post(search))
        .route("/desktop/attempts/{id}/record", post(record))
        .layer(DefaultBodyLimit::max(128 * 1024))
        .layer(Extension(api))
}

type Time = DateTime<Utc>;
fn until(seconds: i64) -> Time {
    Utc::now() + chrono::Duration::seconds(seconds)
}
pub(super) type Store = Arc<Mutex<Registry>>;
#[derive(Default)]
pub(super) struct Registry {
    requests: HashMap<String, Pending>,
    grants: HashMap<String, Grant>,
}
struct Pending {
    callback: String,
    challenge: String,
    session: Option<String>,
    expires: Time,
}
#[derive(Clone)]
enum Phase {
    Code {
        digest: String,
        challenge: String,
        expires: Time,
    },
    Active(String),
}
#[derive(Clone)]
struct Grant {
    owner: String,
    session: String,
    write: bool,
    expires: Time,
    phase: Phase,
}
impl Grant {
    fn live(&self) -> bool {
        self.expires > Utc::now()
            && match self.phase {
                Phase::Code { expires, .. } => expires > Utc::now(),
                Phase::Active(_) => true,
            }
    }
    fn matches(&self, hash: &str) -> bool {
        self.live() && matches!(&self.phase,Phase::Active(key) if key==hash)
    }
    fn display(&self, id: &str) -> Value {
        json!({"id":id,"owner":self.owner,"canRecord":self.write,"expiresAt":self.expires.timestamp()})
    }
}
fn denied() -> Problem {
    Problem::new(401, "desktop_authorization_required")
}
fn invalid() -> Problem {
    Problem::new(400, "invalid_desktop_request")
}
fn browser_free(h: &HeaderMap) -> Result<()> {
    if h.contains_key(COOKIE) || h.contains_key(ORIGIN) {
        return Err(denied());
    }
    Ok(())
}
fn token(h: &HeaderMap) -> Result<String> {
    browser_free(h)?;
    bearer(h, "symd_").ok_or_else(denied)
}
impl Auth {
    pub(super) fn clear_desktop_session(&self, h: &HeaderMap) {
        if self.desktop.is_none() {
            return;
        }
        let session = self.session_hash(h);
        if let Ok(mut store) = self.registry() {
            store
                .requests
                .retain(|_, r| r.session.as_ref() != Some(&session));
            store.grants.retain(|_, g| g.session != session);
        }
    }
    fn registry(&self) -> Result<std::sync::MutexGuard<'_, Registry>> {
        let mut store = self
            .desktop
            .as_ref()
            .ok_or_else(denied)?
            .lock()
            .map_err(|_| Problem::unavailable())?;
        store.requests.retain(|_, p| p.expires > Utc::now());
        store.grants.retain(|_, g| g.live());
        Ok(store)
    }
    // Check both the authorizing browser session and account on every call.
    // Read the live grant again after the query to observe a concurrent revocation.
    async fn active_desktop(&self, hash: &str) -> Result<(String, Grant, User)> {
        let (id, initial) = self
            .registry()?
            .grants
            .iter()
            .find(|(_, g)| g.matches(hash))
            .map(|(id, g)| (id.clone(), g.clone()))
            .ok_or_else(denied)?;
        let user = self.desktop_owner(&initial).await?;
        let current = self
            .registry()?
            .grants
            .get(&id)
            .filter(|g| g.matches(hash))
            .cloned()
            .ok_or_else(denied)?;
        Ok((id, current, user))
    }
    async fn desktop_owner(&self, g: &Grant) -> Result<User> {
        let row=sqlx::query("SELECT u.id,u.name,u.avatar,u.banned,u.role FROM users u JOIN auth_sessions s ON s.owner_id=u.id
            WHERE s.digest=$1 AND s.expires_at>clock_timestamp() AND u.id=$2 AND NOT u.banned")
            .bind(&g.session).bind(&g.owner).fetch_optional(&self.pool).await?.ok_or_else(denied)?;
        let u = user_from(&row)?;
        if !self.accepts(&u.id) {
            return Err(denied());
        }
        Ok(u)
    }
    pub(super) async fn desktop_identity(&self, hash: &str) -> Result<Option<Identity>> {
        let (id, g, user) = self.active_desktop(hash).await?;
        let mut scopes = vec!["attempt:read".into()];
        if g.write {
            scopes.push("attempt:write".into())
        }
        Ok(Some(Identity {
            user,
            scopes: Some(scopes),
            token_id: Some(id),
            space: default_space(),
        }))
    }
}
fn callback(raw: &str) -> bool {
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    url.port().is_some_and(|p| {
        p >= 1024
            && ["127.0.0.1", "127.0.0.2"]
                .iter()
                .any(|ip| raw == format!("http://{ip}:{p}/symbia-callback"))
    })
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Start {
    callback: String,
    challenge: String,
}
async fn start(
    State(a): State<Auth>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    browser_free(&h)?;
    let request: Start = serde_json::from_value(body).map_err(|_| invalid())?;
    if h.contains_key(AUTHORIZATION) || !nonce(&request.challenge) || !callback(&request.callback) {
        return Err(invalid());
    }
    let mut registry = a.registry()?;
    if registry.requests.len() >= 512 {
        return Err(Problem::new(429, "Too many pending authorizations"));
    }
    let id = secret();
    registry.requests.insert(
        id.clone(),
        Pending {
            callback: request.callback,
            challenge: request.challenge,
            session: None,
            expires: until(180),
        },
    );
    Ok(Json(json!({"request":id})))
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
fn page(title: &str, body: &str) -> Html<String> {
    Html(format!(
        r#"<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title} · 共栖</title><style>
body{{margin:clamp(1rem,8vh,6rem) auto;max-width:39rem;padding:1.4rem;background:#f5f4ed;color:#193b33;font:17px/1.72 system-ui,sans-serif;overflow-wrap:anywhere}}
article{{padding:1.25rem;border:1px solid #c2d7ce;border-radius:12px;background:#fff;margin:1.2rem 0}}
h1{{font-size:1.7rem;line-height:1.3}}code{{font:700 1.3rem monospace;letter-spacing:.12em}}a{{color:#086557}}
button{{border:1px solid #095e52;background:#095e52;color:white;font:inherit;border-radius:7px;margin:.7rem .6rem 0 0;cursor:pointer;padding:.45rem .8rem}}
button+button{{background:white;color:#095e52}}button:focus-visible,a:focus-visible{{outline:3px solid #dc9d2a}}input{{width:1.1rem;height:1.1rem}}</style>
<main><strong>共栖　Symbia · Desktop</strong><h1>{title}</h1>{body}<p role="status" id="status"></p></main>
<script src="/desktop/consent.js" defer></script></html>"#
    ))
}
async fn preview(
    State(a): State<Auth>,
    Path(id): Path<String>,
    h: HeaderMap,
) -> Result<Html<String>> {
    if !nonce(&id) || h.contains_key(AUTHORIZATION) {
        return Err(invalid());
    }
    let Ok(user) = a.member(&h).await else {
        return Ok(page(
            "请先登录网站",
            "在同一浏览器中<a target=\"_blank\" rel=\"noopener\" href=\"/settings\">打开共栖并登录</a>，然后回到此页重新加载。<p>Sign in on this site, then reload this page.</p>",
        ));
    };
    let mut store = a.registry()?;
    let request = store.requests.get_mut(&id).ok_or_else(denied)?;
    let session = a.session_hash(&h);
    if request.session.as_ref().is_some_and(|s| s != &session) {
        return Err(denied());
    }
    request.session = Some(session);
    Ok(page(
        "连接桌面端 · Connect desktop",
        &format!(
            r#"<p>{} · {} ({})</p><article data-request="{}"><strong>确认桌面窗口也显示 <code>{}</code></strong>
<p>Compare this code in the desktop app. 只在你刚发起连接且两边代码相同时同意。请求截至 {} UTC。</p>
<p>允许查看此账号的私密尝试及步骤。Read your private attempts.</p>
<label><input type="checkbox" id="write">也允许记录本人尝试的步骤及结果 · Record steps and outcomes</label>
<p>同意后 10 分钟失效，最迟 {} UTC。Expires 10 minutes after approval. 不允许读取其他经验、发布、调用模型或管理账号。</p>
<button data-do="approve">同意 · Allow</button><button data-do="deny">拒绝 · Deny</button></article>
<a href="/desktop/connections">查看和撤销桌面连接 · Revoke access</a>"#,
            esc(&a.origin),
            esc(&user.name),
            esc(&user.id),
            id,
            &id[..8],
            request.expires.format("%Y-%m-%d %H:%M:%S"),
            (request.expires + chrono::Duration::minutes(10)).format("%Y-%m-%d %H:%M:%S")
        ),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Decision {
    request: String,
    approve: bool,
    write: bool,
}
async fn approve(
    State(a): State<Auth>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let input: Decision = serde_json::from_value(body).map_err(|_| invalid())?;
    let (_tx, user) = a.session_transaction(&h).await?;
    let session = a.session_hash(&h);
    let mut store = a.registry()?;
    if store
        .requests
        .get(&input.request)
        .and_then(|p| p.session.as_ref())
        != Some(&session)
    {
        return Err(denied());
    }
    let request = store.requests.remove(&input.request).ok_or_else(denied)?;
    if !input.approve {
        return Ok(Json(json!({"denied":true})));
    }
    if store.grants.len() >= 512 {
        return Err(Problem::new(429, "Too many active grants"));
    }
    let code = secret();
    store.grants.insert(
        secret(),
        Grant {
            owner: user.id,
            session,
            write: input.write,
            expires: until(600),
            phase: Phase::Code {
                digest: digest(&code),
                challenge: request.challenge,
                expires: until(60),
            },
        },
    );
    Ok(Json(
        json!({"callback":format!("{}?ref={code}",request.callback)}),
    ))
}
async fn connections(State(a): State<Auth>, h: HeaderMap) -> Result<Html<String>> {
    let user = a.member(&h).await?;
    let mut list = format!(
        "<p>{} · {} ({})</p>",
        esc(&a.origin),
        esc(&user.name),
        esc(&user.id)
    );
    let mut count = 0;
    for (id, grant) in &a.registry()?.grants {
        if grant.owner != user.id {
            continue;
        }
        count += 1;
        let (scope, button) = if grant.write {
            (
                "读取与记录 · Read and record",
                r#"<button data-do="read">撤销记录权限 · Read only</button>"#,
            )
        } else {
            ("只读 · Read only", "")
        };
        list.push_str(&format!(r#"<article data-grant="{id}">桌面连接 <code>{}</code><p>{scope}<br>失效时间 · Expires {} UTC</p>{button}<button data-do="revoke">断开 · Disconnect</button></article>"#,&id[..8],grant.expires.format("%Y-%m-%d %H:%M:%S")));
    }
    if count == 0 {
        list.push_str("<p>此账号没有桌面连接。No desktop connections.</p>")
    }
    Ok(page("桌面连接 · Connections", &list))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Revoke {
    id: String,
    read_only: bool,
}
async fn revoke(
    State(a): State<Auth>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let input: Revoke = serde_json::from_value(body).map_err(|_| invalid())?;
    let (_tx, user) = a.session_transaction(&h).await?;
    let mut store = a.registry()?;
    let g = store
        .grants
        .get_mut(&input.id)
        .filter(|g| g.owner == user.id)
        .ok_or_else(denied)?;
    if input.read_only {
        g.write = false
    } else {
        store.grants.remove(&input.id);
    }
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Exchange {
    reference: String,
    verifier: String,
}
async fn exchange(
    State(a): State<Auth>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    browser_free(&h)?;
    let input: Exchange = serde_json::from_value(body).map_err(|_| invalid())?;
    if h.contains_key(AUTHORIZATION) || !nonce(&input.reference) || !nonce(&input.verifier) {
        return Err(invalid());
    }
    let challenge = digest(&input.verifier);
    let reference = digest(&input.reference);
    let matching = |g: &Grant| matches!(&g.phase,Phase::Code{digest,challenge:c,..}if digest==&reference && c==&challenge);
    let (id, g) = a
        .registry()?
        .grants
        .iter()
        .find(|(_, g)| matching(g))
        .map(|(id, g)| (id.clone(), g.clone()))
        .ok_or_else(denied)?;
    a.desktop_owner(&g).await?;
    let mut store = a.registry()?;
    let grant = store
        .grants
        .get_mut(&id)
        .filter(|g| matching(g))
        .ok_or_else(denied)?;
    let raw = format!("symd_{}", secret());
    grant.phase = Phase::Active(digest(&raw));
    Ok(Json(json!({"access":raw,"connection":grant.display(&id)})))
}
async fn status(State(a): State<Auth>, h: HeaderMap) -> Result<Json<Value>> {
    let (id, g, _) = a.active_desktop(&token(&h)?).await?;
    Ok(Json(g.display(&id)))
}
async fn disconnect(
    State(a): State<Auth>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    if body != json!({}) {
        return Err(invalid());
    }
    let hash = token(&h)?;
    a.registry()?.grants.retain(|_, g| !g.matches(&hash));
    Ok(Json(json!({"ok":true})))
}
async fn search(
    State(a): State<Auth>,
    Extension(api): Extension<Router>,
    h: HeaderMap,
    Json(data): Json<Value>,
) -> Result<Response> {
    forward(&a, api, &h, "/attempts/search", data, None).await
}
async fn record(
    State(a): State<Auth>,
    Extension(api): Extension<Router>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(data): Json<Value>,
) -> Result<Response> {
    if !(1..=100).contains(&id.len())
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
    {
        return Err(invalid());
    }
    let key = h
        .get("idempotency-key")
        .and_then(|s| s.to_str().ok())
        .filter(|s| nonce(s))
        .ok_or_else(invalid)?;
    if h.get_all("idempotency-key").iter().count() != 1
        || data.as_object().is_none_or(|v| {
            v.keys()
                .any(|k| !matches!(k.as_str(), "expectedRevision" | "steps" | "outcome"))
                || !v.contains_key("expectedRevision")
                || v.len() < 2
        })
    {
        return Err(invalid());
    }
    forward(
        &a,
        api,
        &h,
        &format!("/attempts/{id}/record"),
        data,
        Some(key),
    )
    .await
}
struct PendingProof<'a>(&'a Auth, String);
impl Drop for PendingProof<'_> {
    fn drop(&mut self) {
        if let Ok(mut map) = self.0.proofs.lock() {
            map.remove(&self.1);
        }
    }
}
async fn forward(
    a: &Auth,
    api: Router,
    h: &HeaderMap,
    path: &str,
    data: Value,
    key: Option<&str>,
) -> Result<Response> {
    let hash = token(h)?;
    let (_, grant, _) = a.active_desktop(&hash).await?;
    if key.is_some() && !grant.write {
        return Err(Problem::new(403, "read_only"));
    }
    let proof = PendingProof(a, format!("Internal {}", secret()));
    a.proofs
        .lock()
        .map_err(|_| Problem::unavailable())?
        .insert(proof.1.clone(), ProofTarget::Desktop(hash.clone()));
    let mut request = Request::post(format!("/api/v1{path}"))
        .header(CONTENT_TYPE, "application/json")
        .header(AUTHORIZATION, &proof.1);
    if let Some(key) = key {
        request = request.header("idempotency-key", key)
    }
    let request = request
        .body(Body::from(data.to_string()))
        .map_err(|_| invalid())?;
    let response = api
        .oneshot(request)
        .await
        .unwrap_or_else(|never| match never {});
    // Do not return private content if the grant disappeared during execution.
    a.active_desktop(&hash).await?;
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn loopback_callback_is_literal_and_has_no_query() {
        for url in [
            "http://127.0.0.1:40000/symbia-callback",
            "http://127.0.0.2:40000/symbia-callback",
        ] {
            assert!(callback(url));
        }
        for url in [
            "http://localhost:40000/symbia-callback",
            "http://127.0.0.1:80/symbia-callback",
            "https://127.0.0.1:40000/symbia-callback",
            "http://127.0.0.1:40000/symbia-callback?ref=x",
            "http://127.0.0.1:40000/symbia-callback#x",
            "http://example.org:40000/symbia-callback",
        ] {
            assert!(!callback(url));
        }
    }
    #[test]
    fn code_and_grant_expire_independently() {
        let hash = digest("fixture");
        let mut g = Grant {
            owner: "alice".into(),
            session: secret(),
            write: true,
            expires: until(600),
            phase: Phase::Code {
                digest: hash.clone(),
                challenge: secret(),
                expires: until(-1),
            },
        };
        assert!(!g.live());
        assert!(!g.matches(&hash));
        g.phase = Phase::Active(hash.clone());
        assert!(g.matches(&hash));
        g.expires = until(-1);
        assert!(!g.matches(&hash));
    }
}
