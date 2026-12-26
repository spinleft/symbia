//! The provider allowlist is operator-owned. Only credential-free projections
//! of connections are serialized. Decryption is bound to owner and destination.
use super::*;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce, Tag, aead::AeadInPlace};
use base64::engine::general_purpose::STANDARD;
use rust_decimal::{Decimal, prelude::ToPrimitive};

const PERSONAL: &str = "personal-deepseek";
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
#[derive(Clone)]
pub struct Connection {
    pub id: String,
    pub key: Option<String>,
    pub provider: Provider,
    pub monthly_limit: Option<Decimal>,
    pub revision: String,
    pub credential_version: Option<String>,
    pub settings_version: Option<String>,
}

pub(super) struct Config {
    pub master: Option<[u8; 32]>,
    providers: Vec<Provider>,
    personal: Option<Personal>,
}
struct Personal {
    owner: String,
    provider: Provider,
    cap: i64,
    key: String,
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
                personal: None,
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
        let raw = env("PERSONAL_DEEPSEEK_BUDGET_TOKENS");
        let personal = if raw.is_empty() || raw == "0" {
            None
        } else {
            let invalid = || Problem::new(500, "Invalid PERSONAL_DEEPSEEK configuration");
            let cap = raw.parse::<i64>().map_err(|_| invalid())?;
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
            if !raw.bytes().all(|b| b.is_ascii_digit())
                || !(RESERVE..=MAX_SAFE).contains(&cap)
                || !(1..=20).contains(&id.len())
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
            personal,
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
    limit: i64,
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
            sqlx::query_as::<_, (i64, bool, String, String)>(&sql)
                .bind(&self.owner)
                .fetch_optional(tx)
                .await?
                .unwrap_or_else(|| (self.cap, true, "1".into(), "0".into()));
        Ok(Settings {
            version: self.settings_version(&settings),
            revision,
            limit: limit.min(self.cap),
            enabled,
        })
    }
}
const SAVED: &str =
    "SELECT id,name,provider,encrypted,monthly_limit FROM auth_connections WHERE owner_id=$1";

impl Auth {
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
        let provider: &str = row.try_get("provider")?;
        let Some(p) = self.config.providers.iter().find(|p| p.id == provider) else {
            return Ok(None);
        };
        let encrypted: String = row.try_get("encrypted")?;
        let Some(key) = open(master, &binding(owner, &id, p), &encrypted) else {
            return Ok(None);
        };
        Ok(Some(Connection {
            id,
            key: Some(key),
            provider: p.clone(),
            monthly_limit: row.try_get("monthly_limit")?,
            revision: encrypted,
            credential_version: None,
            settings_version: None,
        }))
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
                monthly_limit: None,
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
                monthly_limit: Some(settings.limit.into()),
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
        let sql = format!("{SAVED} ORDER BY (monthly_limit IS NULL) DESC,name,id");
        let mut data = vec![];
        for row in sqlx::query(&sql).bind(owner).fetch_all(&mut *conn).await? {
            let grant = self.read(owner, &row)?;
            let id: &str = row.try_get("id")?;
            let name: &str = row.try_get("name")?;
            let provider: &str = row.try_get("provider")?;
            let limit = row
                .try_get::<Option<Decimal>, _>("monthly_limit")?
                .and_then(|d| d.to_f64());
            data.push(json!({"id":id,"name":name,"provider":provider,"ready":grant.is_some(),"monthlyLimit":limit,
                "models":grant.map(|g|g.provider.models).unwrap_or_default(),"spent":spent(id,"usd")}));
        }
        if let Some(c) = self.personal(owner) {
            let settings = c.settings(&mut conn, false).await?;
            let url = Url::parse(&c.provider.endpoint).map_err(|_| Problem::unavailable())?;
            let host = &url[url::Position::BeforeHost..url::Position::AfterPort];
            data.push(json!({"id":PERSONAL,"name":"DeepSeek","provider":PERSONAL,"host":host,"models":c.provider.models,
                "ready":settings.enabled,"managed":true,"settingsVersion":settings.version,"unit":"tokens","reservation":RESERVE,
                "maxMonthlyLimit":c.cap,"monthlyLimit":settings.limit,"spent":spent(PERSONAL,"tokens")}));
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
        pause(&mut tx, owner, &provider.id).await?;
        tx.commit().await?;
        Ok(())
    }
}

