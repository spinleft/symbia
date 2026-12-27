//! Browser sessions, scoped REST grants and resource-bound MCP authorization.
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header::*},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::{RngCore, rngs::OsRng};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool, Row};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use symbia_contracts::{Problem, Result};
use url::Url;

mod connections;
mod desktop;
mod native;
mod native_consent;
mod oauth;
mod providers;
mod remote;

pub use connections::{Connection, LOCAL_INTERACTIVE, MonthlyLimit, Provider};

const SCOPES: [&str; 7] = [
    "read",
    "draft:create",
    "tasks",
    "experience:read",
    "experience:write",
    "attempt:read",
    "attempt:write",
];
const TTL: u32 = 30 * 24 * 60 * 60;
type SessionTx = sqlx::Transaction<'static, sqlx::Postgres>;

#[derive(Clone)]
pub struct Auth {
    pool: PgPool,
    origin: String,
    demo: bool,
    secure: bool,
    config: Arc<connections::Config>,
    // Internal references are random, valid once, and never cross the network.
    proofs: Arc<Mutex<HashMap<String, ProofTarget>>>,
    desktop: Option<desktop::Store>,
}

enum ProofTarget {
    Mcp(String),
    Desktop(String),
}

#[derive(Clone, Serialize, Debug)]
pub struct User {
    pub id: String,
    pub name: String,
    pub avatar: Option<String>,
    pub role: String,
    pub banned: bool,
}

#[derive(Clone, Debug)]
pub struct Identity {
    pub user: User,
    pub scopes: Option<Vec<String>>,
    pub token_id: Option<String>,
    pub space: String,
}

const PERSONAL: &str = "personal";
fn default_space() -> String {
    PERSONAL.into()
}
fn digest(s: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(s.as_bytes()))
}
fn secret() -> String {
    let mut data = [0u8; 32];
    OsRng.fill_bytes(&mut data);
    URL_SAFE_NO_PAD.encode(data)
}
fn nonce(s: &str) -> bool {
    s.len() == 43
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}
fn bearer(headers: &HeaderMap, prefix: &str) -> Option<String> {
    let mut values = headers.get_all(AUTHORIZATION).iter();
    let (scheme, token) = values.next()?.to_str().ok()?.split_once(' ')?;
    if values.next().is_some()
        || !scheme.eq_ignore_ascii_case("bearer")
        || !nonce(token.strip_prefix(prefix)?)
    {
        return None;
    }
    Some(digest(token))
}
fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|h| h.to_str().ok())
        .flat_map(|h| h.split(';'))
        .filter_map(|kv| kv.trim().split_once('='))
        .filter_map(|(k, v)| (k == name).then_some(v));
    let value = values.next()?;
    // Ambiguous cookies must not select one of several browser identities or
    // trigger the demo's automatic login for browsers without a session.
    Some(if values.next().is_none() { value } else { "" })
}
fn set_cookie(response: impl IntoResponse, value: String) -> Result<Response> {
    let mut res = response.into_response();
    res.headers_mut().append(
        SET_COOKIE,
        value.parse().map_err(|_| Problem::unavailable())?,
    );
    Ok(res)
}
fn redirect(url: &str) -> Response {
    (StatusCode::FOUND, [(LOCATION, url)]).into_response()
}
fn valid_text(s: &str, max: usize) -> bool {
    !s.is_empty() && s.encode_utf16().count() <= max
}
fn unique(scopes: Vec<String>) -> Vec<String> {
    let mut seen = Vec::new();
    for scope in scopes {
        if !seen.contains(&scope) {
            seen.push(scope)
        }
    }
    seen
}
fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_default().trim().to_owned()
}

fn user_from(row: &sqlx::postgres::PgRow) -> Result<User> {
    Ok(User {
        id: row.try_get("id")?,
        name: row.try_get("name")?,
        avatar: row.try_get("avatar")?,
        role: row.try_get("role")?,
        banned: row.try_get("banned")?,
    })
}

