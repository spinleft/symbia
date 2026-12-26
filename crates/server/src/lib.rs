use anyhow::{Context, bail};
use axum::{
    Json, Router,
    extract::{ConnectInfo, Request, State},
    http::{HeaderMap, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
};
use serde_json::{Value, json};
use sqlx::{PgPool, postgres::PgPoolOptions};
use std::{
    collections::HashMap,
    env,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use symbia_contracts::{Problem, Result};
use symbia_domain::check;
use symbia_identity::{Auth, Identity};

mod api;
mod assets;
mod connect_probe;
mod html;
mod jobs;

type RateBuckets = Arc<Mutex<HashMap<(IpAddr, &'static str), (Instant, u32)>>>;

#[derive(Clone)]
struct Site {
    pool: PgPool,
    auth: Auth,
    origin: String,
    demo: bool,
    readonly: bool,
    gpui: bool,
    bundle: Option<String>,
    budget: symbia_inference::Budget,
    wake: jobs::Wake,
    rates: RateBuckets,
    probes: Arc<Mutex<connect_probe::Probes>>,
    release: Option<Arc<symbia_mcp::release::Catalog>>,
    trusted_proxy: bool,
}

fn enabled(name: &str) -> bool {
    env::var(name).is_ok_and(|v| v == "on")
}
fn env_set(name: &str) -> bool {
    env::var(name).is_ok_and(|v| !v.trim().is_empty())
}
fn header_value<'a>(headers: &'a HeaderMap, key: &str) -> Option<&'a str> {
    headers.get(key).and_then(|v| v.to_str().ok())
}

fn permit(site: &Site, request: &Request) -> Result<()> {
    let (method, h, path) = (request.method(), request.headers(), request.uri().path());
    check(
        matches!(
            *method,
            Method::GET | Method::HEAD | Method::OPTIONS | Method::POST | Method::DELETE
        ),
        405,
        "Method not allowed",
    )?;
    for name in [
        "authorization",
        "content-type",
        "sec-fetch-site",
        "x-symbia-account",
    ] {
        check(
            h.get_all(name).iter().count() <= 1
                && (!h.contains_key(name) || header_value(h, name).is_some()),
            400,
            "Invalid request",
        )?;
    }
    let write = !matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS);
    if write || path == "/mcp" {
        let origin = header_value(h, "origin");
        let local = site.demo
            && origin.is_some_and(|o| {
                o.replace("127.0.0.1", "localhost") == site.origin.replace("127.0.0.1", "localhost")
            });
        check(
            (!h.contains_key("origin") || origin == Some(site.origin.as_str()) || local)
                && h.get_all("origin").iter().count() <= 1
                && header_value(h, "sec-fetch-site") != Some("cross-site"),
            403,
            "Invalid origin",
        )?;
        if method == Method::POST {
            let mime = if matches!(path, "/oauth/token" | "/oauth/revoke") {
                "application/x-www-form-urlencoded"
            } else {
                "application/json"
            };
            check(
                header_value(h, "content-type")
                    .and_then(|s| s.split(';').next())
                    .is_some_and(|s| s.trim().eq_ignore_ascii_case(mime)),
                415,
                "Unexpected content type",
            )?;
        }
    }
    let peer = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|a| a.0.ip())
        .unwrap_or(IpAddr::from([127, 0, 0, 1]));
    let ip = if !site.trusted_proxy {
        peer
    } else {
        header_value(h, "x-forwarded-for")
            .and_then(|v| v.rsplit(',').next()?.trim().parse().ok())
            .unwrap_or(peer)
    };
    let (group, max) = match path {
        "/oauth/register" => ("registration", 12),
        "/oauth/authorize" => ("authorize", 24),
        "/oauth/token" | "/oauth/revoke" => ("oauth", 60),
        _ if write && site.demo => ("writes", 500),
        "/api/v1/ask" | "/api/v1/public-answers" if write => ("answers", 10),
        _ if write => ("writes", 30),
        _ => ("public", if site.demo { 1200 } else { 180 }),
    };
    let mut rates = site.rates.lock().map_err(|_| Problem::unavailable())?;
    if rates.len() > 10000 {
        rates.retain(|_, (start, _)| start.elapsed() < Duration::from_secs(60));
        check(
            rates.len() <= 10000 || rates.contains_key(&(ip, group)),
            429,
            "Too many requests",
        )?;
    }
    let entry = rates.entry((ip, group)).or_insert((Instant::now(), 0));
    if entry.0.elapsed() >= Duration::from_secs(60) {
        *entry = (Instant::now(), 0);
    }
    entry.1 = entry.1.saturating_add(1);
    check(entry.1 <= max, 429, "Too many requests")
}
async fn guard(State(site): State<Site>, request: Request, next: Next) -> Response {
    let mut res = match permit(&site, &request) {
        Ok(()) => next.run(request).await,
        Err(p) => p.into_response(),
    };
    let h = res.headers_mut();
    h.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    h.insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
    h.entry(header::CACHE_CONTROL)
        .or_insert("no-store".parse().unwrap());
    h.insert(header::CONTENT_SECURITY_POLICY,"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data: https://avatars.githubusercontent.com; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'".parse().unwrap());
    res
}
fn router(site: Site) -> Router {
    let api = Router::new()
        .route("/api/v1/{*tail}", axum::routing::any(api::handle))
        .with_state(site.clone());
    let base = Router::new()
        .route(
            "/healthz",
            get(|| async { Json(json!({"ok":true,"version":"0.1.0-alpha"})) }),
        )
        .fallback(assets::serve)
        .with_state(site.clone());
    let base = if site.readonly {
        base
    } else {
        base.merge(symbia_identity::router(site.auth.clone(), api.clone()))
    };
    // Concrete identity paths take priority. Internal MCP requests enter the same
    // scoped API dispatcher, without forwarding ambient cookies or client headers.
    base.merge(api)
        .layer(middleware::from_fn_with_state(site, guard))
}

