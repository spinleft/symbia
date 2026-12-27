//! Native fetch and the WebView have separate cookie jars. A short-lived
//! request binds them without exposing a session to URLs or page scripts.
use super::*;
use axum::{extract::DefaultBodyLimit, http::Method, response::Html};

pub(super) fn router() -> Router<Auth> {
    Router::new()
        .route("/native/start", post(start))
        .route("/native/poll", post(poll))
        .route("/native/bridge", get(bridge))
        .route("/native/exchange", post(exchange))
        .layer(DefaultBodyLimit::max(1024))
        .route_layer(axum::middleware::from_fn(no_query))
}

fn denied() -> Problem {
    Problem::new(401, "native_login_required")
}

fn single<'a>(h: &'a HeaderMap, key: &str) -> Option<&'a str> {
    let mut values = h.get_all(key).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

fn native_only(h: &HeaderMap) -> Result<()> {
    if single(h, "x-symbia-native") != Some("1")
        || h.contains_key(ORIGIN)
        || h.contains_key(REFERER)
        || h.contains_key("sec-fetch-site")
        || h.contains_key(COOKIE)
        || h.contains_key(AUTHORIZATION)
    {
        return Err(Problem::new(403, "native_request_required"));
    }
    Ok(())
}

fn pairing_code() -> String {
    const ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut bytes = [0; 8];
    OsRng.fill_bytes(&mut bytes);
    bytes
        .iter()
        .map(|b| ALPHABET[(b & 31) as usize] as char)
        .collect()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Start {
    mode: String,
}

async fn start(
    State(a): State<Auth>,
    h: HeaderMap,
    Json(body): Json<Start>,
) -> Result<Json<Value>> {
    native_only(&h)?;
    let code = match body.mode.as_str() {
        "login" => Some(pairing_code()),
        "restore" => None,
        _ => return Err(Problem::invalid()),
    };
    let (id, proof, bind) = (secret(), secret(), secret());
    let mut tx = a.pool.begin().await?;
    // Do not wait on a bind, exchange or logout while pruning old requests.
    sqlx::query(
        "DELETE FROM native_logins WHERE id IN (
           SELECT id FROM native_logins WHERE expires_at<=now() FOR UPDATE SKIP LOCKED)",
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO native_logins(id,proof_hash,bind_hash,code_hash,expires_at)
         VALUES($1,$2,$3,$4,now()+CASE WHEN $4::text IS NULL THEN interval '1 minute'
                                    ELSE interval '10 minutes' END)",
    )
    .bind(&id)
    .bind(digest(&proof))
    .bind(digest(&bind))
    .bind(code.as_deref().map(digest))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id,"proof":proof,"bind":bind,"code":code})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Proof {
    proof: String,
}

async fn poll(State(a): State<Auth>, h: HeaderMap, Json(body): Json<Proof>) -> Result<Json<Value>> {
    native_only(&h)?;
    let status: Option<String> = sqlx::query_scalar(
        "SELECT CASE WHEN denied THEN 'denied'
                     WHEN approved_session IS NOT NULL OR device_session IS NOT NULL THEN 'approved'
                     ELSE 'pending' END
         FROM native_logins WHERE proof_hash=$1 AND expires_at>clock_timestamp()",
    )
    .bind(digest(&body.proof))
    .fetch_optional(&a.pool)
    .await?;
    Ok(Json(
        json!({"status":status.as_deref().unwrap_or("expired")}),
    ))
}

// Lock sessions before updating their dependent login rows. Logout cascades
// in that order, and two concurrent restores must serialize on the same root.
async fn root_owner(
    a: &Auth,
    tx: &mut SessionTx,
    hash: &str,
    device: bool,
) -> Result<Option<String>> {
    let id: Option<String> = sqlx::query_scalar(
        "SELECT u.id FROM users u JOIN auth_sessions s ON s.owner_id=u.id
         WHERE s.digest=$1 AND s.native_device=$2 AND s.parent_digest IS NULL
           AND s.expires_at>clock_timestamp() AND NOT u.banned
         FOR NO KEY UPDATE OF u FOR UPDATE OF s",
    )
    .bind(hash)
    .bind(device)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(id.filter(|id| a.accepts(id)))
}

