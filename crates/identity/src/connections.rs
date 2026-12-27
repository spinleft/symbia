//! Operator presets and per-account model connections. Only credential-free
//! projections are serialized. Encrypted keys are bound to their destinations.
use super::*;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce, Tag, aead::AeadInPlace};
use base64::engine::general_purpose::STANDARD;
use rust_decimal::{Decimal, prelude::ToPrimitive};

const PERSONAL: &str = "personal-deepseek";
/// A browser-only selector for the explicitly enabled local integration server.
pub const LOCAL_INTERACTIVE: &str = "local-interactive";
// A colon is invalid in an operator ID. This cannot collide with a pre-existing
// provider named "custom", or be selected through the ordinary preset path.
const CUSTOM: &str = "custom:url";
const RESERVE: i64 = 33480 + 3072 + 312;
const MAX_SAFE: i64 = 9_007_199_254_740_991;
const MODELS: [&str; 2] = ["qwen/qwen3-30b-a3b-instruct-2507", "openai/gpt-4.1-mini"];

pub(super) fn router() -> Router<Auth> {
    Router::new()
        .route("/api/v1/connections", post(add))
        .route("/api/v1/connections/personal-deepseek/budget", post(budget))
        .route("/api/v1/connections/{id}/disconnect", post(unlink))
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub endpoint: String,
    pub models: Vec<String>,
    #[serde(serialize_with = "number")]
    pub max_cost: Decimal,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub personal_tokens: bool,
}
impl Provider {
    pub fn is_custom(&self) -> bool {
        self.id == CUSTOM
    }
    /// This checks URL syntax only. Resolve and pin a public address for each
    /// request at the transport boundary, including background jobs.
    pub fn custom_endpoint(&self) -> Option<Url> {
        if !self.is_custom() || !valid_endpoint(&self.endpoint) {
            return None;
        }
        let url = Url::parse(&self.endpoint).ok()?;
        let host = url.domain()?;
        let label = |s: &str| {
            (1..=63).contains(&s.len())
                && !s.starts_with('-')
                && !s.ends_with('-')
                && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        };
        (url.port().is_none()
            && host.len() <= 253
            && host.split('.').all(label)
            && !host.ends_with(".arpa")
            && !host.ends_with(".lan"))
        .then_some(url)
    }
}
fn number<S: serde::Serializer>(d: &Decimal, s: S) -> std::result::Result<S::Ok, S::Error> {
    if let Some(i) = d.to_i64().filter(|_| d.fract().is_zero()) {
        s.serialize_i64(i)
    } else {
        s.serialize_f64(
            d.to_f64()
                .ok_or_else(|| serde::ser::Error::custom("Invalid decimal"))?,
        )
    }
}

/// An OAuth credential without a monthly grant cannot authorize unlimited
/// background work. Preserve that distinction in both signatures and the API.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MonthlyLimit {
    Unspecified,
    Limited(Decimal),
    Unlimited,
}
impl MonthlyLimit {
    fn tokens(limit: Option<i64>) -> Self {
        limit.map_or(Self::Unlimited, |v| Self::Limited(v.into()))
    }
    fn usd(input: &Value) -> Option<Self> {
        if input == "unlimited" {
            return Some(Self::Unlimited);
        }
        let Value::Number(n) = input else { return None };
        let limit = decimal(n)?;
        (Decimal::new(1, 2)..=Decimal::from(10000))
            .contains(&limit)
            .then_some(Self::Limited(limit))
    }
    pub fn finite(self) -> Option<Decimal> {
        match self {
            Self::Limited(value) => Some(value),
            _ => None,
        }
    }
    fn stored(row: &sqlx::postgres::PgRow) -> Result<Self> {
        match (
            row.try_get("monthly_limit")?,
            row.try_get("monthly_unlimited")?,
        ) {
            (Some(limit), false) => Ok(Self::Limited(limit)),
            (None, true) => Ok(Self::Unlimited),
            (None, false) => Ok(Self::Unspecified),
            _ => Err(Problem::unavailable()),
        }
    }
}
impl Serialize for MonthlyLimit {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        match self {
            Self::Limited(limit) => number(limit, s),
            Self::Unspecified => s.serialize_none(),
            Self::Unlimited => s.serialize_str("unlimited"),
        }
    }
}

#[derive(Clone)]
pub struct Connection {
    pub id: String,
    pub key: Option<String>,
    pub provider: Provider,
    pub monthly_limit: MonthlyLimit,
    pub revision: String,
    pub credential_version: Option<String>,
    pub settings_version: Option<String>,
}

pub(super) struct Config {
    pub master: Option<[u8; 32]>,
    providers: Vec<Provider>,
    pub(super) allow_custom: bool,
    personal: Option<Personal>,
    interactive: Option<Personal>,
}
struct Personal {
    owner: String,
    provider: Provider,
    cap: Option<i64>,
    key: String,
}