async fn pause(tx: &mut PgConnection, owner: &str, id: &str) -> Result<()> {
    sqlx::query("WITH paused AS (UPDATE automation_rules SET reason='connection' WHERE owner=$1 AND connection_id=$2 RETURNING id)
        UPDATE automation_jobs SET status='cancelled',error='connection',lease_until=NULL
        WHERE rule_id IN (SELECT id FROM paused) AND status IN ('queued','running')")
        .bind(owner).bind(id).execute(tx).await?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct NewConnection {
    name: String,
    provider: String,
    key: String,
    monthly_limit: serde_json::Number,
}
async fn add(State(a): State<Auth>, h: HeaderMap, Json(body): Json<Value>) -> Result<Json<Value>> {
    let (mut tx, user) = a.session_transaction(&h).await?;
    let invalid = || Problem::new(400, "Invalid model connection");
    let input: NewConnection = serde_json::from_value(body).map_err(|_| invalid())?;
    let name = input.name.trim();
    let limit = decimal(&input.monthly_limit).ok_or_else(invalid)?;
    if !valid_text(name, 60)
        || !valid_text(input.provider.trim(), 100)
        || !valid_key(&input.key)
        || !(Decimal::new(1, 2)..=Decimal::from(10000)).contains(&limit)
    {
        return Err(invalid());
    }
    let master = a
        .config
        .master
        .as_ref()
        .ok_or_else(|| Problem::new(409, "Model connections disabled"))?;
    let p = a
        .config
        .providers
        .iter()
        .find(|p| p.id == input.provider.trim())
        .ok_or_else(|| Problem::new(400, "Unsupported provider"))?;
    if limit < p.max_cost {
        return Err(Problem::new(400, "Limit below a single reservation"));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let encrypted = seal(master, &binding(&user.id, &id, p), &input.key)?;
    let count = sqlx::query_scalar::<_, i64>(
        "SELECT count(monthly_limit) FROM auth_connections WHERE owner_id=$1",
    )
    .bind(&user.id)
    .fetch_one(&mut *tx)
    .await?;
    if count >= 12 {
        return Err(Problem::new(409, "Connection limit reached"));
    }
    sqlx::query("INSERT INTO auth_connections(id,owner_id,name,provider,encrypted,monthly_limit) VALUES($1,$2,$3,$4,$5,$6)")
        .bind(&id).bind(&user.id).bind(name).bind(&p.id).bind(encrypted).bind(limit).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Budget {
    settings_version: String,
    enabled: bool,
    monthly_limit: i64,
}

async fn budget(
    State(a): State<Auth>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let (tx, user) = a.session_transaction(&h).await?;
    let invalid = || Problem::new(400, "Invalid personal Token settings");
    let input: Budget = serde_json::from_value(body).map_err(|_| invalid())?;
    if !valid_text(input.settings_version.trim(), 100)
        || !(1..=MAX_SAFE).contains(&input.monthly_limit)
    {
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
    let (limit, enabled) = input
        .map(|v| (v.monthly_limit, v.enabled))
        .unwrap_or((old.limit, false));
    if !(RESERVE..=c.cap).contains(&limit) {
        return Err(Problem::new(400, "Invalid personal Token limit"));
    }
    if old.limit != limit || old.enabled != enabled {
        sqlx::query(
            "INSERT INTO personal_token_settings(owner,monthly_limit,enabled)
            VALUES($1,$2,$3) ON CONFLICT(owner) DO UPDATE SET monthly_limit=excluded.monthly_limit,
            enabled=excluded.enabled,settings_revision=personal_token_settings.settings_revision+1,
            revision=personal_token_settings.revision+
            CASE WHEN personal_token_settings.enabled<>excluded.enabled THEN 1 ELSE 0 END",
        )
        .bind(owner)
        .bind(limit)
        .bind(enabled)
        .execute(&mut *tx)
        .await?;
        if !enabled {
            pause(&mut tx, owner, PERSONAL).await?
        }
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
    pause(&mut tx, &user.id, &id).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

#[cfg(test)]
mod tests {
    use super::*;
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
            cap: 100_000,
            key: "fixture".into(),
        };
        let settings = grant.settings_version("0");
        let credential = grant.credential_version();
        assert_ne!(settings, grant.settings_version("1"));
        grant.key = "rotated".into();
        assert_ne!(credential, grant.credential_version());
        assert_eq!(settings, grant.settings_version("0"));
        grant.cap += 1;
        assert_ne!(settings, grant.settings_version("0"));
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
