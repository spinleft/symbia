//! OAuth public clients with short-lived, browser-bound consent and rotating refresh tokens.
use super::*;
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, RawQuery},
    http::Method,
};
use regex::Regex;
use std::sync::LazyLock;

pub(super) fn router() -> Router<Auth> {
    Router::new()
        .route("/.well-known/oauth-protected-resource/mcp", get(protected))
        .route(
            "/.well-known/oauth-authorization-server/oauth",
            get(authorization),
        )
        .route("/oauth/authorize", get(authorize))
        .route("/api/v1/mcp/consent/{id}", get(preview).post(decide))
        .merge(
            Router::new()
                .route("/oauth/register", post(register))
                .route("/oauth/token", post(exchange))
                .route("/oauth/revoke", post(revoke_token))
                .layer(DefaultBodyLimit::max(8192)),
        )
}

async fn protected(State(a): State<Auth>) -> Json<Value> {
    Json(
        json!({"resource":a.mcp_resource(),"authorization_servers":[format!("{}/oauth",a.origin)],
        "scopes_supported":SCOPES,"bearer_methods_supported":["header"]}),
    )
}
async fn authorization(State(a): State<Auth>) -> Json<Value> {
    let issuer = format!("{}/oauth", a.origin);
    Json(
        json!({"issuer":issuer,"authorization_endpoint":format!("{issuer}/authorize"),
        "token_endpoint":format!("{issuer}/token"),"registration_endpoint":format!("{issuer}/register"),
        "revocation_endpoint":format!("{issuer}/revoke"),"code_challenge_methods_supported":["S256"],
        "response_types_supported":["code"],"grant_types_supported":["authorization_code","refresh_token"],
        "token_endpoint_auth_methods_supported":["none"],"revocation_endpoint_auth_methods_supported":["none"],
        "authorization_response_iss_parameter_supported":true,"scopes_supported":SCOPES}),
    )
}

fn invalid() -> Problem {
    Problem::new(400, "invalid_request")
}
fn bad_grant() -> Problem {
    Problem::new(400, "invalid_grant")
}
fn invalid_scope() -> Problem {
    Problem::new(400, "invalid_scope")
}

fn callback(raw: &str) -> Option<Url> {
    static VALID: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"^http://(?:127\.0\.0\.1|localhost|\[::1\]):[1-9][0-9]{0,4}(?:/[a-zA-Z0-9._~/-]*)?$",
        )
        .unwrap()
    });
    if raw.len() > 512 || !VALID.is_match(raw) {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    url.port()?;
    (url.as_str() == raw || url.origin().ascii_serialization() == raw).then_some(url)
}
fn client_callback(raw: &str, trusted: &str) -> Option<Url> {
    if let Some(local) = callback(raw) {
        return Some(local);
    }
    if raw.len() > 512 || !trusted.split(',').map(str::trim).any(|u| u == raw) {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    (url.scheme() == "https"
        && url.as_str() == raw
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && !raw.contains('*'))
    .then_some(url)
}
fn permitted_redirect(raw: &str) -> Option<Url> {
    client_callback(raw, &env("SYMBIA_MCP_HTTPS_REDIRECTS"))
}
fn registered(current: &Url, targets: &[String]) -> bool {
    if current.scheme() == "https" {
        return targets.iter().any(|s| s == current.as_str());
    }
    targets
        .iter()
        .filter_map(|s| callback(s))
        .any(|url| url.host() == current.host() && url.path() == current.path())
}
fn default_name() -> String {
    "MCP client".into()
}
fn grant_types() -> Vec<String> {
    vec!["authorization_code".into()]
}
#[derive(Deserialize)]
struct Registration {
    #[serde(default = "default_name")]
    client_name: String,
    redirect_uris: Vec<String>,
    #[serde(default = "grant_types")]
    grant_types: Vec<String>,
}

async fn register(
    State(a): State<Auth>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Response> {
    static INVALID_NAME: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[\p{C}\p{Zl}\p{Zp}]").unwrap());
    if h.contains_key(AUTHORIZATION) {
        return Err(Problem::new(400, "invalid_client"));
    }
    let fail = || Problem::new(400, "invalid_client_metadata");
    if body
        .get("token_endpoint_auth_method")
        .is_some_and(|v| v != "none")
        || body
            .get("response_types")
            .is_some_and(|v| v != &json!(["code"]))
    {
        return Err(fail());
    }
    let reg: Registration = serde_json::from_value(body).map_err(|_| fail())?;
    let name = reg.client_name.trim();
    let renewable = reg.grant_types.iter().any(|s| s == "refresh_token");
    if !valid_text(name, 80)
        || INVALID_NAME.is_match(name)
        || !(1..=5).contains(&reg.redirect_uris.len())
        || reg
            .redirect_uris
            .iter()
            .any(|s| permitted_redirect(s).is_none())
        || reg.grant_types.len() != 1 + usize::from(renewable)
        || !reg.grant_types.iter().any(|s| s == "authorization_code")
    {
        return Err(fail());
    }
    let id = format!("mcpc_{}", secret());
    let mut tx = a.pool.begin().await?;
    sqlx::query("DELETE FROM mcp_grants WHERE expires_at<=now()")
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM mcp_clients WHERE expires_at<=now()")
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO mcp_clients(id,name,redirects,renewable,expires_at) VALUES($1,$2,$3,$4,now()+interval '90 days')")
        .bind(&id).bind(name).bind(&reg.redirect_uris).bind(renewable).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED,Json(json!({"client_id":id,"client_name":name,"redirect_uris":reg.redirect_uris,
        "token_endpoint_auth_method":"none","grant_types":reg.grant_types,"response_types":["code"]}))).into_response())
}

