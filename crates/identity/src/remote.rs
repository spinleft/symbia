//! One stateless JSON-RPC message per POST, plus optional GET notifications.
//! Never forward caller headers, cookies or URLs to business handlers.
use super::*;
use axum::{
    Extension,
    body::{Body, Bytes, to_bytes},
    http::{Method, Request, Uri},
    routing::any,
};
use symbia_mcp::{
    Call, Gateway, Options, Transport, VERSIONS, dispatch, grants, invalid, valid_rpc,
};
use tower::ServiceExt;

mod notifications;

pub(super) fn router(api: Router) -> Router<Auth> {
    Router::new()
        .route("/mcp", any(handle))
        .layer(Extension(api))
}

fn challenge(auth: &Auth, required: &[&str]) -> Response {
    let mut value = format!(
        r#"Bearer resource_metadata="{}/.well-known/oauth-protected-resource/mcp""#,
        auth.origin
    );
    // Alternatives (e.g. policy discovery) must not be sent as one cumulative scope.
    let error = match required {
        [] => {
            value.push_str(r#", error="invalid_token""#);
            "invalid_token"
        }
        [scope] => {
            value.push_str(&format!(r#", scope="{scope}""#));
            "authorization_required"
        }
        _ => "authorization_required",
    };
    (
        StatusCode::UNAUTHORIZED,
        [(WWW_AUTHENTICATE, value)],
        Json(json!({"error":error})),
    )
        .into_response()
}

struct Bridge {
    api: Router,
    auth: Auth,
    access: Option<String>,
}
struct Proof<'a> {
    auth: &'a Auth,
    raw: String,
}
impl Drop for Proof<'_> {
    fn drop(&mut self) {
        if let Ok(mut proofs) = self.auth.proofs.lock() {
            proofs.remove(&self.raw);
        }
    }
}

impl Gateway for Bridge {
    fn transport(&self) -> Transport {
        Transport::Http
    }

    async fn send(&self, call: Call) -> std::result::Result<Value, String> {
        let fail = || "Service unavailable".to_owned();
        let mut request = Request::builder().uri(format!("/api/v1{}", call.path));
        let _proof = if let Some(hash) = &self.access
            && call.needs_identity()
        {
            let raw = format!("Internal {}", secret());
            self.auth
                .proofs
                .lock()
                .map_err(|_| fail())?
                .insert(raw.clone(), ProofTarget::Mcp(hash.clone()));
            request = request.header(AUTHORIZATION, &raw);
            Some(Proof {
                auth: &self.auth,
                raw,
            })
        } else {
            None
        };
        if let Some(key) = call.key {
            request = request.header("idempotency-key", key)
        }
        let req = if let Some(data) = call.body {
            request
                .method(Method::POST)
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(data.to_string()))
        } else {
            request.body(Body::empty())
        }
        .map_err(|_| fail())?;
        let res = self
            .api
            .clone()
            .oneshot(req)
            .await
            .unwrap_or_else(|never| match never {});
        let status = res.status().as_u16();
        let bytes = to_bytes(res.into_body(), 16 * 1024 * 1024)
            .await
            .map_err(|_| fail())?;
        let value = serde_json::from_slice(&bytes).map_err(|_| fail())?;
        symbia_mcp::response(status, value, None)
    }
}

fn accepts(headers: &HeaderMap, kind: &str) -> bool {
    headers
        .get_all(ACCEPT)
        .iter()
        .filter_map(|s| s.to_str().ok())
        .flat_map(|line| line.split(','))
        .any(|v| {
            let mut fields = v.split(';');
            fields
                .next()
                .is_some_and(|t| t.trim().eq_ignore_ascii_case(kind))
                && fields.all(|field| match field.split_once('=') {
                    Some((name, q)) if name.trim().eq_ignore_ascii_case("q") => {
                        q.trim().parse::<f32>().is_ok_and(|q| q > 0.0 && q <= 1.0)
                    }
                    _ => true,
                })
        })
}

async fn handle(
    State(a): State<Auth>,
    Extension(api): Extension<Router>,
    shutdown: Option<Extension<tokio::sync::watch::Receiver<bool>>>,
    method: Method,
    uri: Uri,
    h: HeaderMap,
    body: Bytes,
) -> Result<Response> {
    if !matches!(method, Method::GET | Method::POST) {
        return Ok((
            StatusCode::METHOD_NOT_ALLOWED,
            [(ALLOW, "GET, POST")],
            Json(json!({"error":"GET or POST required"})),
        )
            .into_response());
    }
    let mut override_method = false;
    for (key, _) in url::form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes()) {
        if key.eq_ignore_ascii_case("access_token") {
            return Err(Problem::new(400, "Credentials are not accepted in URLs"));
        }
        if key == "_method" {
            override_method = true
        }
    }
    // A browser cookie never identifies an MCP caller. A supplied, invalid
    // credential must fail even for discovery and public data.
    let (access, scopes) = if h.contains_key(AUTHORIZATION) {
        let Some(hash) = bearer(&h, "mcpa_") else {
            return Ok(challenge(&a, &[]));
        };
        let Some(scopes) = a.lookup(&hash).await?.and_then(|i| i.scopes) else {
            return Ok(challenge(&a, &[]));
        };
        (Some(hash), Some(scopes))
    } else {
        (None, None)
    };
    if override_method
        || [
            "x-http-method-override",
            "x-method-override",
            "x-http-method",
        ]
        .iter()
        .any(|k| h.contains_key(*k))
    {
        return Ok((StatusCode::BAD_REQUEST, Json(invalid())).into_response());
    }
    if h.get("mcp-protocol-version")
        .is_some_and(|v| !VERSIONS.contains(&v.to_str().unwrap_or_default()))
    {
        return Ok((StatusCode::BAD_REQUEST,Json(json!({"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":"Unsupported protocol version"}}))).into_response());
    }
    let options = Options {
        scopes,
        ..Default::default()
    };
    if method == Method::GET {
        if !accepts(&h, "text/event-stream") {
            return Ok((
                StatusCode::METHOD_NOT_ALLOWED,
                [(ALLOW, "POST")],
                Json(json!({"error":"GET requires Accept: text/event-stream"})),
            )
                .into_response());
        }
        if !body.is_empty() {
            return Ok((StatusCode::BAD_REQUEST, Json(invalid())).into_response());
        }
        return Ok(notifications::listen(
            a,
            access,
            options,
            shutdown.map(|s| s.0),
        ));
    }
    let request: Value = serde_json::from_slice(&body).map_err(|_| Problem::invalid())?;
    if !valid_rpc(&request) {
        return Ok((StatusCode::BAD_REQUEST, Json(invalid())).into_response());
    }
    if access.is_none()
        && request["method"] == "tools/call"
        && let Some(name) = request["params"]["name"].as_str()
    {
        let required = grants(name);
        if !required.is_empty() && !required.contains(&"read") {
            return Ok(challenge(&a, required));
        }
    }
    if !accepts(&h, "application/json") || !accepts(&h, "text/event-stream") {
        return Ok((StatusCode::NOT_ACCEPTABLE,Json(json!({"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":"Client must accept both application/json and text/event-stream"}}))).into_response());
    }
    let bridge = Bridge {
        auth: a,
        api,
        access,
    };
    Ok(match dispatch(&bridge, &options, request).await {
        Some(value) => Json(value).into_response(),
        None => StatusCode::ACCEPTED.into_response(),
    })
}
