use reqwest::{Client, Method, RequestBuilder, Response, header};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::{env, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    net::TcpListener,
    process::{Child, Command},
    time::timeout,
};
use url::Url;

pub struct Server {
    pub guest: Api,
    pub db: PgPool,
    database_url: Url,
    port: u16,
}

pub fn process(port: u16) -> Command {
    // Run HTTP tests without installing a platform SDK or reading a developer's bundle.
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_symbia-server"));
    cmd.kill_on_drop(true)
        .env_clear()
        .env("SYMBIA_NSH_DIR", root.join("tests/fixtures/web"))
        .env("SYMBIA_EDITOR_DIR", root.join("../../apps/symbia/editor"))
        .env("PORT", port.to_string())
        .env("PUBLIC_WORKER", "off")
        .env("PERSONAL_AUTOMATION", "off")
        .stdin(Stdio::null());
    for key in ["SystemRoot", "PATH", "TEMP", "TMP"] {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
    #[cfg(windows)]
    cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    cmd
}

pub fn demo(database_url: &Url, port: u16) -> Command {
    let mut cmd = process(port);
    cmd.arg("--demo")
        .env("SYMBIA_DEMO_DATABASE_URL", database_url.as_str())
        .env("PUBLIC_BUDGET_UNIT", "tokens")
        .env("PUBLIC_BUDGET_TOKENS", "250000")
        .env("PUBLIC_ANSWER_BUDGET_TOKENS", "100000");
    cmd
}

pub async fn launch(command: &mut Command, port: u16) -> Child {
    let mut child = command.stdout(Stdio::piped()).spawn().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap()).lines();
    let ready = timeout(Duration::from_secs(30), stdout.next_line())
        .await
        .expect("server startup timeout")
        .unwrap();
    assert_eq!(ready, Some(format!("Symbia listening on 127.0.0.1:{port}")));
    child
}

pub async fn with_database<F: Future<Output = ()> + 'static>(
    test: impl FnOnce(Url) -> F + 'static,
) {
    let mut url = Url::parse(&env::var("TEST_DATABASE_URL").unwrap()).unwrap();
    assert!(
        matches!(url.scheme(), "postgres" | "postgresql")
            && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
            && url.query().is_none()
            && url.fragment().is_none()
            && url.path().ends_with("_test"),
        "requires a local *_test database URL without overrides"
    );
    let admin = PgPool::connect(url.as_str()).await.unwrap();
    let actual: String = sqlx::query_scalar("SELECT current_database()")
        .fetch_one(&admin)
        .await
        .unwrap();
    assert!(actual.ends_with("_test"));
    let name = format!("symbia_http_{}", uuid::Uuid::new_v4().simple());
    url.set_path(&name);
    sqlx::query(&format!("CREATE DATABASE {name}"))
        .execute(&admin)
        .await
        .unwrap();

    // Catch assertions and timeouts before dropping only this run's database.
    let local = tokio::task::LocalSet::new();
    let task = local.spawn_local(async move { test(url).await });
    let result = local.run_until(task).await;
    sqlx::query(&format!("DROP DATABASE {name} WITH (FORCE)"))
        .execute(&admin)
        .await
        .unwrap();
    admin.close().await;
    result.unwrap();
}

pub async fn isolated<F: Future<Output = ()> + 'static>(test: impl FnOnce(Server) -> F + 'static) {
    with_database(move |url| async move {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let mut child = launch(&mut demo(&url, port), port).await;
        let db = PgPool::connect(url.as_str()).await.unwrap();
        let guest = Api::guest(port);
        let run = test(Server {
            guest,
            db: db.clone(),
            database_url: url,
            port,
        });
        timeout(Duration::from_secs(90), run)
            .await
            .expect("HTTP scenario timed out");
        child.kill().await.unwrap();
        db.close().await;
    })
    .await
}