// Reject ambiguous duplicate fields before dispatching any endpoint.
fn fields(raw: &[u8]) -> Result<HashMap<String, String>> {
    let mut map = HashMap::new();
    for (k, v) in url::form_urlencoded::parse(raw) {
        if map.insert(k.into_owned(), v.into_owned()).is_some() {
            return Err(invalid());
        }
    }
    Ok(map)
}

async fn authorize(
    State(a): State<Auth>,
    method: Method,
    h: HeaderMap,
    RawQuery(query): RawQuery,
) -> Result<Response> {
    if method != Method::GET {
        return Err(Problem::new(404, "Not found"));
    }
    let p = fields(query.unwrap_or_default().as_bytes())?;
    let value = |k: &str| p.get(k).map(String::as_str).ok_or_else(invalid);
    let client = value("client_id")?;
    let raw = value("redirect_uri")?;
    let target = permitted_redirect(raw).ok_or_else(invalid)?;
    let challenge = value("code_challenge")?;
    let resource = value("resource")?;
    let state = p.get("state");
    let scopes = p.get("scope").map(String::as_str).unwrap_or("read");
    if h.contains_key(AUTHORIZATION)
        || value("response_type")? != "code"
        || p.get("space").is_some_and(|s| s != PERSONAL)
        || value("code_challenge_method")? != "S256"
        || !nonce(challenge)
        || !valid_text(client, 100)
        || resource.encode_utf16().count() > 512
        || scopes.encode_utf16().count() > 256
        || state
            .is_some_and(|s| !valid_text(s, 1024) || !s.bytes().all(|b| (32..=126).contains(&b)))
    {
        return Err(invalid());
    }
    if a.mcp_resource().as_deref() != Some(resource) {
        return Err(Problem::new(400, "invalid_target"));
    }
    let scopes = unique(scopes.split(' ').map(str::to_owned).collect());
    if !scopes.iter().all(|s| SCOPES.contains(&s.as_str())) {
        return Err(invalid_scope());
    }
    let handle = secret();
    let proof = secret();
    let mut tx = a.pool.begin().await?;
    let targets = sqlx::query_scalar::<_, Vec<String>>(
        "SELECT redirects FROM mcp_clients WHERE id=$1 AND expires_at>now() FOR UPDATE",
    )
    .bind(client)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(invalid)?;
    if !registered(&target, &targets) {
        return Err(invalid());
    }
    sqlx::query("UPDATE mcp_clients SET expires_at=now()+interval '90 days' WHERE id=$1")
        .bind(client)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM mcp_consent WHERE expires_at<=now()")
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM mcp_codes WHERE expires_at<=now()")
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO mcp_consent(request_hash,browser_hash,client_id,resource,redirect_uri,state,challenge,scopes,expires_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()+interval '10 minutes')")
        .bind(digest(&handle)).bind(digest(&proof)).bind(client).bind(resource)
        .bind(raw).bind(state).bind(challenge).bind(scopes).execute(&mut *tx).await?;
    tx.commit().await?;
    set_cookie(
        redirect(&format!("/connect/authorize?request={handle}")),
        a.cookie("mcp", &proof, 600),
    )
}