impl Auth {
    pub fn is_demo(&self) -> bool {
        self.demo
    }
    pub fn new(pool: PgPool, origin: &str, demo: bool) -> Result<Self> {
        let site = Url::parse(origin).map_err(|_| Problem::new(500, "Invalid SITE_URL"))?;
        if !matches!(site.scheme(), "http" | "https")
            || !site.username().is_empty()
            || site.password().is_some()
        {
            return Err(Problem::new(500, "Invalid SITE_URL"));
        }
        if demo && env("SYMBIA_ENV") == "production" {
            return Err(Problem::new(500, "Demo is local only"));
        }
        Ok(Self {
            pool,
            origin: site.origin().ascii_serialization(),
            demo,
            secure: site.scheme() == "https",
            proofs: Default::default(),
            desktop: desktop::enabled(demo, &site).then(Default::default),
            config: Arc::new(connections::Config::new(demo)?),
        })
    }
    fn secure_or_loopback(&self) -> bool {
        self.secure
            || Url::parse(&self.origin).is_ok_and(|site| {
                matches!(site.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
            })
    }
    pub fn native_sessions_enabled(&self) -> bool {
        !self.demo && self.secure_or_loopback()
    }
    pub fn mcp_resource(&self) -> Option<String> {
        self.secure_or_loopback()
            .then(|| format!("{}/mcp", self.origin))
    }

    /// Use only the configured site origin. The caller receives public artifacts,
    /// never the instance secret or a general-purpose signing capability.
    pub fn agent_release(&self) -> Result<symbia_mcp::release::Catalog> {
        use symbia_mcp::release::Catalog;
        match &self.config.master {
            Some(master) => Catalog::for_instance(&self.origin, master),
            None => Catalog::build(&self.origin, None),
        }
        .map_err(|_| Problem::new(500, "Cannot build Agent release"))
    }

    fn accepts(&self, id: &str) -> bool {
        if self.demo {
            matches!(id, "alice" | "bob" | "carol")
        } else {
            id.strip_prefix("gh-")
                .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        }
    }
    fn name(&self, key: &str) -> String {
        format!("{}symbia_{key}", if self.secure { "__Host-" } else { "" })
    }
    fn cookie(&self, key: &str, value: &str, age: u32) -> String {
        format!(
            "{}={value}; Max-Age={age}; Path=/; HttpOnly; SameSite=Lax{}",
            self.name(key),
            if self.secure { "; Secure" } else { "" }
        )
    }
    fn session_hash(&self, h: &HeaderMap) -> String {
        digest(cookie(h, &self.name("sid")).unwrap_or_default())
    }
    async fn login(&self, h: &HeaderMap, id: &str) -> Result<Option<(Identity, String)>> {
        if !self.accepts(id) {
            return Ok(None);
        }
        let mut tx = self.pool.begin().await?;
        let Some(row) =
            sqlx::query("SELECT id,name,avatar,role,banned FROM users WHERE id=$1 AND NOT banned")
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?
        else {
            return Ok(None);
        };
        let user = user_from(&row)?;
        let raw = secret();
        sqlx::query("DELETE FROM auth_sessions WHERE digest=$1 OR expires_at<=now()")
            .bind(self.session_hash(h))
            .execute(&mut *tx)
            .await?;
        sqlx::query("INSERT INTO auth_sessions(digest,owner_id,expires_at) VALUES($1,$2,now()+interval '720 hours')")
            .bind(digest(&raw)).bind(id).execute(&mut *tx).await?;
        tx.commit().await?;
        self.clear_desktop_session(h);
        Ok(Some((
            Identity {
                user,
                scopes: None,
                token_id: None,
                space: default_space(),
            },
            self.cookie("sid", &raw, TTL),
        )))
    }
    fn as_identity(&self, record: Option<sqlx::postgres::PgRow>) -> Result<Option<Identity>> {
        let Some(row) = record else { return Ok(None) };
        let user = user_from(&row)?;
        if !self.accepts(&user.id) {
            return Ok(None);
        }
        let scopes: Option<Vec<String>> = row.try_get("scopes")?;
        let token_id: Option<String> = row.try_get("token_id")?;
        // Never reinterpret an old credential for a different library as
        // permission to read all of the owner's personal experiences.
        let space: String = row.try_get("space")?;
        if space != PERSONAL
            || scopes.is_some() != token_id.is_some()
            || scopes
                .as_ref()
                .is_some_and(|v| v.is_empty() || v.iter().any(|s| !SCOPES.contains(&s.as_str())))
        {
            return Ok(None);
        }
        Ok(Some(Identity {
            user,
            scopes,
            token_id,
            space,
        }))
    }
    async fn lookup(&self, access: &str) -> Result<Option<Identity>> {
        let row=sqlx::query("SELECT u.id,u.name,u.role,u.banned,u.avatar,g.id AS token_id,g.scopes,g.space FROM mcp_grants g
            JOIN users u ON u.id=g.owner_id WHERE g.access_hash=$1 AND g.resource=$2
            AND g.access_expires>now() AND g.expires_at>now() AND NOT u.banned")
            .bind(access).bind(self.mcp_resource()).fetch_optional(&self.pool).await?;
        self.as_identity(row)
    }
    pub async fn resolve(&self, h: &HeaderMap) -> Result<Option<Identity>> {
        if let Some(header) = h.get(AUTHORIZATION) {
            let proof = header
                .to_str()
                .ok()
                .filter(|s| s.starts_with("Internal "))
                .and_then(|s| self.proofs.lock().ok()?.remove(s));
            if let Some(target) = proof {
                return match target {
                    ProofTarget::Mcp(hash) => self.lookup(&hash).await,
                    ProofTarget::Desktop(hash) => self.desktop_identity(&hash).await,
                };
            }
            let Some(token) = bearer(h, "sym_") else {
                return Ok(None);
            };
            let row=sqlx::query("SELECT u.id,u.name,u.role,u.banned,u.avatar,t.id AS token_id,t.scopes,t.space FROM auth_tokens t
                JOIN users u ON u.id=t.owner_id WHERE t.digest=$1").bind(token).fetch_optional(&self.pool).await?;
            return self.as_identity(row);
        }
        if matches!(cookie(h, &self.name("sid")), None | Some("out")) {
            return Ok(None);
        }
        let row=sqlx::query("SELECT u.id,u.name,u.role,u.banned,u.avatar,NULL::text AS token_id,NULL::text[] AS scopes,'personal'::text AS space
             FROM auth_sessions s JOIN users u ON u.id=s.owner_id WHERE s.digest=$1 AND s.expires_at>now()")
            .bind(self.session_hash(h)).fetch_optional(&self.pool).await?;
        self.as_identity(row)
    }
    pub async fn resolve_state(&self, h: &HeaderMap) -> Result<(Option<Identity>, Option<String>)> {
        if self.demo
            && !h.contains_key(AUTHORIZATION)
            && cookie(h, &self.name("sid")).is_none()
            && let Some((identity, cookie)) = self.login(h, "alice").await?
        {
            return Ok((Some(identity), Some(cookie)));
        }
        Ok((self.resolve(h).await?, None))
    }
    async fn member(&self, h: &HeaderMap) -> Result<User> {
        self.resolve(h)
            .await?
            .filter(|i| i.scopes.is_none() && !i.user.banned)
            .map(|i| i.user)
            .ok_or_else(|| Problem::new(403, "session_required"))
    }
    // Serialize consent and credential writes with revocation. Recheck the
    // browser session under lock, including after any external provider call.
    async fn session_transaction(&self, h: &HeaderMap) -> Result<(SessionTx, User)> {
        let denied = || Problem::new(403, "session_required");
        if h.contains_key(AUTHORIZATION) || !cookie(h, &self.name("sid")).is_some_and(nonce) {
            return Err(denied());
        }
        let mut tx = self.pool.begin().await?;
        let row = sqlx::query(
            "SELECT u.id,u.name,u.avatar,u.role,u.banned FROM users u
             JOIN auth_sessions s ON s.owner_id=u.id
             WHERE s.digest=$1 AND s.expires_at>clock_timestamp() AND NOT u.banned
             FOR NO KEY UPDATE OF u FOR SHARE OF s",
        )
        .bind(self.session_hash(h))
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(denied)?;
        let user = user_from(&row)?;
        if !self.accepts(&user.id) {
            return Err(denied());
        }
        if h.contains_key("x-symbia-account")
            && (h.get_all("x-symbia-account").iter().count() != 1
                || h["x-symbia-account"].to_str().ok() != Some(user.id.as_str()))
        {
            return Err(Problem::new(409, "Account changed"));
        }
        Ok((tx, user))
    }
    pub async fn tokens(&self, owner: &str) -> Result<Value> {
        let mut rows: Vec<Value> = sqlx::query_scalar(
            "SELECT json_build_object('id',id,'name',name,'scopes',scopes,'space',space)
            FROM auth_tokens WHERE owner_id=$1 ORDER BY name,id",
        )
        .bind(owner)
        .fetch_all(&self.pool)
        .await?;
        let grants:Vec<Value>=sqlx::query_scalar("SELECT json_build_object('id',g.id,'name',c.name,'scopes',g.scopes,'space',g.space,
            'kind','oauth','expiresAt',to_char(g.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'))
            FROM mcp_grants g JOIN mcp_clients c ON c.id=g.client_id WHERE g.owner_id=$1 AND g.expires_at>now() ORDER BY c.name,g.id")
            .bind(owner).fetch_all(&self.pool).await?;
        rows.extend(grants);
        Ok(Value::Array(rows))
    }
}

async fn demo(State(a): State<Auth>, h: HeaderMap, Json(body): Json<Value>) -> Result<Response> {
    let id = body["userId"].as_str().unwrap_or_default();
    if !a.accepts(id) || h.contains_key(AUTHORIZATION) || body != json!({"userId":id}) {
        return Err(Problem::new(400, "invalid_demo_user"));
    }
    let (_, cookie) = a
        .login(&h, id)
        .await?
        .ok_or_else(|| Problem::new(403, "unavailable"))?;
    set_cookie(Json(json!({"ok":true})), cookie)
}
async fn logout(State(a): State<Auth>, h: HeaderMap, Json(body): Json<Value>) -> Result<Response> {
    if h.contains_key(AUTHORIZATION) {
        return Err(Problem::new(403, "session_only"));
    }
    if body != json!({}) {
        return Err(Problem::invalid());
    }
    // Logging out through either the WebView or the native API revokes the
    // whole device. An ordinary browser session has no parent or children.
    sqlx::query(
        "DELETE FROM auth_sessions WHERE digest=(
           SELECT COALESCE(parent_digest,digest) FROM auth_sessions WHERE digest=$1)",
    )
    .bind(a.session_hash(&h))
    .execute(&a.pool)
    .await?;
    a.clear_desktop_session(&h);
    set_cookie(
        Json(json!({"ok":true})),
        if a.demo {
            a.cookie("sid", "out", TTL)
        } else {
            a.cookie("sid", "", 0)
        },
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Grant {
    name: String,
    #[serde(default = "default_space")]
    space: String,
    scopes: Vec<String>,
}

async fn issue(
    State(a): State<Auth>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let (mut tx, user) = a.session_transaction(&h).await?;
    let invalid = || Problem::new(400, "invalid_grant");
    let grant: Grant = serde_json::from_value(body).map_err(|_| invalid())?;
    let name = grant.name.trim();
    if !valid_text(name, 60)
        || grant.space != PERSONAL
        || !(1..=7).contains(&grant.scopes.len())
        || !grant.scopes.iter().all(|s| SCOPES.contains(&s.as_str()))
    {
        return Err(invalid());
    }
    let token = format!("sym_{}", secret());
    sqlx::query(
        "INSERT INTO auth_tokens(id,owner_id,digest,name,scopes,space) VALUES($1,$2,$3,$4,$5,$6)",
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(user.id)
    .bind(digest(&token))
    .bind(name)
    .bind(unique(grant.scopes))
    .bind(grant.space)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"token":token})))
}
async fn revoke(
    State(a): State<Auth>,
    Path(id): Path<String>,
    h: HeaderMap,
) -> Result<Json<Value>> {
    let (mut tx, user) = a.session_transaction(&h).await?;
    let sql = if id.starts_with("mcpg_") {
        "DELETE FROM mcp_grants WHERE owner_id=$1 AND id=$2"
    } else {
        "DELETE FROM auth_tokens WHERE owner_id=$1 AND id=$2"
    };
    sqlx::query(sql)
        .bind(user.id)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

// Account mutations are routed directly by Axum. Keep their inputs in the
// request body. OAuth redirects and consent use separate protocol routers.
async fn no_query(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Result<Response> {
    if request.uri().query().is_some_and(|query| !query.is_empty()) {
        return Err(Problem::invalid());
    }
    Ok(next.run(request).await)
}

pub fn router(auth: Auth, api: Router) -> Router {
    let mut routes = Router::new()
        .route("/api/v1/logout", post(logout))
        .route("/api/v1/tokens", post(issue))
        .route("/api/v1/tokens/{id}", delete(revoke))
        .merge(connections::router());
    if auth.demo {
        routes = routes.route("/api/v1/auth/demo", post(demo))
    }
    routes = routes
        .route_layer(axum::middleware::from_fn(no_query))
        .merge(providers::router());
    if auth.desktop.is_some() {
        routes = routes.merge(desktop::router(api.clone()));
    }
    if auth.native_sessions_enabled() {
        routes = routes
            .merge(native::router())
            .merge(native_consent::router());
    }
    if auth.mcp_resource().is_some() {
        routes = routes.merge(oauth::router()).merge(remote::router(api));
    }
    routes.with_state(auth)
}

#[cfg(test)]
mod tests;