impl Server {
    pub async fn drain(&self) {
        let status = demo(&self.database_url, self.port)
            .args(["--worker", "--once"])
            .status()
            .await
            .unwrap();
        assert!(status.success(), "one-shot worker failed");
        let running: i64 =
            sqlx::query_scalar("SELECT count(*) FROM graph_jobs WHERE status='running'")
                .fetch_one(&self.db)
                .await
                .unwrap();
        assert_eq!(running, 0);
    }
}

#[derive(Clone)]
pub struct Api {
    client: Client,
    origin: String,
    cookie: Option<String>,
    token: Option<String>,
}

impl Api {
    pub fn guest(port: u16) -> Self {
        Self {
            client: Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .no_proxy()
                .timeout(Duration::from_secs(15))
                .build()
                .unwrap(),
            origin: format!("http://127.0.0.1:{port}"),
            cookie: None,
            token: None,
        }
    }

    pub async fn login(&self, id: &str) -> Self {
        let response = self
            .send(
                self.request(Method::POST, "/auth/demo")
                    .json(&json!({"userId":id})),
                &[200],
            )
            .await;
        let cookie = response.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .split_once(';')
            .unwrap()
            .0
            .to_owned();
        Self {
            cookie: Some(cookie),
            ..self.clone()
        }
    }

    pub fn with_token(&self, value: &str) -> Self {
        assert!(!value.is_empty());
        Self {
            token: Some(value.to_owned()),
            ..self.clone()
        }
    }

    fn request(&self, method: Method, path: &str) -> RequestBuilder {
        self.site_request(method, &format!("/api/v1{path}"))
            .header(header::CONTENT_TYPE, "application/json")
    }

    pub fn site_request(&self, method: Method, path: &str) -> RequestBuilder {
        let mut req = self
            .client
            .request(method, format!("{}{path}", self.origin));
        if let Some(cookie) = &self.cookie {
            req = req.header(header::COOKIE, cookie);
        }
        if let Some(token) = &self.token {
            req = req.bearer_auth(token);
        }
        req
    }

    async fn send(&self, req: RequestBuilder, expected: &[u16]) -> Response {
        let req = req.build().unwrap();
        let operation = format!("{} {}", req.method(), req.url().path());
        let response = self.client.execute(req).await.unwrap();
        assert_eq!(
            response.headers()[header::CACHE_CONTROL],
            "no-store",
            "{operation}"
        );
        let status = response.status().as_u16();
        assert!(
            expected.contains(&status),
            "{operation} expected {expected:?} got {status}"
        );
        response
    }

    pub async fn check(&self, method: Method, path: &str, expected: &[u16], cross_site: bool) {
        let mut req = self.request(method.clone(), path);
        if method == Method::POST {
            let payload = json!({});
            req = req.json(&payload);
        }
        if cross_site {
            req = req.header(header::ORIGIN, "https://elsewhere.invalid");
        }
        self.send(req, expected).await.bytes().await.unwrap();
    }

    pub async fn get(&self, path: &str) -> Value {
        self.send(self.request(Method::GET, path), &[200])
            .await
            .json()
            .await
            .unwrap()
    }

    pub async fn post(&self, path: &str, value: Value) -> Value {
        self.submit(path, &value, None, 200).await
    }

    pub async fn submit(
        &self,
        path: &str,
        value: &Value,
        key: Option<&str>,
        expected: u16,
    ) -> Value {
        let mut req = self.request(Method::POST, path).json(value);
        if let Some(key) = key {
            req = req.header("idempotency-key", key);
        }
        self.send(req, &[expected]).await.json().await.unwrap()
    }

    pub async fn html(&self, path: &str, status: u16) -> String {
        let response = self.site_request(Method::GET, path).send().await.unwrap();
        assert_eq!(response.status().as_u16(), status, "{path}");
        response.text().await.unwrap()
    }

    pub async fn redirect(&self, path: &str, destination: &str) {
        let response = self
            .send(self.site_request(Method::GET, path), &[303])
            .await;
        assert_eq!(response.headers()[header::LOCATION], destination, "{path}");
    }
}