fn proof(a: &Auth, h: &HeaderMap, id: &str) -> Option<[String; 4]> {
    if !nonce(id) {
        return None;
    }
    Some([
        digest(id),
        digest(cookie(h, &a.name("mcp"))?),
        a.session_hash(h),
        a.mcp_resource()?,
    ])
}
async fn preview(
    State(a): State<Auth>,
    Path(id): Path<String>,
    h: HeaderMap,
) -> Result<Json<Value>> {
    let (mut tx, user) = a.session_transaction(&h).await?;
    let missing = || Problem::new(404, "invalid_request");
    let [request, browser, session, resource] = proof(&a, &h, &id).ok_or_else(missing)?;
    let data=sqlx::query_scalar("UPDATE mcp_consent p SET session_hash=$3 FROM mcp_clients c, users u
       WHERE p.request_hash=$1 AND p.browser_hash=$2 AND (p.session_hash IS NULL OR p.session_hash=$3)
       AND p.resource=$4 AND p.expires_at>now() AND c.id=p.client_id AND c.expires_at>now() AND u.id=$5
       RETURNING json_build_object('clientName',c.name,'renewable',c.renewable,'redirectUri',p.redirect_uri,
           'scopes',p.scopes,'expiresAt',to_char(p.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
           'owner',u.id,'experienceMode',u.experience_mode)")
        .bind(request).bind(browser).bind(session).bind(resource).bind(user.id).fetch_optional(&mut *tx).await?.ok_or_else(missing)?;
    tx.commit().await?;
    Ok(Json(data))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Decision {
    #[serde(default = "default_space")]
    space: String,
    owner: String,
    decision: String,
    scopes: Vec<String>,
}

async fn decide(
    State(a): State<Auth>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Response> {
    let (mut tx, user) = a.session_transaction(&h).await?;
    let [request, browser, session, resource] = proof(&a, &h, &id).ok_or_else(invalid)?;
    let input: Decision = serde_json::from_value(body).map_err(|_| invalid())?;
    if user.id != input.owner
        || !valid_text(&input.owner, 100)
        || !matches!(input.decision.as_str(), "approve" | "deny")
        || input.space != PERSONAL
        || input.scopes.len() > SCOPES.len()
        || !input.scopes.iter().all(|s| SCOPES.contains(&s.as_str()))
    {
        return Err(invalid());
    }
    let approve = input.decision == "approve";
    let scopes = unique(input.scopes);
    if approve == scopes.is_empty() {
        return Err(invalid_scope());
    }
    let ticket=sqlx::query("DELETE FROM mcp_consent WHERE request_hash=$1 AND browser_hash=$2 AND session_hash=$3 AND resource=$4
        AND expires_at>now() AND $5::text[] <@ scopes RETURNING client_id,redirect_uri,state,challenge")
        .bind(request).bind(browser).bind(session).bind(&resource).bind(&scopes)
        .fetch_optional(&mut *tx).await?.ok_or_else(invalid)?;
    let raw: &str = ticket.try_get("redirect_uri")?;
    let mut url = permitted_redirect(raw).ok_or_else(invalid)?;
    if approve {
        let code = secret();
        sqlx::query("INSERT INTO mcp_codes(code_hash,client_id,owner_id,resource,redirect_uri,challenge,scopes,space,expires_at)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()+interval '90 seconds')")
            .bind(digest(&code)).bind(ticket.try_get::<&str,_>("client_id")?).bind(user.id).bind(resource)
            .bind(raw).bind(ticket.try_get::<&str,_>("challenge")?).bind(scopes).bind(&input.space).execute(&mut *tx).await?;
        url.query_pairs_mut().append_pair("code", &code);
    } else {
        url.query_pairs_mut().append_pair("error", "access_denied");
    }
    if let Some(state) = ticket.try_get::<Option<&str>, _>("state")? {
        url.query_pairs_mut().append_pair("state", state);
    }
    url.query_pairs_mut()
        .append_pair("iss", &format!("{}/oauth", a.origin));
    tx.commit().await?;
    set_cookie(
        Json(json!({"redirect":url.as_str()})),
        a.cookie("mcp", "", 0),
    )
}

async fn revoke_rotated(
    tx: &mut PgConnection,
    hash: &str,
    client: &str,
    target: &str,
) -> Result<()> {
    sqlx::query(
        "DELETE FROM mcp_grants g USING mcp_used_refresh r
        WHERE r.digest=$1 AND g.client_id=$2 AND g.resource=$3 AND g.id=r.grant_id",
    )
    .bind(hash)
    .bind(client)
    .bind(target)
    .execute(tx)
    .await?;
    Ok(())
}
fn client_id(p: &HashMap<String, String>) -> Result<&str> {
    p.get("client_id")
        .filter(|s| s.strip_prefix("mcpc_").is_some_and(nonce))
        .map(String::as_str)
        .ok_or_else(invalid)
}
async fn revoke_token(State(a): State<Auth>, h: HeaderMap, body: Bytes) -> Result<StatusCode> {
    if h.contains_key(AUTHORIZATION) {
        return Err(invalid());
    }
    let p = fields(&body)?;
    let client = client_id(&p)?;
    let target = a.mcp_resource().ok_or_else(invalid)?;
    let raw = p
        .get("token")
        .filter(|s| valid_text(s, 256))
        .ok_or_else(invalid)?;
    let hash = digest(raw);
    let mut tx = a.pool.begin().await?;
    sqlx::query("DELETE FROM mcp_grants WHERE client_id=$1 AND resource=$2 AND (access_hash=$3 OR refresh_hash=$3)")
        .bind(client).bind(&target).bind(&hash).execute(&mut *tx).await?;
    if raw.starts_with("mcpr_") {
        revoke_rotated(&mut tx, &hash, client, &target).await?
    }
    tx.commit().await?;
    Ok(StatusCode::OK)
}

async fn exchange(State(a): State<Auth>, h: HeaderMap, body: Bytes) -> Response {
    let result = if h.contains_key(AUTHORIZATION) {
        Err(Problem::new(401, "invalid_client"))
    } else {
        redeem(&a, &body).await
    };
    ([(PRAGMA, "no-cache")], result.map(Json)).into_response()
}
async fn redeem(a: &Auth, body: &[u8]) -> Result<Value> {
    let p = fields(body)?;
    if p.get("space").is_some_and(|s| s != PERSONAL) {
        return Err(invalid());
    }
    let client = client_id(&p)?;
    let resource = p
        .get("resource")
        .filter(|s| valid_text(s, 512))
        .ok_or_else(invalid)?;
    if a.mcp_resource().as_ref() != Some(resource) {
        return Err(Problem::new(400, "invalid_target"));
    }
    let access = format!("mcpa_{}", secret());
    let refresh = format!("mcpr_{}", secret());
    let mut renewable = true;
    let mut expires_in = 3600i64;
    let mut scopes: Vec<String>;
    let mut tx = a.pool.begin().await?;
    match p.get("grant_type").map(String::as_str) {
        Some("authorization_code") => {
            let code = p.get("code").filter(|s| nonce(s)).ok_or_else(invalid)?;
            let redirect = p
                .get("redirect_uri")
                .filter(|s| valid_text(s, 512))
                .ok_or_else(invalid)?;
            let verifier = p
                .get("code_verifier")
                .filter(|s| {
                    (43..=128).contains(&s.len())
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._~-".contains(&b))
                })
                .ok_or_else(invalid)?;
            let owner = sqlx::query(
                "DELETE FROM mcp_codes q USING users u, mcp_clients c
                WHERE code_hash=$1 AND q.client_id=$2 AND q.redirect_uri=$3 AND q.challenge=$4
                AND q.resource=$5 AND q.space='personal' AND q.expires_at>now() AND u.id=q.owner_id AND NOT u.banned
                AND c.id=q.client_id AND c.expires_at>now()
                RETURNING q.owner_id,q.scopes,q.space,c.renewable",
            )
            .bind(digest(code))
            .bind(client)
            .bind(redirect)
            .bind(digest(verifier))
            .bind(resource)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(bad_grant)?;
            renewable = owner.try_get("renewable")?;
            scopes = owner.try_get("scopes")?;
            if !a.accepts(owner.try_get("owner_id")?) {
                return Err(bad_grant());
            }
            sqlx::query("INSERT INTO mcp_grants(id,owner_id,client_id,resource,scopes,access_hash,refresh_hash,space,access_expires,expires_at)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()+interval '1 hour',
                    now()+CASE WHEN $7::text IS NULL THEN interval '1 hour' ELSE interval '30 days' END)")
                .bind(format!("mcpg_{}",secret())).bind(owner.try_get::<&str,_>("owner_id")?).bind(client).bind(resource)
                .bind(&scopes).bind(digest(&access)).bind(renewable.then(||digest(&refresh))).bind(owner.try_get::<&str,_>("space")?).execute(&mut *tx).await?;
        }
        Some("refresh_token") => {
            let token = p
                .get("refresh_token")
                .filter(|s| s.strip_prefix("mcpr_").is_some_and(nonce))
                .ok_or_else(invalid)?;
            let previous = digest(token);
            let active=sqlx::query("SELECT g.id,g.owner_id,g.scopes,floor(extract(epoch FROM g.expires_at-now()))::bigint AS remaining
                FROM mcp_grants g JOIN users u ON u.id=g.owner_id
                WHERE g.refresh_hash=$1 AND g.client_id=$2 AND g.resource=$3 AND g.space='personal' AND g.expires_at>now()
                AND NOT u.banned FOR UPDATE OF g")
                .bind(&previous).bind(client).bind(resource).fetch_optional(&mut *tx).await?;
            let Some(row) = active else {
                // An earlier rotation might have committed during the row lock.
                // This revocation must commit even though the HTTP exchange fails.
                revoke_rotated(&mut tx, &previous, client, resource).await?;
                tx.commit().await?;
                return Err(bad_grant());
            };
            if !a.accepts(row.try_get("owner_id")?) {
                return Err(bad_grant());
            }
            scopes = row.try_get("scopes")?;
            if let Some(raw) = p.get("scope") {
                if raw.encode_utf16().count() > 256 {
                    return Err(invalid());
                }
                let requested = unique(raw.split(' ').map(str::to_owned).collect());
                if !requested.iter().all(|s| scopes.contains(s)) {
                    return Err(invalid_scope());
                }
                scopes = requested;
            }
            expires_in = expires_in.min(row.try_get("remaining")?);
            if expires_in < 1 {
                return Err(bad_grant());
            }
            let id: &str = row.try_get("id")?;
            sqlx::query("INSERT INTO mcp_used_refresh(digest,grant_id) VALUES($1,$2)")
                .bind(previous)
                .bind(id)
                .execute(&mut *tx)
                .await?;
            sqlx::query(
                "UPDATE mcp_grants SET access_hash=$1, refresh_hash=$2,scopes=$3,
                access_expires=least(expires_at,now()+interval '1 hour') WHERE id=$4",
            )
            .bind(digest(&access))
            .bind(digest(&refresh))
            .bind(&scopes)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        }
        _ => return Err(invalid()),
    }
    if scopes.is_empty() || scopes.iter().any(|scope| !SCOPES.contains(&scope.as_str())) {
        return Err(invalid_scope());
    }
    tx.commit().await?;
    let mut response = json!({"access_token":access,"expires_in":expires_in,"token_type":"Bearer","scope":scopes.join(" ")});
    if renewable {
        response["refresh_token"] = Value::String(refresh)
    }
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hosted_redirect_requires_exact_registration() {
        let uri = "https://client.example/auth/return";
        let url = client_callback(uri, uri).unwrap();
        assert!(registered(&url, &[uri.to_owned()]));
        assert!(!registered(
            &url,
            &["https://client.example:8443/auth/return".into()]
        ));
        assert!(client_callback(uri, "").is_none());
        assert!(client_callback("https://client.example/auth/other", uri).is_none());
        for bad in [
            "http://example.org/oauth",
            "https://user@example.org/oauth",
            "https://*.example.org/cb",
            "https://example.org/oauth#f",
        ] {
            assert!(client_callback(bad, bad).is_none());
        }
    }
    #[test]
    fn exact_redirect() {
        let allowed = vec!["http://127.0.0.1:41111/cb".to_owned()];
        assert!(registered(
            &callback("http://127.0.0.1:40200/cb").unwrap(),
            &allowed
        ));
        assert!(!registered(
            &callback("http://localhost:41111/cb").unwrap(),
            &allowed
        ));
        for raw in [
            "http://localhost/cb",
            "http://[::1]:70000/cb",
            "http://localhost:2000/a/../cb",
            "http://localhost:2000/cb?x=1",
            "http://127.0.0.1.evil:2000/cb",
        ] {
            assert!(callback(raw).is_none());
        }
        assert!(callback("http://[::1]:33000/cb").is_some());
        assert!(fields(b"scope=read&%73cope=write").is_err());
    }
}
