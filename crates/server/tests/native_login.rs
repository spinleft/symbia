//! Real server, synthetic GitHub browser sessions and separate WebView and API cookies.
//! All HTTP requests use loopback, even when checking the production cookie attributes.
#[allow(dead_code)]
mod support;

use reqwest::{Method, RequestBuilder, Response, header};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;
use support::Api;

const ORIGIN: &str = "https://community.example";
const ALICE: &str = "__Host-symbia_sid=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const BOB: &str = "__Host-symbia_sid=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

async fn production<F: Future<Output = ()> + 'static>(
    case: impl FnOnce(Api, PgPool) -> F + 'static,
) {
    support::with_database(move |url| async move {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let mut cmd = support::process(port);
        cmd.arg("--loopback")
            .env("SYMBIA_ENV", "production")
            .env("SITE_URL", ORIGIN)
            .env("DATABASE_URL", url.as_str())
            .env("GITHUB_CLIENT_ID", "test-client")
            .env("GITHUB_CLIENT_SECRET", "test-secret");
        drop(listener);
        let mut child = support::launch(&mut cmd, port).await;
        let db = PgPool::connect(url.as_str()).await.unwrap();
        for (owner, cookie) in [("gh-101", ALICE), ("gh-202", BOB)] {
            sqlx::query("INSERT INTO users(id,name) VALUES($1,$1)")
                .bind(owner)
                .execute(&db)
                .await
                .unwrap();
            sqlx::query(
                "INSERT INTO auth_sessions(digest,owner_id,expires_at)
                 VALUES(translate(encode(sha256(convert_to($1,'UTF8')),'base64'),'+/=','-_'),
                        $2,now()+interval '1 hour')",
            )
            .bind(cookie.split_once('=').unwrap().1)
            .bind(owner)
            .execute(&db)
            .await
            .unwrap();
        }
        case(Api::guest(port), db.clone()).await;
        child.kill().await.unwrap();
        db.close().await;
    })
    .await;
}

async fn send(req: RequestBuilder, status: u16) -> Response {
    let res = req.send().await.unwrap();
    assert_eq!(res.status(), status, "{}", res.url().path());
    if status != 200 {
        assert!(!res.headers().contains_key(header::SET_COOKIE));
    }
    res
}

async fn read(req: RequestBuilder) -> Value {
    send(req, 200).await.json().await.unwrap()
}

fn cookie(res: &Response) -> String {
    let raw = res.headers()[header::SET_COOKIE].to_str().unwrap();
    assert!(raw.starts_with("__Host-symbia_sid="));
    for attribute in ["Path=/", "Secure", "HttpOnly", "SameSite=Lax", "Max-Age="] {
        assert!(raw.contains(attribute));
    }
    raw.split_once(';').unwrap().0.to_owned()
}