#[tokio::main]
pub async fn start(worker: bool) -> anyhow::Result<()> {
    let flag = |name: &str| env::args().any(|arg| arg == name);
    let worker = worker || flag("--worker");
    let demo = flag("--demo");
    let readonly = flag("--read-only");
    if readonly && worker {
        bail!("Read-only instances cannot run workers")
    }
    let budget = symbia_inference::Budget::load(demo)?;
    let public = jobs::Mode::read("PUBLIC_WORKER", jobs::Mode::Wake)?;
    let personal = jobs::Mode::read(
        "PERSONAL_AUTOMATION",
        if demo {
            jobs::Mode::Wake
        } else {
            jobs::Mode::Off
        },
    )?;
    let port = env::var("PORT")
        .unwrap_or_else(|_| "3000".into())
        .parse::<u16>()?;
    let local = format!("http://localhost:{port}");
    let origin = if demo {
        local
    } else {
        env::var("SITE_URL").unwrap_or(local)
    };
    let url = url::Url::parse(&origin)?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        bail!("SITE_URL must be an HTTP(S) origin")
    }
    let origin = url.origin().ascii_serialization();
    if demo && (readonly || env::var("SYMBIA_ENV").as_deref() == Ok("production")) {
        bail!("Demo requires a local writable test instance")
    }
    // Fail before opening the database if a configured signing key cannot be used.
    let serve_releases = !worker && !readonly;
    let mut release = None;
    if serve_releases
        && let Some(path) = env::var_os("SYMBIA_RELEASE_KEY_FILE").filter(|s| !s.is_empty())
    {
        let key = std::fs::read(path).context("Cannot read SYMBIA_RELEASE_KEY_FILE")?;
        release = Some(Arc::new(symbia_mcp::release::Catalog::build(
            &origin,
            Some(&key),
        )?));
    }
    let db = env::var(if demo {
        "SYMBIA_DEMO_DATABASE_URL"
    } else {
        "DATABASE_URL"
    })
    .context("PostgreSQL URL required")?;
    if demo
        && !matches!(
            url::Url::parse(&db)?.host_str(),
            Some("localhost" | "127.0.0.1" | "[::1]")
        )
    {
        bail!("Demo database must be local")
    }
    let pool = PgPoolOptions::new()
        .max_connections(10)
        .acquire_timeout(Duration::from_secs(15))
        .after_connect(move |conn, _| {
            Box::pin(async move {
                sqlx::query("SET TIME ZONE 'UTC'")
                    .execute(&mut *conn)
                    .await?;
                if readonly {
                    sqlx::query("SET default_transaction_read_only=on")
                        .execute(&mut *conn)
                        .await?;
                }
                Ok(())
            })
        })
        .connect(&db)
        .await
        .context("PostgreSQL connection failed")?;
    let auth = Auth::new(pool.clone(), &origin, demo)?;
    if serve_releases && release.is_none() && symbia_mcp::clients::origin(&origin).is_some() {
        release = Some(Arc::new(auth.agent_release()?));
    }
    if readonly {
        symbia_postgres::verify(&pool).await?;
    } else {
        symbia_postgres::migrate(&pool).await?;
        symbia_postgres::seed(&pool, demo).await?;
    }
    // Pick up a built client by default. Public HTML and the API also work
    // from a standalone server binary without a web bundle.
    let gpui = !worker && env::var("SYMBIA_GPUI").as_deref() != Ok("off");
    let bundle = if gpui { assets::current().await } else { None };
    let site = Site {
        release,
        budget,
        wake: Default::default(),
        pool: pool.clone(),
        auth,
        origin,
        demo,
        readonly,
        gpui,
        bundle,
        rates: Default::default(),
        probes: Default::default(),
        trusted_proxy: !demo && !readonly && enabled("TRUST_PROXY"),
    };
    if worker {
        if flag("--once") {
            jobs::once(&site).await?;
        } else {
            let jobs = jobs::Jobs::start(&site, jobs::Mode::Resident, jobs::Mode::Off);
            println!("Community worker ready");
            shutdown().await;
            jobs.stop().await;
        }
        pool.close().await;
        return Ok(());
    }
    let app = router(site.clone());
    let host = if demo || readonly || flag("--loopback") {
        "127.0.0.1"
    } else {
        "0.0.0.0"
    };
    let listener = tokio::net::TcpListener::bind((host, port)).await?;
    let jobs = jobs::Jobs::start(&site, public, personal);
    let stop = jobs.signal();
    println!("Symbia listening on {host}:{port}");
    let serving = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        shutdown().await;
        // Stop queue claims before draining active HTTP requests. A request
        // finishing during shutdown may still issue a wake notification.
        stop.send_replace(true);
    })
    .await;
    jobs.stop().await;
    pool.close().await;
    serving?;
    Ok(())
}
async fn shutdown() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut sig) = signal(SignalKind::terminate()) {
            tokio::select! {_ = sig.recv()=>(),_ = tokio::signal::ctrl_c()=>()}
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}
