use anyhow::{Context, bail};
use axum::{
    Json, Router,
    extract::{ConnectInfo, Request, State},
    http::{HeaderMap, Method, header},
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
mod consent;
mod content;
mod home_admin;
mod home_answer;
mod home_author;
mod home_claims;
mod home_collection;
mod home_composer;
mod home_insights;
mod home_knowledge;
mod home_profile;
mod home_social;
mod home_tasks;
mod jobs;
mod recommendations;

type RateBuckets = Arc<Mutex<HashMap<(IpAddr, &'static str), (Instant, u32)>>>;

#[derive(Clone)]
struct Site {
    pool: PgPool,
    auth: Auth,
    origin: String,
    demo: bool,
    readonly: bool,
    personal: jobs::Mode,
    budget: symbia_inference::Budget,
    // Local search, public posts and public comments have separate permissions.
    local_search: Option<symbia_inference::Budget>,
    local_analysis: Option<symbia_inference::Budget>,
    local_discussion: Option<symbia_inference::Budget>,
    wake: jobs::Wake,
    rates: RateBuckets,
    probes: Arc<Mutex<connect_probe::Probes>>,
    release: Option<Arc<symbia_mcp::release::Catalog>>,
    trusted_proxy: bool,
}

impl Site {
    fn discussion_budget(&self) -> &symbia_inference::Budget {
        self.local_discussion.as_ref().unwrap_or(&self.budget)
    }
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

fn local_browser(h: &HeaderMap) -> bool {
    let Some(host @ ("127.0.0.1:4174" | "localhost:4174")) = header_value(h, "host") else {
        return false;
    };
    h.get_all("host").iter().count() == 1
        && h.get_all("origin").iter().count() == 1
        && header_value(h, "origin").is_some_and(|o| o.strip_prefix("http://") == Some(host))
        && !h.contains_key(header::AUTHORIZATION)
        && header_value(h, "sec-fetch-site").is_none_or(|v| v == "same-origin")
}

fn local_test_instance(demo: bool, worker: bool, readonly: bool, port: u16, db: &str) -> bool {
    demo && !worker
        && !readonly
        && port == 4174
        && url::Url::parse(db).is_ok_and(|url| {
            matches!(url.scheme(), "postgres" | "postgresql")
                && url.host_str() == Some("127.0.0.1")
                && url.port() == Some(55437)
                && url.path() == "/symbia_local_dev"
                && url.username() == "symbia_dev"
                && url.query().is_none()
                && url.fragment().is_none()
        })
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
    let read_limit = if site.demo { 1200 } else { 180 };
    let (group, max) = match path {
        "/oauth/register" => ("registration", 12),
        "/oauth/authorize" => ("authorize", 24),
        "/oauth/token" | "/oauth/revoke" => ("oauth", 60),
        // Bound anonymous login rows separately. Polling every five seconds
        // behind a shared IP must not exhaust either reads or account writes.
        "/native/start" => ("native-start", 24),
        "/native/poll" => ("native-poll", 180),
        "/native/bridge" | "/native/exchange" | "/native/approve" => ("native-login", 120),
        "/home/answer" | "/api/v1/ask" if write && site.local_search.is_some() => {
            ("manual-inference", 10)
        }
        _ if write && site.demo => ("writes", 500),
        "/api/v1/ask" | "/api/v1/public-answers" | "/home/answer" if write => ("answers", 10),
        "/home/composer" if write => ("autosave", 120),
        _ if write => ("writes", 30),
        // Scrolling through covers and loading the packaged client must not
        // consume the same bucket as the next feed page or session check.
        _ if path.starts_with("/api/v1/images/") || path.starts_with("/home/avatar/") => {
            ("public-media", read_limit)
        }
        _ if assets::bundled_type(path).is_some() => ("app-assets", read_limit),
        _ => ("public", read_limit),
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
    let app = matches!(request.uri().path(), "/" | "/index.html");
    let mut res = match permit(&site, &request) {
        Ok(()) => next.run(request).await,
        Err(p) => p.into_response(),
    };
    let h = res.headers_mut();
    h.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    h.insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
    h.entry(header::CACHE_CONTROL)
        .or_insert("no-store".parse().unwrap());
    let wasm = if app { " 'wasm-unsafe-eval'" } else { "" };
    let policy = format!(
        "default-src 'self'; script-src 'self'{wasm}; img-src 'self' blob: data: https://avatars.githubusercontent.com; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    );
    h.insert(header::CONTENT_SECURITY_POLICY, policy.parse().unwrap());
    res
}
fn router(site: Site) -> Router {
    let api = Router::new()
        .route("/api/v1/{*tail}", axum::routing::any(api::handle))
        .with_state(site.clone());
    let base = Router::new()
        .route("/home/answer", axum::routing::post(home_answer::handle))
        .route("/home/author", get(home_author::handle))
        .route("/home/admin", get(home_admin::handle))
        .route(
            "/home/composer",
            get(home_composer::handle).post(home_composer::handle),
        )
        .route("/home/composer-drafts", get(home_composer::drafts))
        .route(
            "/home/inbox",
            get(home_social::inbox).post(home_social::inbox),
        )
        .route("/home/people", get(home_social::people))
        .route("/home/claims", get(home_claims::handle))
        .route("/home/collection", get(home_collection::handle))
        .route("/home/tasks", get(home_tasks::handle))
        .route(
            "/home/review-later",
            axum::routing::post(home_composer::defer),
        )
        .route(
            "/home/profile",
            get(home_profile::handle).post(home_profile::handle),
        )
        .route("/home/avatar/{id}", get(home_profile::avatar))
        .route(
            "/home/knowledge-rule",
            get(home_knowledge::rule).post(home_knowledge::rule),
        )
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
    let personal = jobs::Mode::read("PERSONAL_AUTOMATION", jobs::Mode::Wake)?;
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
    let local_search = if enabled("SYMBIA_LOCAL_INFERENCE") {
        if !local_test_instance(demo, worker, readonly, port, &db) {
            bail!("Local inference requires the dedicated loopback development site and database")
        }
        let search = symbia_inference::Budget::load_local_search()?;
        if !search.ready() {
            bail!("Local inference requires a configured public model and a sufficient budget")
        }
        Some(search)
    } else {
        None
    };
    let local_analysis = if enabled("SYMBIA_LOCAL_POST_ANALYSIS") {
        let search = local_search
            .as_ref()
            .context("Post analysis requires the local model gateway")?;
        Some(search.local_post_analysis()?)
    } else {
        None
    };
    let local_discussion = if enabled("SYMBIA_LOCAL_DISCUSSION_ANALYSIS") {
        let search = local_search
            .as_ref()
            .context("Discussion analysis requires the local model gateway")?;
        Some(search.local_discussion_analysis()?)
    } else {
        None
    };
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
    let site = Site {
        release,
        budget,
        local_search,
        local_analysis,
        local_discussion,
        wake: Default::default(),
        pool: pool.clone(),
        auth,
        origin,
        demo,
        readonly,
        personal,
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
    let app = app.layer(axum::Extension(stop.subscribe()));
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

#[cfg(test)]
mod local_inference_tests {
    use super::*;

    #[test]
    fn only_writable_loopback_test_site_can_enable_manual_inference() {
        let db = "postgres://symbia_dev@127.0.0.1:55437/symbia_local_dev";
        assert!(local_test_instance(true, false, false, 4174, db));
        for (demo, worker, readonly, port) in [
            (false, false, false, 4174),
            (true, true, false, 4174),
            (true, false, true, 4174),
            (true, false, false, 4173),
        ] {
            assert!(!local_test_instance(demo, worker, readonly, port, db));
        }
        for other in [
            db.replace("127.0.0.1", "example.org"),
            db.replace("55437", "5432"),
            db.replace("local_dev", "local_test"),
            format!("{db}?host=example.org"),
        ] {
            assert!(!local_test_instance(true, false, false, 4174, &other));
        }
    }

    #[test]
    fn manual_requests_require_matching_local_origin_and_no_token() {
        let mut h = HeaderMap::new();
        h.insert("host", "127.0.0.1:4174".parse().unwrap());
        assert!(!local_browser(&h));
        h.insert("origin", "http://localhost:4174".parse().unwrap());
        assert!(!local_browser(&h));
        h.insert("origin", "http://127.0.0.1:4174".parse().unwrap());
        assert!(local_browser(&h));
        h.insert("sec-fetch-site", "cross-site".parse().unwrap());
        assert!(!local_browser(&h));
        h.insert("sec-fetch-site", "same-origin".parse().unwrap());
        assert!(local_browser(&h));
        h.insert("authorization", "Bearer test".parse().unwrap());
        assert!(!local_browser(&h));
        h.remove("authorization");
        h.append("origin", "http://127.0.0.1:4174".parse().unwrap());
        assert!(!local_browser(&h));
    }
}