async fn bridge(State(a): State<Auth>, method: Method, h: HeaderMap) -> Result<Response> {
    // Axum GET routes also accept HEAD. A probe must never consume a binding.
    if method != Method::GET
        || h.contains_key(AUTHORIZATION)
        || (h.contains_key(ORIGIN) && single(&h, "origin") != Some(a.origin.as_str()))
        || (h.contains_key("sec-fetch-site")
            && !matches!(single(&h, "sec-fetch-site"), Some("same-origin" | "none")))
        || (h.contains_key("sec-fetch-mode") && single(&h, "sec-fetch-mode") != Some("navigate"))
        || (h.contains_key("sec-fetch-dest") && single(&h, "sec-fetch-dest") != Some("document"))
    {
        return Err(Problem::new(403, "invalid_native_origin"));
    }
    let bind = single(&h, "x-symbia-bind")
        .filter(|s| nonce(s))
        .ok_or_else(denied)?;
    let hash = digest(bind);
    let mut tx = a.pool.begin().await?;
    let (approved,): (Option<String>,) = sqlx::query_as(
        "SELECT approved_session FROM native_logins
         WHERE bind_hash=$1 AND expires_at>clock_timestamp() AND NOT denied
           AND device_session IS NULL AND (code_hash IS NULL OR approved_session IS NOT NULL)",
    )
    .bind(&hash)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(denied)?;
    let previous = a.session_hash(&h);
    let page = Html("<!doctype html><title>Symbia</title>");
    let (device, response) = if let Some(browser) = &approved {
        let owner = root_owner(&a, &mut tx, browser, false)
            .await?
            .ok_or_else(denied)?;
        // Switching accounts in this WebView revokes its previous API session.
        sqlx::query("DELETE FROM auth_sessions WHERE digest=$1 AND native_device")
            .bind(previous)
            .execute(&mut *tx)
            .await?;
        let raw = secret();
        let device = digest(&raw);
        sqlx::query(
            "INSERT INTO auth_sessions(digest,owner_id,expires_at,native_device)
             VALUES($1,$2,now()+interval '720 hours',true)",
        )
        .bind(&device)
        .bind(owner)
        .execute(&mut *tx)
        .await?;
        (Some(device), set_cookie(page, a.cookie("sid", &raw, TTL))?)
    } else {
        // No ordinary browser cookie (or native API child) can restore a device.
        let device = root_owner(&a, &mut tx, &previous, true)
            .await?
            .map(|_| previous);
        (device, page.into_response())
    };
    // Consume exactly once. The browser only authorizes issuance. After this
    // commit, the device and the authorizing browser can log out independently.
    let updated = sqlx::query(
        "UPDATE native_logins SET bind_hash=$2,device_session=$3,denied=($3::text IS NULL),
                approved_session=NULL,expires_at=LEAST(expires_at,now()+interval '1 minute')
         WHERE bind_hash=$1 AND expires_at>clock_timestamp() AND NOT denied
           AND device_session IS NULL AND approved_session IS NOT DISTINCT FROM $4",
    )
    .bind(hash)
    .bind(digest(&secret()))
    .bind(device)
    .bind(approved)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() != 1 {
        return Err(denied());
    }
    tx.commit().await?;
    Ok(response)
}

async fn exchange(
    State(a): State<Auth>,
    h: HeaderMap,
    Json(body): Json<Proof>,
) -> Result<Response> {
    native_only(&h)?;
    let proof = digest(&body.proof);
    let mut tx = a.pool.begin().await?;
    let device: Option<String> = sqlx::query_scalar(
        "SELECT device_session FROM native_logins
         WHERE proof_hash=$1 AND expires_at>clock_timestamp()
           AND (device_session IS NOT NULL OR (code_hash IS NULL AND denied))",
    )
    .bind(&proof)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(denied)?;
    let account = if let Some(root) = &device {
        Some((
            root,
            root_owner(&a, &mut tx, root, true)
                .await?
                .ok_or_else(denied)?,
        ))
    } else {
        None
    };
    let first_login: bool = sqlx::query_scalar(
        "DELETE FROM native_logins WHERE proof_hash=$1 AND expires_at>clock_timestamp()
         AND device_session IS NOT DISTINCT FROM $2 RETURNING first_login",
    )
    .bind(proof)
    .bind(&device)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(denied)?;
    let response = if let Some((root, owner)) = account {
        // The device lock serializes this with bridge and competing exchanges.
        // Other already-bound proofs must not be able to rotate the winner out.
        sqlx::query("DELETE FROM native_logins WHERE device_session=$1")
            .bind(root)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM auth_sessions WHERE parent_digest=$1")
            .bind(root)
            .execute(&mut *tx)
            .await?;
        let raw = secret();
        let age: i32 = sqlx::query_scalar(
            "INSERT INTO auth_sessions(digest,owner_id,expires_at,parent_digest)
             SELECT $1,owner_id,expires_at,digest FROM auth_sessions
             WHERE digest=$2 AND expires_at>clock_timestamp()
             RETURNING floor(extract(epoch FROM expires_at-clock_timestamp()))::integer",
        )
        .bind(digest(&raw))
        .bind(root)
        .fetch_optional(&mut *tx)
        .await?
        .filter(|age: &i32| *age > 0)
        .ok_or_else(denied)?;
        set_cookie(
            Json(json!({"status":"ok","account":owner,"firstLogin":first_login})),
            a.cookie("sid", &raw, age as u32),
        )?
    } else {
        Json(json!({"status":"guest"})).into_response()
    };
    tx.commit().await?;
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Body, http::Request};
    use sqlx::postgres::PgConnectOptions;
    use tower::ServiceExt;

    #[tokio::test]
    async fn browser_and_native_requests_are_separate() {
        let pool = PgPool::connect_lazy_with(PgConnectOptions::new());
        pool.close().await;
        for (site, demo, enabled) in [
            ("https://community.example", true, false),
            ("http://community.example", false, false),
            ("http://127.0.0.1:3000", false, true),
            ("https://community.example", false, true),
        ] {
            let auth = Auth::new(pool.clone(), site, demo).unwrap();
            assert_eq!(auth.native_sessions_enabled(), enabled);
            let app = crate::router(auth, Router::new());
            let probe = Request::builder()
                .uri("/native/bridge")
                .header("x-symbia-bind", secret())
                .header("sec-fetch-mode", "cors")
                .body(Body::empty())
                .unwrap();
            let res = app.oneshot(probe).await.unwrap();
            assert_eq!(res.status(), if enabled { 403 } else { 404 });
        }
    }

    #[test]
    fn reject_browser_metadata_and_ambiguous_native_headers() {
        let mut h = HeaderMap::new();
        h.insert("x-symbia-native", "1".parse().unwrap());
        assert!(native_only(&h).is_ok());
        for key in ["origin", "referer", "sec-fetch-site", "x-symbia-native"] {
            let mut request = h.clone();
            request.append(key, "1".parse().unwrap());
            assert!(native_only(&request).is_err());
        }
    }
}