fn token_cap(raw: &str, invalid: impl Fn() -> Problem) -> Result<Option<i64>> {
    if raw == "unlimited" {
        return Ok(None);
    }
    raw.parse::<i64>()
        .ok()
        .filter(|n| raw.bytes().all(|b| b.is_ascii_digit()) && (RESERVE..=MAX_SAFE).contains(n))
        .map(Some)
        .ok_or_else(invalid)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Extra {
    id: String,
    name: String,
    endpoint: String,
    models: Vec<String>,
    max_cost: serde_json::Number,
}

fn valid_endpoint(raw: &str) -> bool {
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    let Some(host) = url.domain() else {
        return false;
    };
    valid_text(raw, 512)
        && url.scheme() == "https"
        && raw == url.as_str()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && host.contains('.')
        && ![".localhost", ".local", ".internal", "."]
            .iter()
            .any(|s| host.ends_with(s))
}
fn valid_key(raw: &str) -> bool {
    valid_text(raw, 2048) && raw.bytes().all(|b| b.is_ascii_graphic())
}
fn decimal(number: &serde_json::Number) -> Option<Decimal> {
    let raw = number.to_string();
    raw.parse().or_else(|_| Decimal::from_scientific(&raw)).ok()
}

fn allow_custom(value: &str, has_operator_presets: bool) -> Result<bool> {
    match value.to_ascii_lowercase().as_str() {
        "" => Ok(!has_operator_presets),
        "true" | "1" => Ok(true),
        "false" | "0" => Ok(false),
        _ => Err(Problem::new(500, "Invalid ALLOW_CUSTOM_MODEL_ENDPOINTS")),
    }
}

// The server validates its loopback address and isolated database at startup.
// Keep this separate from the production account grant and automatic jobs.
fn interactive_config(demo: bool, setting: impl Fn(&str) -> String) -> Result<Option<Personal>> {
    if !demo || setting("SYMBIA_LOCAL_INFERENCE") != "on" {
        return Ok(None);
    }
    let invalid = || Problem::new(500, "Invalid local interactive model configuration");
    let cap = setting("SYMBIA_LOCAL_INTERACTIVE_TOKENS");
    let cap = if cap.is_empty() {
        Some(1_500_000)
    } else {
        token_cap(&cap, invalid)?
    };
    let root = setting("PUBLIC_LLM_BASE_URL");
    let root = root.trim_end_matches('/');
    let prefix = if root.ends_with("/v1") { "" } else { "/v1" };
    let endpoint = format!("{root}{prefix}/chat/completions");
    let model = setting("PUBLIC_LLM_MODEL");
    let key = setting("PUBLIC_LLM_API_KEY");
    if !valid_endpoint(&endpoint)
        || root.ends_with("/chat/completions")
        || !valid_text(&model, 100)
        || model.chars().any(char::is_control)
        || !valid_key(&key)
    {
        return Err(invalid());
    }
    Ok(Some(Personal {
        owner: "alice".into(),
        cap,
        key,
        provider: Provider {
            id: LOCAL_INTERACTIVE.into(),
            name: "本地联调".into(),
            endpoint,
            models: vec![model],
            max_cost: Decimal::ZERO,
            personal_tokens: true,
        },
    }))
}

impl Config {
    pub(super) fn new(demo: bool) -> Result<Self> {
        let mut providers = vec![Provider {
            id: "openrouter".into(),
            name: "OpenRouter".into(),
            endpoint: "https://openrouter.ai/api/v1/chat/completions".into(),
            models: MODELS.map(String::from).to_vec(),
            max_cost: Decimal::new(5, 2),
            personal_tokens: false,
        }];
        if demo {
            return Ok(Self {
                master: None,
                providers,
                allow_custom: false,
                personal: None,
                interactive: interactive_config(demo, env)?,
            });
        }
        let key = env("ENCRYPTION_KEY");
        let master = if key.is_empty() {
            None
        } else {
            Some(
                STANDARD
                    .decode(key)
                    .ok()
                    .and_then(|v| v.try_into().ok())
                    .ok_or_else(|| Problem::new(500, "Invalid ENCRYPTION_KEY"))?,
            )
        };
        let raw = env("MODEL_PROVIDERS_JSON");
        let invalid = || Problem::new(500, "Invalid MODEL_PROVIDERS_JSON");
        if !raw.is_empty() {
            let extras: Vec<Extra> = serde_json::from_str(&raw).map_err(|_| invalid())?;
            if extras.len() > 32 {
                return Err(invalid());
            }
            for input in extras {
                let models: Vec<_> = input.models.iter().map(|s| s.trim().to_owned()).collect();
                let id = input.id;
                let name = input.name.trim().to_owned();
                let max_cost = decimal(&input.max_cost).ok_or_else(invalid)?;
                if !(1..=40).contains(&id.len())
                    || !id.as_bytes()[0].is_ascii_lowercase()
                    || !id
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_-".contains(&b))
                    || id == "demo"
                    || providers.iter().any(|p| p.id == id)
                    || !valid_text(&name, 60)
                    || !valid_endpoint(&input.endpoint)
                    || !(1..=50).contains(&models.len())
                    || !models.iter().all(|s| valid_text(s, 100))
                    || !(Decimal::new(1, 8)..=Decimal::from(10000)).contains(&max_cost)
                {
                    return Err(invalid());
                }
                providers.push(Provider {
                    id,
                    name,
                    endpoint: input.endpoint,
                    models,
                    max_cost,
                    personal_tokens: false,
                });
            }
        }
        let allow_custom = allow_custom(&env("ALLOW_CUSTOM_MODEL_ENDPOINTS"), providers.len() > 1)?;
        let raw = env("PERSONAL_DEEPSEEK_BUDGET_TOKENS");
        let personal = if raw.is_empty() || raw == "0" {
            None
        } else {
            let invalid = || Problem::new(500, "Invalid PERSONAL_DEEPSEEK configuration");
            let cap = token_cap(&raw, invalid)?;
            let id = env("PERSONAL_DEEPSEEK_GITHUB_ID");
            let key = env("PERSONAL_DEEPSEEK_API_KEY");
            let model = env("PERSONAL_DEEPSEEK_MODEL");
            let base = env("PERSONAL_DEEPSEEK_BASE_URL");
            let root = base.trim_end_matches('/');
            let endpoint = if root.ends_with("/v1") {
                format!("{root}/chat/completions")
            } else {
                format!("{root}/v1/chat/completions")
            };
            if !(1..=20).contains(&id.len())
                || id.starts_with('0')
                || !id.bytes().all(|b| b.is_ascii_digit())
                || !valid_key(&key)
                || !valid_text(&model, 100)
                || !valid_endpoint(&endpoint)
                || root.ends_with("/chat/completions")
            {
                return Err(invalid());
            }
            Some(Personal {
                owner: format!("gh-{id}"),
                cap,
                key,
                provider: Provider {
                    id: PERSONAL.into(),
                    name: "DeepSeek".into(),
                    endpoint,
                    models: vec![model],
                    max_cost: Decimal::ZERO,
                    personal_tokens: true,
                },
            })
        };
        Ok(Self {
            master,
            providers,
            allow_custom,
            personal,
            interactive: None,
        })
    }
}

fn binding(owner: &str, id: &str, p: &Provider) -> String {
    // Bind every saved key to its owner, destination and exact spending ceiling.
    json!([
        "symbia/connection/v1",
        owner,
        id,
        p.id,
        p.endpoint,
        p.max_cost.normalize().to_string()
    ])
    .to_string()
}

// Keep the user's destination, model, key and per-call reservation in a single
// authenticated envelope. A database change cannot redirect a stored key.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CustomCredential {
    endpoint: String,
    model: String,
    key: String,
    max_cost: serde_json::Number,
}