fn native(api: &Api, path: &str, body: Value) -> RequestBuilder {
    api.site_request(Method::POST, path)
        .header("x-symbia-native", "1")
        .json(&body)
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn exhausting_static_reads_does_not_block_session_or_feed() {
    production(|api, _| async move {
        for _ in 0..180 {
            send(api.site_request(Method::GET, "/mark.svg"), 200).await;
        }
        send(api.site_request(Method::GET, "/mark.svg"), 429).await;
        send(api.site_request(Method::GET, "/api/v1/state"), 200).await;
        send(api.site_request(Method::GET, "/api/v1/feed"), 200).await;
    })
    .await;
}

#[derive(Deserialize)]
struct Flow {
    id: String,
    code: Option<String>,
    proof: String,
    bind: String,
}

impl Flow {
    async fn start(api: &Api, mode: &str) -> Self {
        let res = send(native(api, "/native/start", json!({"mode":mode})), 200).await;
        assert_eq!(res.headers()[header::CACHE_CONTROL], "no-store");
        assert!(!res.headers().contains_key(header::SET_COOKIE));
        let flow: Self = res.json().await.unwrap();
        assert_eq!(
            flow.code.as_deref().map(str::len),
            (mode == "login").then_some(8)
        );
        assert_ne!(flow.proof, flow.bind);
        assert_ne!(flow.proof, flow.id);
        flow
    }

    fn consent(&self, api: &Api, browser: &str, code: &str, approve: bool) -> RequestBuilder {
        api.site_request(Method::POST, "/native/approve")
            .header(header::COOKIE, browser)
            .json(&json!({"id":self.id,"code":code,"approve":approve}))
    }

    fn approve(&self, api: &Api, browser: &str) -> RequestBuilder {
        self.consent(api, browser, self.code.as_ref().unwrap(), true)
            .header(
                "x-symbia-account",
                if browser == BOB { "gh-202" } else { "gh-101" },
            )
            .header(header::ORIGIN, ORIGIN)
    }

    async fn poll(&self, api: &Api, status: &str) {
        let req = native(api, "/native/poll", json!({"proof":self.proof}));
        assert_eq!(read(req).await["status"], status);
    }

    fn bridge(&self, api: &Api) -> RequestBuilder {
        api.site_request(Method::GET, "/native/bridge")
            .header("x-symbia-bind", &self.bind)
    }

    fn exchange(&self, api: &Api) -> RequestBuilder {
        native(api, "/native/exchange", json!({"proof":self.proof}))
    }

    async fn session(&self, api: &Api, account: &str) -> String {
        let res = send(self.exchange(api), 200).await;
        let sid = cookie(&res);
        let result: Value = res.json().await.unwrap();
        assert_eq!(
            result,
            json!({"status":"ok","account":account,"firstLogin":false})
        );
        sid
    }
}

fn state(api: &Api, sid: &str) -> RequestBuilder {
    api.site_request(Method::GET, "/api/v1/state")
        .header(header::COOKIE, sid)
}

fn editor(api: &Api, method: Method, sid: &str, owner: &str) -> RequestBuilder {
    api.site_request(method, "/home/composer?slot=new")
        .header(header::COOKIE, sid)
        .header("x-symbia-account", owner)
}

async fn logout(api: &Api, sid: &str) {
    send(
        api.site_request(Method::POST, "/api/v1/logout")
            .header(header::COOKIE, sid)
            .json(&json!({})),
        200,
    )
    .await;
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn a_bound_device_is_independent_of_its_browser_and_start_rate_limit() {
    production(|api, db| async move {
        let login = Flow::start(&api, "login").await;
        let restore = Flow::start(&api, "restore").await;
        let other = Flow::start(&api, "restore").await;
        for _ in 3..24 {
            Flow::start(&api, "login").await;
        }
        send(native(&api, "/native/start", json!({"mode":"login"})), 429).await;
        send(login.approve(&api, ALICE), 200).await;
        login.poll(&api, "approved").await;
        let device = cookie(&send(login.bridge(&api), 200).await);
        let short_lived: bool = sqlx::query_scalar(
            "SELECT expires_at>now() AND expires_at<=now()+interval '1 minute'
             FROM native_logins WHERE id=$1",
        )
        .bind(&login.id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert!(short_lived);
        logout(&api, ALICE).await;
        let app = login.session(&api, "gh-101").await;
        assert_eq!(read(state(&api, &app)).await["user"]["id"], "gh-101");

        // Binding an almost-expired request must never extend its lifetime.
        let expiry: chrono::DateTime<chrono::Utc> = sqlx::query_scalar(
            "UPDATE native_logins SET expires_at=now()+interval '30 seconds'
             WHERE id=$1 RETURNING expires_at",
        )
        .bind(&restore.id)
        .fetch_one(&db)
        .await
        .unwrap();
        send(restore.bridge(&api).header(header::COOKIE, &device), 200).await;
        let bound_expiry: chrono::DateTime<chrono::Utc> =
            sqlx::query_scalar("SELECT expires_at FROM native_logins WHERE id=$1")
                .bind(&restore.id)
                .fetch_one(&db)
                .await
                .unwrap();
        assert_eq!(bound_expiry, expiry);
        send(other.bridge(&api).header(header::COOKIE, &device), 200).await;
        let (first, second) =
            tokio::join!(restore.exchange(&api).send(), other.exchange(&api).send());
        let (first, second) = (first.unwrap(), second.unwrap());
        let renewed = match (first.status().as_u16(), second.status().as_u16()) {
            (200, 401) => cookie(&first),
            (401, 200) => cookie(&second),
            statuses => panic!("concurrent restoration returned {statuses:?}"),
        };
        assert_eq!(read(state(&api, &renewed)).await["user"]["id"], "gh-101");
        assert!(read(state(&api, &app)).await["user"].is_null());
        logout(&api, &device).await;
        assert!(read(state(&api, &renewed)).await["user"].is_null());
    })
    .await
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn restore_rotate_switch_and_logout_preserve_editor_ownership() {
    production(|api, _| async move {
        let login = Flow::start(&api, "login").await;
        send(login.approve(&api, ALICE), 200).await;
        login.poll(&api, "approved").await;
        let page = send(login.bridge(&api), 200).await;
        let device = cookie(&page);
        assert!(!page.text().await.unwrap().contains("<script"));
        let app = login.session(&api, "gh-101").await;
        assert_ne!(device, app);
        for sid in [&device, &app] {
            assert_eq!(read(state(&api, sid)).await["user"]["id"], "gh-101");
        }
        let draft = json!({"snapshot":{"title":"Private","doc":{"type":"doc"},"items":[]}});
        send(
            editor(&api, Method::POST, &device, "gh-101").json(&draft),
            200,
        )
        .await;
        let restore = Flow::start(&api, "restore").await;
        send(restore.bridge(&api).header(header::COOKIE, &device), 200).await;
        let renewed = restore.session(&api, "gh-101").await;
        assert_ne!(app, renewed);
        assert!(read(state(&api, &app)).await["user"].is_null());
        let copy = read(editor(&api, Method::GET, &renewed, "gh-101")).await;
        assert_eq!(copy["snapshot"], draft["snapshot"]);

        let swap = Flow::start(&api, "login").await;
        // The device being authorized cannot stand in for a signed-in browser.
        for sid in [&device, &renewed] {
            send(swap.approve(&api, sid), 403).await;
        }
        send(swap.approve(&api, BOB), 200).await;
        let next_device =
            cookie(&send(swap.bridge(&api).header(header::COOKIE, &device), 200).await);
        let next_app = swap.session(&api, "gh-202").await;
        for sid in [&device, &renewed] {
            send(editor(&api, Method::GET, sid, "gh-101"), 401).await;
        }
        send(
            editor(&api, Method::POST, &next_device, "gh-101").json(&draft),
            409,
        )
        .await;
        assert!(
            read(editor(&api, Method::GET, &next_device, "gh-202"))
                .await
                .is_null()
        );
        logout(&api, &next_app).await;
        for sid in [&next_app, &next_device] {
            assert!(read(state(&api, sid)).await["user"].is_null());
        }
        assert_eq!(read(state(&api, BOB)).await["user"]["id"], "gh-202");
        for sid in [next_device.as_str(), BOB] {
            let restore = Flow::start(&api, "restore").await;
            send(restore.bridge(&api).header(header::COOKIE, sid), 200).await;
            assert_eq!(
                read(restore.exchange(&api)).await,
                json!({"status":"guest"})
            );
        }
    })
    .await
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn consent_and_exchange_require_separate_credentials_and_are_single_use() {
    production(|api, _| async move {
        let start = || native(&api, "/native/start", json!({"mode":"login"}));
        send(start().header(header::ORIGIN, ORIGIN), 403).await;
        send(start().header(header::COOKIE, ALICE), 403).await;
        send(start().bearer_auth("other"), 403).await;
        send(
            api.site_request(Method::POST, "/native/start")
                .json(&json!({"mode":"login"})),
            403,
        )
        .await;
        let login = Flow::start(&api, "login").await;
        login.poll(&api, "pending").await;
        let path = format!("/native/authorize/{}", login.id);
        let page = send(
            api.site_request(Method::GET, &path)
                .header(header::COOKIE, ALICE),
            200,
        )
        .await;
        let html = page.text().await.unwrap();
        assert!(html.contains("gh-101"));
        for secret in [&login.proof, &login.bind, login.code.as_ref().unwrap()] {
            assert!(!html.contains(secret));
        }
        send(login.bridge(&api), 401).await;
        send(login.exchange(&api), 401).await;
        let approval = || login.consent(&api, ALICE, login.code.as_ref().unwrap(), true);
        send(approval(), 403).await;
        send(
            approval().header(header::ORIGIN, "https://elsewhere.invalid"),
            403,
        )
        .await;
        send(approval().header(header::ORIGIN, ORIGIN), 409).await;
        send(
            approval()
                .header(header::ORIGIN, ORIGIN)
                .header("x-symbia-account", "gh-202"),
            409,
        )
        .await;
        send(login.approve(&api, ALICE), 200).await;
        send(login.approve(&api, BOB), 410).await;
        send(
            api.site_request(Method::HEAD, "/native/bridge")
                .header("x-symbia-bind", &login.bind),
            403,
        )
        .await;
        send(
            api.site_request(Method::GET, "/native/bridge?bind=example")
                .header("x-symbia-bind", &login.bind),
            400,
        )
        .await;
        send(
            login.bridge(&api).header("sec-fetch-site", "cross-site"),
            403,
        )
        .await;
        send(login.bridge(&api), 200).await;
        send(login.bridge(&api), 401).await;
        send(
            native(&api, "/native/exchange", json!({"proof":login.bind})),
            401,
        )
        .await;
        let exchange = || async { login.exchange(&api).send().await.unwrap().status().as_u16() };
        let (a, b) = tokio::join!(exchange(), exchange());
        assert!(matches!((a, b), (200, 401) | (401, 200)));
        login.poll(&api, "expired").await;
    })
    .await
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn denial_expiry_revocation_and_bans_prevent_device_binding() {
    production(|api, db| async move {
        let refused = Flow::start(&api, "login").await;
        send(
            refused
                .consent(&api, ALICE, "", false)
                .header("x-symbia-account", "gh-101")
                .header(header::ORIGIN, ORIGIN),
            200,
        )
        .await;
        refused.poll(&api, "denied").await;
        send(refused.approve(&api, ALICE), 410).await;
        let locked = Flow::start(&api, "login").await;
        let wrong = if locked.code.as_deref() == Some("AAAAAAAA") {
            "BBBBBBBB"
        } else {
            "AAAAAAAA"
        };
        for status in [400, 400, 400, 400, 410] {
            send(
                locked
                    .consent(&api, ALICE, wrong, true)
                    .header("x-symbia-account", "gh-101")
                    .header(header::ORIGIN, ORIGIN),
                status,
            )
            .await;
        }
        locked.poll(&api, "denied").await;
        let expired = Flow::start(&api, "login").await;
        sqlx::query("UPDATE native_logins SET expires_at=now() WHERE id=$1")
            .bind(&expired.id)
            .execute(&db)
            .await
            .unwrap();
        expired.poll(&api, "expired").await;
        send(expired.approve(&api, ALICE), 410).await;
        let revoked = Flow::start(&api, "login").await;
        send(revoked.approve(&api, ALICE), 200).await;
        logout(&api, ALICE).await;
        send(revoked.bridge(&api), 401).await;
        let banned = Flow::start(&api, "login").await;
        send(banned.approve(&api, BOB), 200).await;
        sqlx::query("UPDATE users SET banned=true WHERE id='gh-202'")
            .execute(&db)
            .await
            .unwrap();
        send(banned.bridge(&api), 401).await;
        let count: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM auth_sessions WHERE native_device OR parent_digest IS NOT NULL",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(count, 0);
    })
    .await
}