fn custom_binding(owner: &str, id: &str, limit: MonthlyLimit) -> String {
    let budget = match limit {
        MonthlyLimit::Limited(n) => n.normalize().to_string(),
        MonthlyLimit::Unlimited => "unlimited".into(),
        MonthlyLimit::Unspecified => "unspecified".into(),
    };
    json!(["symbia/connection/custom/v1", owner, id, budget]).to_string()
}

fn preset_binding(owner: &str, id: &str, provider: &Provider, limit: MonthlyLimit) -> String {
    let aad = binding(owner, id, provider);
    if limit == MonthlyLimit::Unlimited {
        format!("{aad}/unlimited")
    } else {
        aad
    }
}

impl CustomCredential {
    fn provider(&self, limit: Decimal) -> Option<Provider> {
        let cost = decimal(&self.max_cost)?;
        if !(Decimal::new(1, 8)..=limit).contains(&cost)
            || cost.normalize().scale() > 8
            || limit.normalize().scale() > 8
            || !valid_key(&self.key)
            || !valid_text(self.model.trim(), 100)
            || self.model.chars().any(char::is_control)
        {
            return None;
        }
        let p = Provider {
            id: CUSTOM.into(),
            name: "Custom".into(),
            endpoint: self.endpoint.clone(),
            models: vec![self.model.trim().into()],
            max_cost: cost,
            personal_tokens: false,
        };
        p.custom_endpoint()?;
        Some(p)
    }
}
fn seal(master: &[u8; 32], aad: &str, plain: &str) -> Result<String> {
    let mut iv = [0; 12];
    OsRng.fill_bytes(&mut iv);
    let mut data = plain.as_bytes().to_owned();
    let tag = Aes256Gcm::new(master.into())
        .encrypt_in_place_detached(Nonce::from_slice(&iv), aad.as_bytes(), &mut data)
        .map_err(|_| Problem::unavailable())?;
    Ok(STANDARD.encode([iv.as_slice(), &tag, &data].concat()))
}
fn open(master: &[u8; 32], aad: &str, encrypted: &str) -> Option<String> {
    let data = STANDARD.decode(encrypted).ok()?;
    let mut body = data.get(28..)?.to_vec();
    Aes256Gcm::new(master.into())
        .decrypt_in_place_detached(
            Nonce::from_slice(&data[..12]),
            aad.as_bytes(),
            &mut body,
            Tag::from_slice(&data[12..28]),
        )
        .ok()?;
    String::from_utf8(body).ok().filter(|s| !s.is_empty())
}

struct Settings {
    version: String,
    revision: String,
    requested_limit: Option<i64>,
    limit: Option<i64>,
    enabled: bool,
}
fn version(data: Value) -> String {
    hex::encode(Sha256::digest(data.to_string()))
}
impl Personal {
    fn credential_version(&self) -> String {
        version(json!([self.owner, self.provider, self.key]))
    }
    fn settings_version(&self, revision: &str) -> String {
        version(json!([self.owner, self.provider, self.cap, revision]))
    }
    async fn settings(&self, tx: &mut PgConnection, lock: bool) -> Result<Settings> {
        let sql = "SELECT monthly_limit::bigint,enabled,revision::text,settings_revision::text FROM personal_token_settings WHERE owner=$1";
        let sql = if lock {
            format!("{sql} FOR UPDATE")
        } else {
            sql.into()
        };
        let (limit, enabled, revision, settings) =
            sqlx::query_as::<_, (Option<i64>, bool, String, String)>(&sql)
                .bind(&self.owner)
                .fetch_optional(tx)
                .await?
                // Unbounded operator capacity is not an account grant.
                .unwrap_or_else(|| {
                    (
                        Some(self.cap.unwrap_or(RESERVE)),
                        self.cap.is_some(),
                        "1".into(),
                        "0".into(),
                    )
                });
        Ok(Settings {
            version: self.settings_version(&settings),
            revision,
            requested_limit: limit,
            limit: match (limit, self.cap) {
                (Some(user), Some(operator)) => Some(user.min(operator)),
                (user, operator) => user.or(operator),
            },
            enabled,
        })
    }
}
const SAVED: &str = "SELECT id,name,provider,encrypted,monthly_limit,monthly_unlimited FROM auth_connections WHERE owner_id=$1";

impl Auth {
    pub fn custom_models_enabled(&self) -> bool {
        !self.demo && self.config.master.is_some() && self.config.allow_custom
    }
    pub fn providers(&self) -> Value {
        if self.config.master.is_some() {
            json!(self.config.providers)
        } else {
            json!([])
        }
    }
    fn personal(&self, owner: &str) -> Option<&Personal> {
        self.config
            .personal
            .as_ref()
            .filter(|config| config.owner == owner)
    }
    fn read(&self, owner: &str, row: &sqlx::postgres::PgRow) -> Result<Option<Connection>> {
        let Some(master) = self.config.master.as_ref() else {
            return Ok(None);
        };
        let id: String = row.try_get("id")?;
        let provider_id: &str = row.try_get("provider")?;
        let monthly_limit = MonthlyLimit::stored(row)?;
        let encrypted: String = row.try_get("encrypted")?;
        let (provider, key) = if provider_id == CUSTOM {
            if !self.custom_models_enabled() {
                return Ok(None);
            }
            if monthly_limit == MonthlyLimit::Unspecified {
                return Ok(None);
            }
            let Some(credential) = open(
                master,
                &custom_binding(owner, &id, monthly_limit),
                &encrypted,
            )
            .and_then(|data| serde_json::from_str::<CustomCredential>(&data).ok()) else {
                return Ok(None);
            };
            let Some(p) =
                credential.provider(monthly_limit.finite().unwrap_or(Decimal::from(10_000)))
            else {
                return Ok(None);
            };
            (p, credential.key)
        } else {
            let Some(p) = self.config.providers.iter().find(|p| p.id == provider_id) else {
                return Ok(None);
            };
            let Some(key) = open(
                master,
                &preset_binding(owner, &id, p, monthly_limit),
                &encrypted,
            ) else {
                return Ok(None);
            };
            (p.clone(), key)
        };
        Ok(Some(Connection {
            id,
            key: Some(key),
            provider,
            monthly_limit,
            revision: encrypted,
            credential_version: None,
            settings_version: None,
        }))
    }
    fn interactive(&self, owner: &str) -> Option<&Personal> {
        self.config.interactive.as_ref().filter(|c| {
            self.demo
                && c.owner == owner
                && matches!(
                    self.origin.as_str(),
                    "http://localhost:4174" | "http://127.0.0.1:4174"
                )
        })
    }
    /// Never add this grant to the collection used to configure automations.
    pub fn interactive_connection(&self, owner: &str) -> Option<Value> {
        let c = self.interactive(owner)?;
        Some(
            json!({"id":LOCAL_INTERACTIVE,"provider":LOCAL_INTERACTIVE,"name":c.provider.name,
            "models":c.provider.models,"ready":true,"settingsVersion":c.settings_version("local"),
            "unit":"tokens","reservation":RESERVE,"monthlyLimit":MonthlyLimit::tokens(c.cap),"interactiveOnly":true}),
        )
    }
    /// Only the manual /ask path may resolve an integration grant. The
    /// automated workers and credential management API use load() exclusively.
    pub async fn load_interactive(
        &self,
        tx: &mut PgConnection,
        owner: &str,
        id: &str,
        lock: bool,
    ) -> Result<Option<Connection>> {
        if self.demo && id == LOCAL_INTERACTIVE {
            return Ok(self.interactive(owner).map(|c| Connection {
                // Use the existing per-owner personal token ledger in the
                // isolated demo database. Provider identifies the local run.
                id: PERSONAL.into(),
                provider: c.provider.clone(),
                key: Some(c.key.clone()),
                monthly_limit: MonthlyLimit::tokens(c.cap),
                revision: c.credential_version(),
                credential_version: None,
                settings_version: Some(c.settings_version("local")),
            }));
        }
        self.load(tx, owner, id, lock).await
    }
    pub async fn load(
        &self,
        tx: &mut PgConnection,
        owner: &str,
        id: &str,
        lock: bool,
    ) -> Result<Option<Connection>> {
        if self.demo {
            return Ok((id == "demo").then(|| Connection {
                id: "demo".into(),
                key: None,
                provider: Provider {
                    id: "demo".into(),
                    name: "Demo".into(),
                    models: MODELS.map(String::from).to_vec(),
                    endpoint: String::new(),
                    max_cost: Decimal::ZERO,
                    personal_tokens: false,
                },
                monthly_limit: MonthlyLimit::Unspecified,
                revision: "demo".into(),
                credential_version: None,
                settings_version: None,
            }));
        }
        if id == PERSONAL {
            let Some(c) = self.personal(owner) else {
                return Ok(None);
            };
            let settings = c.settings(tx, lock).await?;
            if !settings.enabled {
                return Ok(None);
            }
            let credential = c.credential_version();
            return Ok(Some(Connection {
                id: id.into(),
                key: Some(c.key.clone()),
                provider: c.provider.clone(),
                monthly_limit: MonthlyLimit::tokens(settings.limit),
                revision: format!("{credential}/{}", settings.revision),
                credential_version: Some(credential),
                settings_version: Some(settings.version),
            }));
        }
        let mut sql = format!("{SAVED} AND id=$2");
        if lock {
            sql.push_str(" FOR UPDATE")
        }
        match sqlx::query(&sql)
            .bind(owner)
            .bind(id)
            .fetch_optional(tx)
            .await?
        {
            Some(row) => self.read(owner, &row),
            None => Ok(None),
        }
    }
    pub async fn connections(&self, owner: &str) -> Result<Value> {
        if self.demo {
            return Ok(
                json!([{"id":"demo","name":"Demo","provider":"demo","models":MODELS,"ready":true,"monthlyLimit":null,"spent":0}]),
            );
        }
        let mut conn = self.pool.acquire().await?;
        let usage=sqlx::query_as::<_,(String,String,Decimal)>("SELECT connection_id,unit,sum(COALESCE(token_amount,amount))::numeric FROM usage_ledger
            WHERE payer=$1 AND connection_id IS NOT NULL
            AND created_at>=date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
            AND created_at<(date_trunc('month',now() AT TIME ZONE 'UTC')+interval '1 month') AT TIME ZONE 'UTC' GROUP BY connection_id,unit")
            .bind(owner).fetch_all(&mut *conn).await?;
        let spent = |id: &str, unit: &str| {
            usage
                .iter()
                .find(|r| r.0 == id && r.1 == unit)
                .and_then(|r| r.2.to_f64())
                .unwrap_or_default()
        };
        let sql = format!("{SAVED} ORDER BY (id='openrouter') DESC,name,id");
        let mut data = vec![];
        for row in sqlx::query(&sql).bind(owner).fetch_all(&mut *conn).await? {
            let grant = self.read(owner, &row)?;
            let id: &str = row.try_get("id")?;
            let name: &str = row.try_get("name")?;
            let provider: &str = row.try_get("provider")?;
            let limit = MonthlyLimit::stored(&row)?;
            let mut projection = json!({"id":id,"name":name,"provider":provider,"ready":grant.is_some(),"monthlyLimit":limit,
                "models":grant.as_ref().map(|g|&g.provider.models).cloned().unwrap_or_default(),"spent":spent(id,"usd")});
            if provider == CUSTOM {
                projection["provider"] = json!("custom");
                if let Some(c) = grant {
                    let url = c
                        .provider
                        .custom_endpoint()
                        .ok_or_else(Problem::unavailable)?;
                    projection["host"] = json!(url.domain());
                    projection["reservation"] = json!(c.provider.max_cost.to_f64());
                }
            }
            data.push(projection);
        }
        if let Some(c) = self.personal(owner) {
            let settings = c.settings(&mut conn, false).await?;
            let url = Url::parse(&c.provider.endpoint).map_err(|_| Problem::unavailable())?;
            let host = &url[url::Position::BeforeHost..url::Position::AfterPort];
            let mut managed = json!({"id":PERSONAL,"name":"DeepSeek","provider":PERSONAL,"host":host,"models":c.provider.models,
                "ready":settings.enabled,"managed":true,"settingsVersion":settings.version,"unit":"tokens","reservation":RESERVE,
                "maxMonthlyLimit":MonthlyLimit::tokens(c.cap),"monthlyLimit":MonthlyLimit::tokens(settings.limit),"spent":spent(PERSONAL,"tokens")});
            if settings.requested_limit.is_none() && settings.limit.is_some() {
                managed["requestedUnlimited"] = json!(true);
            }
            data.push(managed);
        }
        Ok(Value::Array(data))
    }
    pub(super) async fn link_router(&self, h: &HeaderMap, claim: &str, key: &str) -> Result<()> {
        let (mut tx, user) = self.session_transaction(h).await?;
        let owner = user.id.as_str();
        sqlx::query(
            "DELETE FROM auth_pending WHERE state_hash=$1 AND provider='openrouter'
            AND session_hash=$2 AND expires_at>clock_timestamp() RETURNING state_hash",
        )
        .bind(claim)
        .bind(self.session_hash(h))
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(unavailable)?;
        if !valid_key(key) {
            return Err(Problem::unavailable());
        }
        let master = self
            .config
            .master
            .as_ref()
            .ok_or_else(Problem::unavailable)?;
        let provider = self
            .config
            .providers
            .iter()
            .find(|p| p.id == "openrouter")
            .ok_or_else(Problem::unavailable)?;
        let encrypted = seal(master, &binding(owner, &provider.id, provider), key)?;
        sqlx::query(
            "INSERT INTO auth_connections(owner_id,id,name,provider,encrypted)
             VALUES($1,$2,$3,$2,$4)
             ON CONFLICT(owner_id,id) DO UPDATE SET encrypted=excluded.encrypted",
        )
        .bind(owner)
        .bind(&provider.id)
        .bind(&provider.name)
        .bind(encrypted)
        .execute(&mut *tx)
        .await?;
        pause(&mut tx, owner, &provider.id, Change::Connection).await?;
        tx.commit().await?;
        Ok(())
    }
}

enum Change {
    Connection,
    Budget,
}

async fn pause(tx: &mut PgConnection, owner: &str, id: &str, change: Change) -> Result<()> {
    sqlx::query("DELETE FROM knowledge_rules WHERE owner=$1 AND connection_id=$2")
        .bind(owner)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    // A budget edit leaves existing finite rules under the new account cap.
    // Unlimited rules and knowledge grants require renewed consent.
    sqlx::query(
        "WITH paused AS (UPDATE automation_rules SET reason='connection'
        WHERE owner=$1 AND connection_id=$2 AND ($3 OR monthly_unlimited) RETURNING id)
        UPDATE automation_jobs SET status='cancelled',error='connection',lease_until=NULL
        WHERE rule_id IN (SELECT id FROM paused) AND status IN ('queued','running')",
    )
    .bind(owner)
    .bind(id)
    .bind(matches!(change, Change::Connection))
    .execute(tx)
    .await?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct NewConnection {
    name: String,
    provider: String,
    key: String,
    monthly_limit: Value,
    endpoint: Option<String>,
    model: Option<String>,
    max_cost: Option<serde_json::Number>,
}
async fn add(State(a): State<Auth>, h: HeaderMap, Json(body): Json<Value>) -> Result<Json<Value>> {
    let (mut tx, user) = a.session_transaction(&h).await?;
    let invalid = || Problem::new(400, "Invalid model connection");
    let input: NewConnection = serde_json::from_value(body).map_err(|_| invalid())?;
    let name = input.name.trim();
    let limit = MonthlyLimit::usd(&input.monthly_limit).ok_or_else(invalid)?;
    if !valid_text(name, 60) || !valid_text(input.provider.trim(), 100) || !valid_key(&input.key) {
        return Err(invalid());
    }
    let master = a
        .config
        .master
        .as_ref()
        .ok_or_else(|| Problem::new(409, "Model connections disabled"))?;
    let id = uuid::Uuid::new_v4().to_string();
    let (provider_id, encrypted) = match (input.endpoint, input.model, input.max_cost) {
        (None, None, None) => {
            let p = a
                .config
                .providers
                .iter()
                .find(|p| p.id == input.provider.trim())
                .ok_or_else(|| Problem::new(400, "Unsupported provider"))?;
            if limit.finite().is_some_and(|n| n < p.max_cost) {
                return Err(Problem::new(400, "Limit below a single reservation"));
            }
            (
                p.id.as_str(),
                seal(master, &preset_binding(&user.id, &id, p, limit), &input.key)?,
            )
        }
        (Some(endpoint), Some(model), Some(max_cost)) if input.provider == "custom" => {
            if !a.custom_models_enabled() {
                return Err(Problem::new(403, "Custom model connections disabled"));
            }
            let credential = CustomCredential {
                endpoint,
                model,
                max_cost,
                key: input.key,
            };
            credential
                .provider(limit.finite().unwrap_or(Decimal::from(10_000)))
                .ok_or_else(invalid)?;
            let data = serde_json::to_string(&credential).map_err(|_| Problem::unavailable())?;
            (
                CUSTOM,
                seal(master, &custom_binding(&user.id, &id, limit), &data)?,
            )
        }
        _ => return Err(invalid()),
    };
    let count = sqlx::query_scalar::<_, i64>(
        "SELECT count(*) FROM auth_connections WHERE owner_id=$1 AND id<>'openrouter'",
    )
    .bind(&user.id)
    .fetch_one(&mut *tx)
    .await?;
    if count >= 12 {
        return Err(Problem::new(409, "Connection limit reached"));
    }
    sqlx::query("INSERT INTO auth_connections(id,owner_id,name,provider,encrypted,monthly_limit,monthly_unlimited) VALUES($1,$2,$3,$4,$5,$6,$7)")
        .bind(&id).bind(&user.id).bind(name).bind(provider_id).bind(encrypted).bind(limit.finite())
        .bind(limit==MonthlyLimit::Unlimited).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Budget {
    settings_version: String,
    enabled: bool,
    monthly_limit: Value,
}

async fn budget(
    State(a): State<Auth>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let (tx, user) = a.session_transaction(&h).await?;
    let invalid = || Problem::new(400, "Invalid personal Token settings");
    let input: Budget = serde_json::from_value(body).map_err(|_| invalid())?;
    if !valid_text(input.settings_version.trim(), 100) {
        return Err(invalid());
    }
    update(&a, tx, &user.id, Some(input)).await
}

fn unavailable() -> Problem {
    Problem::new(404, "Connection unavailable")
}
async fn update(
    a: &Auth,
    mut tx: SessionTx,
    owner: &str,
    input: Option<Budget>,
) -> Result<Json<Value>> {
    let c = a.personal(owner).ok_or_else(unavailable)?;
    let old = c.settings(&mut tx, true).await?;
    if input
        .as_ref()
        .is_some_and(|v| v.settings_version.trim() != old.version)
    {
        return Err(Problem::new(
            409,
            "Personal budget changed. Refresh and try again.",
        ));
    }
    let (limit, enabled) = match input {
        Some(v) if v.monthly_limit == "unlimited" => (None, v.enabled),
        Some(v) => (
            Some(v.monthly_limit.as_i64().ok_or_else(Problem::invalid)?),
            v.enabled,
        ),
        None => (old.limit, false),
    };
    let valid_limit = match limit {
        Some(limit) => (RESERVE..=c.cap.unwrap_or(MAX_SAFE)).contains(&limit),
        None => c.cap.is_none(),
    };
    if !valid_limit {
        return Err(Problem::new(400, "Invalid personal Token limit"));
    }
    // An explicit save at a reduced operator cap also replaces a previously
    // unlimited account grant, even when the effective amount stays the same.
    if old.requested_limit != limit || old.enabled != enabled {
        sqlx::query(
            "INSERT INTO personal_token_settings(owner,monthly_limit,enabled,monthly_unlimited)
            VALUES($1,$2,$3,$4) ON CONFLICT(owner) DO UPDATE SET monthly_limit=excluded.monthly_limit,
            monthly_unlimited=excluded.monthly_unlimited,
            enabled=excluded.enabled,settings_revision=personal_token_settings.settings_revision+1,
            revision=personal_token_settings.revision+
            CASE WHEN personal_token_settings.enabled<>excluded.enabled THEN 1 ELSE 0 END",
        )
        .bind(owner)
        .bind(limit)
        .bind(enabled)
        .bind(limit.is_none())
        .execute(&mut *tx)
        .await?;
        let change = if enabled {
            Change::Budget
        } else {
            Change::Connection
        };
        pause(&mut tx, owner, PERSONAL, change).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

async fn unlink(
    State(a): State<Auth>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    if body != json!({}) {
        return Err(Problem::invalid());
    }
    let (mut tx, user) = a.session_transaction(&h).await?;
    if id == PERSONAL {
        return update(&a, tx, &user.id, None).await;
    }
    let removed = sqlx::query("DELETE FROM auth_connections WHERE owner_id=$1 AND id=$2")
        .bind(&user.id)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    if id == "openrouter" {
        // Also cancel pending authorizations from the owner's other sessions,
        // even if this was interrupted before the first grant was stored.
        sqlx::query(
            "DELETE FROM auth_pending p USING auth_sessions s
             WHERE p.session_hash=s.digest AND s.owner_id=$1 AND p.provider=$2",
        )
        .bind(&user.id)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    } else if removed.rows_affected() == 0 {
        return Err(unavailable());
    }
    pause(&mut tx, &user.id, &id, Change::Connection).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

#[cfg(test)]
mod tests {
    use super::*;
    mod support {
        include!("../../postgres/tests/support/mod.rs");
    }
    fn fixture_setting(name: &str) -> String {
        match name {
            "SYMBIA_LOCAL_INFERENCE" => "on",
            "SYMBIA_LOCAL_INTERACTIVE_TOKENS" => "",
            "PUBLIC_LLM_BASE_URL" => "https://example.org/v1/",
            "PUBLIC_LLM_API_KEY" => "only-a-test-key",
            "PUBLIC_LLM_MODEL" => "test-model",
            _ => panic!("Unexpected setting {name}"),
        }
        .to_owned()
    }

    #[test]
    fn interactive_only_checks_explicit_local_configuration() {
        assert!(interactive_config(false, |_| panic!()).unwrap().is_none());
        assert!(
            interactive_config(true, |name| {
                assert_eq!(name, "SYMBIA_LOCAL_INFERENCE");
                "off".into()
            })
            .unwrap()
            .is_none()
        );
        for (field, value) in [
            ("SYMBIA_LOCAL_INTERACTIVE_TOKENS", "0"),
            ("SYMBIA_LOCAL_INTERACTIVE_TOKENS", "Unlimited"),
            ("SYMBIA_LOCAL_INTERACTIVE_TOKENS", "9007199254740992"),
            ("SYMBIA_LOCAL_INTERACTIVE_TOKENS", "36863"),
            ("SYMBIA_LOCAL_INTERACTIVE_TOKENS", "1.5"),
            ("PUBLIC_LLM_MODEL", ""),
            ("PUBLIC_LLM_API_KEY", ""),
            ("PUBLIC_LLM_BASE_URL", "http://example.org"),
            (
                "PUBLIC_LLM_BASE_URL",
                "https://example.org/v1/chat/completions",
            ),
        ] {
            assert!(
                interactive_config(true, |name| if field == name {
                    value.into()
                } else {
                    fixture_setting(name)
                })
                .is_err()
            );
        }
    }

    #[tokio::test]
    async fn interactive_projection_is_local_owner_only_and_never_listed_for_automation() {
        let local = interactive_config(true, fixture_setting).unwrap().unwrap();
        assert_eq!(
            local.provider.endpoint,
            "https://example.org/v1/chat/completions"
        );
        let mut auth = Auth {
            pool: PgPool::connect_lazy("postgres://localhost/unused").unwrap(),
            origin: "http://localhost:4174".to_owned(),
            secure: false,
            demo: true,
            config: Arc::new(Config {
                master: None,
                providers: vec![],
                allow_custom: false,
                personal: None,
                interactive: Some(local),
            }),
            proofs: Default::default(),
            desktop: None,
        };
        let public = auth.interactive_connection("alice").unwrap();
        assert_eq!(public["id"], LOCAL_INTERACTIVE);
        assert_eq!(public["models"], json!(["test-model"]));
        assert_eq!(public["reservation"], 36864);
        assert_eq!(public["monthlyLimit"], 1_500_000);
        assert_eq!(public["interactiveOnly"], true);
        assert!(public["settingsVersion"].is_string());
        assert!(!public.to_string().contains("only-a-test-key"));
        assert!(!public.to_string().contains("example.org"));
        Arc::get_mut(&mut auth.config).unwrap().interactive = interactive_config(true, |name| {
            if name == "SYMBIA_LOCAL_INTERACTIVE_TOKENS" {
                "unlimited".into()
            } else {
                fixture_setting(name)
            }
        })
        .unwrap();
        let unbounded = auth.interactive_connection("alice").unwrap();
        assert_eq!(unbounded["monthlyLimit"], "unlimited");
        assert_eq!(unbounded["interactiveOnly"], true);
        assert_ne!(unbounded["settingsVersion"], public["settingsVersion"]);
        assert!(auth.interactive_connection("bob").is_none());
        assert!(
            !auth
                .connections("alice")
                .await
                .unwrap()
                .to_string()
                .contains(LOCAL_INTERACTIVE)
        );
        auth.origin = "http://127.0.0.1:4174".into();
        assert!(auth.interactive_connection("alice").is_some());
        auth.origin = "http://localhost:4173".into();
        assert!(auth.interactive_connection("alice").is_none());
        auth.origin = "http://localhost:4174".into();
        auth.demo = false;
        assert!(auth.interactive_connection("alice").is_none());
    }

    #[test]
    fn operator_policy_preserves_restricted_installations() {
        assert!(allow_custom("", false).unwrap());
        assert!(!allow_custom("", true).unwrap());
        assert!(!allow_custom("0", false).unwrap());
        assert!(!allow_custom("false", false).unwrap());
        assert!(allow_custom("TRUE", true).unwrap());
        assert!(allow_custom("1", true).unwrap());
        assert!(allow_custom("typo", false).is_err());
        assert!(!Config::new(true).unwrap().allow_custom);
    }

    #[test]
    fn custom_connections_require_a_public_https_name_and_exact_reservation() {
        let mut c = CustomCredential {
            endpoint: "https://example.org/v1/chat/completions".into(),
            key: "fixture".into(),
            model: "model-1".into(),
            max_cost: serde_json::Number::from_f64(0.05).unwrap(),
        };
        let p = c.provider(Decimal::ONE).unwrap();
        assert!(p.is_custom());
        assert_eq!(p.max_cost, Decimal::new(5, 2));
        assert_eq!(p.models, ["model-1"]);
        let mut preset = p.clone();
        preset.id = "custom".into();
        assert!(!preset.is_custom());
        assert!(preset.custom_endpoint().is_none());
        assert!(c.provider(Decimal::new(4, 2)).is_none());
        assert!(c.provider(Decimal::new(123456789, 9)).is_none());
        for url in [
            "http://example.org/",
            "https://example.org:9443/",
            "https://example.org./",
            "https://example.org/?key=value",
            "https://example.org/#fragment",
            "https://user@example.org/",
            "https://127.0.0.1/",
            "https://[::1]/",
            "https://localhost/",
            "https://test.localhost/",
            "https://test.internal/",
            "https://test.local/",
            "https://test.lan/",
            "https://home.arpa/",
            "https://invalid..org/",
        ] {
            c.endpoint = url.into();
            assert!(c.provider(Decimal::ONE).is_none(), "{url}");
        }
        c.endpoint = p.endpoint;
        c.max_cost = serde_json::Number::from_f64(0.050000001).unwrap();
        assert!(c.provider(Decimal::ONE).is_none());
    }

    #[test]
    fn custom_grant_cannot_be_moved_to_another_account_id_or_budget() {
        let master = [4; 32];
        let limit = MonthlyLimit::Limited(Decimal::ONE);
        let aad = custom_binding("a", "id", limit);
        let encrypted = seal(&master, &aad, "fixture").unwrap();
        assert_eq!(open(&master, &aad, &encrypted).as_deref(), Some("fixture"));
        for wrong in [
            custom_binding("b", "id", limit),
            custom_binding("a", "other", limit),
            custom_binding("a", "id", MonthlyLimit::Limited(Decimal::TWO)),
            custom_binding("a", "id", MonthlyLimit::Unlimited),
            binding("a", "id", &Config::new(true).unwrap().providers[0]),
        ] {
            assert!(open(&master, &wrong, &encrypted).is_none());
        }
    }

    #[test]
    fn managed_credentials_and_budget_changes_have_separate_versions() {
        let mut grant = Personal {
            owner: "gh-123".into(),
            provider: Provider {
                id: PERSONAL.into(),
                name: "DeepSeek".into(),
                endpoint: "https://provider.example.org/v1/chat/completions".into(),
                models: vec!["sample".into()],
                max_cost: Decimal::ZERO,
                personal_tokens: true,
            },
            cap: Some(100_000),
            key: "fixture".into(),
        };
        let settings = grant.settings_version("0");
        let credential = grant.credential_version();
        assert_ne!(settings, grant.settings_version("1"));
        grant.key = "rotated".into();
        assert_ne!(credential, grant.credential_version());
        assert_eq!(settings, grant.settings_version("0"));
        grant.cap = Some(100_001);
        assert_ne!(settings, grant.settings_version("0"));
        grant.cap = None;
        assert_ne!(settings, grant.settings_version("0"));
    }

    #[tokio::test]
    #[ignore = "Requires an isolated *_test database"]
    async fn managed_unlimited_needs_user_opt_in_and_obeys_the_current_operator_cap() {
        support::isolated(exercise_managed).await;
    }

    async fn exercise_managed(pool: PgPool) {
        symbia_postgres::migrate(&pool).await.unwrap();
        sqlx::query("INSERT INTO users(id,name) VALUES ('gh-42','Example')")
            .execute(&pool)
            .await
            .unwrap();
        let account = |cap| {
            let mut auth = Auth::new(pool.clone(), "https://community.example", true).unwrap();
            auth.demo = false;
            let mut grant = interactive_config(true, fixture_setting).unwrap().unwrap();
            grant.owner = "gh-42".into();
            grant.provider.id = PERSONAL.into();
            grant.cap = cap;
            Arc::get_mut(&mut auth.config).unwrap().personal = Some(grant);
            auth
        };
        let auth = account(None);
        let limited = account(Some(100_000));
        let (_, cookie) = auth
            .login(&HeaderMap::new(), "gh-42")
            .await
            .unwrap()
            .unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(COOKIE, cookie.split(';').next().unwrap().parse().unwrap());
        let save = |auth: &Auth, projection: &Value, monthly: Value, enabled: bool| {
            budget(
                State(auth.clone()),
                headers.clone(),
                Json(json!({
                    "settingsVersion":projection["settingsVersion"],"monthlyLimit":monthly,"enabled":enabled
                })),
            )
        };
        let initial = &auth.connections("gh-42").await.unwrap()[0];
        assert_eq!(initial["ready"], false);
        assert_eq!(initial["monthlyLimit"], RESERVE);
        assert_eq!(initial["maxMonthlyLimit"], "unlimited");
        assert_eq!(
            limited.connections("gh-42").await.unwrap()[0]["ready"],
            true
        );
        let mut db = pool.acquire().await.unwrap();
        assert!(
            auth.load(&mut db, "gh-42", PERSONAL, false)
                .await
                .unwrap()
                .is_none()
        );
        for invalid in [
            Value::Null,
            json!(0),
            json!(-1),
            json!("0"),
            json!("UNLIMITED"),
            json!(MAX_SAFE + 1),
        ] {
            assert_eq!(
                save(&auth, initial, invalid, true)
                    .await
                    .unwrap_err()
                    .status,
                400
            );
        }
        let _ = save(&auth, initial, json!("unlimited"), true)
            .await
            .unwrap();
        assert_eq!(
            save(&auth, initial, json!(RESERVE), true)
                .await
                .unwrap_err()
                .status,
            409
        );
        let active = &auth.connections("gh-42").await.unwrap()[0];
        assert_eq!(active["ready"], true);
        assert_eq!(active["monthlyLimit"], "unlimited");
        assert!(active.get("requestedUnlimited").is_none());
        assert_eq!(
            auth.load(&mut db, "gh-42", PERSONAL, false)
                .await
                .unwrap()
                .unwrap()
                .monthly_limit,
            MonthlyLimit::Unlimited
        );
        let current = &limited.connections("gh-42").await.unwrap()[0];
        assert_eq!(current["monthlyLimit"], 100_000);
        assert_eq!(current["requestedUnlimited"], true);
        assert_eq!(
            limited
                .load(&mut db, "gh-42", PERSONAL, false)
                .await
                .unwrap()
                .unwrap()
                .monthly_limit,
            MonthlyLimit::Limited(100_000.into())
        );
        for invalid in [json!("unlimited"), json!(100_001)] {
            assert_eq!(
                save(&limited, current, invalid, true)
                    .await
                    .unwrap_err()
                    .status,
                400
            );
        }
        sqlx::raw_sql(
                "INSERT INTO knowledge_rules(owner,connection_id,model,grant_version,policy_revision)
                   SELECT id,'personal-deepseek','test','fixture',model_policy_revision FROM users WHERE id='gh-42';
                 INSERT INTO automation_projects(id,owner,name) VALUES ('p','gh-42','Project');
                 INSERT INTO automation_rules(id,owner,project_id,action,connection_id,model,grant_version,
                    unit,monthly_limit,monthly_unlimited,time_zone,expires_at) VALUES
                  ('cap','gh-42','p','post','personal-deepseek','test','fixture','tokens',40000,false,'UTC',now()),
                  ('uncapped','gh-42','p','post','personal-deepseek','test','fixture','tokens',NULL,true,'UTC',now());
                 INSERT INTO automation_jobs(id,owner,rule_id,trigger,source_ids,source_hash,event_key)
                    SELECT id,owner,id,'enabled','{}','source','event' FROM automation_rules;"
            ).execute(&pool).await.unwrap();
        let _ = save(&limited, current, json!(100_000), true).await.unwrap();
        let revoked: bool = sqlx::query_scalar(
                "SELECT NOT EXISTS(SELECT FROM knowledge_rules)
                    AND EXISTS(SELECT FROM automation_rules WHERE id='cap' AND reason IS NULL)
                    AND EXISTS(SELECT FROM automation_rules WHERE id='uncapped' AND reason='connection')
                    AND EXISTS(SELECT FROM automation_jobs WHERE id='cap' AND status='queued')
                    AND EXISTS(SELECT FROM automation_jobs WHERE id='uncapped' AND status='cancelled' AND error='connection')"
            ).fetch_one(&pool).await.unwrap();
        assert!(revoked);
        let restored = &auth.connections("gh-42").await.unwrap()[0];
        assert_eq!(restored["monthlyLimit"], 100_000);
        assert!(restored.get("requestedUnlimited").is_none());
        assert!(
            limited.connections("gh-42").await.unwrap()[0]
                .get("requestedUnlimited")
                .is_none()
        );
        let _ = save(&auth, restored, json!(RESERVE), true).await.unwrap();
        let small = &auth.connections("gh-42").await.unwrap()[0];
        assert_eq!(small["monthlyLimit"], RESERVE);
        let _ = save(&auth, small, json!("unlimited"), false).await.unwrap();
        assert!(
            auth.load(&mut db, "gh-42", PERSONAL, false)
                .await
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn oauth_and_manual_credentials_share_the_same_binding_rules() {
        let p = Config::new(true).unwrap().providers.remove(0);
        let master = [3; 32];
        let mut changed_url = p.clone();
        changed_url.endpoint = "https://other.example.org/v1/chat/completions".into();
        let mut changed_limit = p.clone();
        changed_limit.max_cost = Decimal::new(50000001, 9);
        for id in ["openrouter", "manual"] {
            let aad = binding("gh-123", id, &p);
            let ciphertext = seal(&master, &aad, "example").unwrap();
            assert_eq!(open(&master, &aad, &ciphertext).as_deref(), Some("example"));
            for wrong in [
                preset_binding("gh-123", id, &p, MonthlyLimit::Unlimited),
                binding("gh-124", id, &p),
                binding("gh-123", "other", &p),
                binding("gh-123", id, &changed_url),
                binding("gh-123", id, &changed_limit),
            ] {
                assert!(open(&master, &wrong, &ciphertext).is_none());
            }
            assert!(open(&master, &aad, "AA==").is_none());
        }
    }
    #[test]
    fn destinations() {
        assert!(valid_endpoint("https://example.org:9443/v1"));
        for raw in [
            "https://127.0.0.1/",
            "https://[::1]/",
            "http://example.org/",
            "https://user@host.net/",
            "https://host.internal/",
            "https://host.net/a/../b",
        ] {
            assert!(!valid_endpoint(raw));
        }
    }
}
