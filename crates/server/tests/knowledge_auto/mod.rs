use crate::support::{Api, demo, launch, with_database};
use reqwest::{Method, RequestBuilder, header};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::time::Duration;
use tokio::{net::TcpListener, time::sleep};

const RULE: &str = "/home/knowledge-rule";
const INSIGHTS: &str = "/home/insights";

fn request(api: &Api, method: Method, path: &str, account: &str) -> RequestBuilder {
    api.site_request(method, path)
        .header("sec-fetch-site", "same-origin")
        .header("x-symbia-account", account)
}

async fn read(req: RequestBuilder) -> Value {
    let res = req.send().await.unwrap();
    let status = res.status();
    assert!(
        res.headers()[header::CACHE_CONTROL]
            .to_str()
            .unwrap()
            .contains("no-store")
    );
    let body = res.text().await.unwrap();
    assert_eq!(status, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

async fn rejected(req: RequestBuilder, expected: u16) {
    let res = req.send().await.unwrap();
    assert_eq!(res.status(), expected);
}

async fn wait_for_work(db: &PgPool, count: usize) {
    // Poll the queue directly. No browser visit or manual synthesis request
    // should be necessary to run a newly authorized source through the worker.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let rows: Vec<(String, String, String, Option<String>)> = sqlx::query_as(
            "SELECT owner,kind,status,error FROM knowledge_jobs ORDER BY created_at,id",
        )
        .fetch_all(db)
        .await
        .unwrap();
        assert_eq!(rows.len(), count, "unexpected work: {rows:?}");
        assert!(
            rows.iter().all(|(owner, _, status, _)| owner == "alice"
                && matches!(status.as_str(), "pending" | "running" | "succeeded")),
            "{rows:?}"
        );
        if rows.iter().all(|(_, _, status, _)| status == "succeeded") {
            return;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "worker did not finish: {rows:?}"
        );
        sleep(Duration::from_millis(60)).await;
    }
}

// This ledger survives rule replacement and disabling. Replaying a history
// job could leave the exact same final knowledge, but would charge twice.
async fn assert_calls(db: &PgPool, expected: i64) {
    let (calls, succeeded) = sqlx::query_as::<_, (i64, i64)>(
        "SELECT count(*),count(*) FILTER (WHERE run_status='succeeded' AND status='charged')
         FROM usage_ledger WHERE payer='alice' AND purpose='automation'",
    )
    .fetch_one(db)
    .await
    .unwrap();
    assert_eq!((calls, succeeded), (expected, expected));
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn first_opt_in_processes_history_once_then_only_new_sources_without_opening_the_library() {
    with_database(|url| async move {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let origin = format!("http://127.0.0.1:{port}");
        let mut cmd = demo(&url, port);
        cmd.env("PERSONAL_AUTOMATION", "wake")
            .env("PUBLIC_WORKER", "off");
        drop(listener);
        let mut child = launch(&mut cmd, port).await;
        let db = PgPool::connect(url.as_str()).await.unwrap();
        let guest = Api::guest(port);
        let alice = guest.login("alice").await;
        let bob = guest.login("bob").await;
        let status = || request(&alice, Method::GET, RULE, "alice");
        let change =
            || request(&alice, Method::POST, RULE, "alice").header(header::ORIGIN, &origin);
        let enable = json!({"enabled":true, "confirmed":true, "connectionId":"demo",
            "model":"openai/gpt-4.1-mini"});
        let before = "授权前的第五次测量用时为十秒。";
        let previous_bookmark = "木窗关严后，读数降低了三分贝。";
        let previous_experience = "更换照明后，桌面照度提高了四十勒克斯。";
        let own = "室温下第二次测量用时减少了两秒。";
        let saved = "保持相同水量时，预热使烧水用时缩短了十秒。";
        let private = "关窗后室内的噪声读数下降了五分贝。";

        let pristine = read(status()).await;
        assert_eq!(pristine["firstRun"], true);
        assert_eq!(pristine["historyCount"], 0);
        let old_post = alice
            .post("/items", json!({"title":"旧记录","body":before}))
            .await;
        let old_saved = bob
            .post("/items", json!({"title":"窗户隔声","body":previous_bookmark}))
            .await;
        // Alice's own post is both published and bookmarked. Count it once.
        for post in [&old_post, &old_saved] {
            alice
                .post(
                    "/marks",
                    json!({"kind":"bookmark","target":post["item"]["id"],"enabled":true}),
                )
                .await;
        }
        let old_note = alice
            .post(
                "/experiences",
                json!({"space":"personal","title":"书桌照明","summary":previous_experience,"outcome":"success"}),
            )
            .await;
        let other = bob
            .post("/items", json!({"title":"水壶实验","body":saved}))
            .await;
        let initial = read(status()).await;
        assert_eq!(initial["owner"], "alice");
        assert_eq!(initial["available"], true);
        assert_eq!(initial["enabled"], false);
        assert_eq!(initial["firstRun"], true);
        assert_eq!(initial["historyCount"], 3);
        rejected(request(&guest, Method::GET, RULE, "alice"), 401).await;
        rejected(alice.site_request(Method::GET, RULE), 409).await;
        rejected(
            request(&alice, Method::POST, RULE, "bob").json(&enable),
            409,
        )
        .await;
        rejected(change().bearer_auth("not-a-web-session").json(&enable), 403).await;
        rejected(
            request(&alice, Method::POST, RULE, "alice")
                .header(header::ORIGIN, "https://elsewhere.invalid")
                .json(&enable),
            403,
        )
        .await;
        let mut unconfirmed = enable.clone();
        unconfirmed["confirmed"] = json!(false);
        rejected(change().json(&unconfirmed), 400).await;
        let mut unknown = enable.clone();
        unknown["model"] = json!("not-an-allowed-model");
        rejected(change().json(&unknown), 400).await;
        let unchanged = read(status()).await;
        assert_eq!(unchanged["enabled"], false);
        assert_eq!(unchanged["firstRun"], true);
        assert_eq!(unchanged["historyCount"], 3);
        wait_for_work(&db, 0).await;
        assert_calls(&db, 0).await;

        // Even if the source count and connection are unchanged, an
        // outstanding confirmation cannot outlive a change of policy.
        let previous = alice.get("/state").await;
        let policy = alice.post("/experiences/mode",json!({"mode":"private"})).await;
        let mut outdated = enable.clone();
        outdated["experienceRevision"] = previous["experienceRevision"].clone();
        rejected(change().json(&outdated),409).await;
        assert_calls(&db, 0).await;

        let consent = json!({"firstRun":true,"historyCount":3,"ruleRevision":"",
            "experienceRevision":policy["experienceRevision"],
            "enabled":true,"confirmed":true,"connectionId":"demo","model":enable["model"]});
        let mut stale = consent.clone();
        stale["historyCount"]=json!(2);
        rejected(change().json(&stale),409).await;
        assert_eq!(read(status()).await["firstRun"],true);
        wait_for_work(&db, 0).await;
        let enabled = read(change().json(&consent)).await;
        assert_eq!(enabled["enabled"], true);
        assert_eq!(enabled["connectionId"], "demo");
        assert_eq!(enabled["mode"],"demo");
        assert_eq!(enabled["provider"],"demo");
        assert!(enabled["ruleRevision"].is_string());
        assert_eq!(read(change().json(&consent)).await["ruleRevision"],enabled["ruleRevision"]);
        assert_eq!(enabled["model"], enable["model"]);
        assert!(enabled.get("grant").is_none());
        // No visit to /home/insights and no further HTTP call should be
        // needed to process all three kinds of prior source.
        wait_for_work(&db, 3).await;
        assert_calls(&db, 3).await;
        let history = sqlx::query_scalar::<_, Value>(
            "SELECT jsonb_object_agg(kind,target) FROM knowledge_jobs WHERE owner='alice'",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(
            history,
            json!({"bookmark":old_saved["item"]["id"], "experience":old_note["id"],
                "post":old_post["item"]["id"]})
        );
        let active = read(status()).await;
        assert_eq!(active["enabled"], true);
        assert_eq!(active["firstRun"], false);
        assert_eq!(active["historyCount"], 3);
        assert_eq!(active["historySucceeded"], 3);
        assert_eq!(active["historyPending"], 0);
        assert_eq!(active["historyFailed"], 0);
        let bob_status = read(request(&bob, Method::GET, RULE, "bob")).await;
        assert_eq!(bob_status["enabled"], false);
        assert_eq!(bob_status["firstRun"], true);

        let published = alice
            .post("/items", json!({"title":"重复测量","body":own}))
            .await;
        wait_for_work(&db, 4).await;
        alice
            .post(
                "/marks",
                json!({"kind":"bookmark","target":other["item"]["id"],"enabled":true}),
            )
            .await;
        wait_for_work(&db, 5).await;
        let note = alice
            .post(
                "/experiences",
                json!({"space":"personal", "title":"室内噪声",
            "summary":private,"outcome":"success"}),
            )
            .await;
        wait_for_work(&db, 6).await;
        assert_calls(&db, 6).await;

        let library = read(
            request(&alice, Method::GET, INSIGHTS, "alice").header("x-symbia-library", "knowledge"),
        )
        .await;
        let groups = &library["knowledge"]["groups"];
        assert_eq!(library["owner"],"alice");
        assert!(!library.to_string().contains("\"receipt\""));
        let updates=read(status()).await;
        assert_eq!(updates["incrementalSucceeded"],3);
        assert_eq!(updates["incrementalPending"],0);
        assert_eq!(updates["incrementalFailed"],0);
        for (kind, id, quote) in [
            ("item", &old_post["item"]["id"], before),
            ("item", &old_saved["item"]["id"], previous_bookmark),
            ("experience", &old_note["id"], previous_experience),
            ("item", &published["item"]["id"], own),
            ("item", &other["item"]["id"], saved),
            ("experience", &note["id"], private),
        ] {
            assert!(id.is_string());
            assert!(
                groups.as_array().unwrap().iter().any(|group| {
                    group["statement"] == quote && group["mode"]=="demo" && group["model"]==enable["model"]
                        && group["evidence"].as_array().unwrap().iter().any(|e| {
                            e["source"] == kind
                                && &e["id"] == id
                                && e["excerpt"] == quote
                                && e["mode"] == "demo" && e["resultQuote"] == quote
                                && e.get("fingerprint").is_none()
                        })
                }),
                "missing {kind} evidence for {id}: {groups}"
            );
        }
        let theirs = read(
            request(&bob, Method::GET, INSIGHTS, "bob").header("x-symbia-library", "knowledge"),
        )
        .await;
        assert_eq!(theirs["knowledge"]["groups"], json!([]));
        assert!(!theirs.to_string().contains(private));
        assert!(!theirs.to_string().contains(previous_experience));

        let again = read(change().json(&enable)).await;
        assert_eq!(again["enabled"], true);
        assert_eq!(again["firstRun"], false);
        assert_eq!(again["pending"], 0);
        assert_eq!(again["historyCount"], 3);
        assert_eq!(again["historySucceeded"], 3);
        wait_for_work(&db, 6).await;
        assert_calls(&db, 6).await;

        let revoke=json!({"enabled":false,"ruleRevision":enabled["ruleRevision"]});
        let disabled = read(change().json(&revoke)).await;
        assert_eq!(disabled["enabled"], false);
        let paused = read(status()).await;
        assert_eq!(paused["enabled"], false);
        assert_eq!(paused["firstRun"], false);
        let retained=read(request(&alice, Method::GET, INSIGHTS, "alice")
            .header("x-symbia-library","knowledge")).await;
        assert_eq!(retained["knowledge"],library["knowledge"]);
        rejected(change().json(&consent),409).await;
        wait_for_work(&db, 0).await;
        let skipped = "水量减半后加热用时减少了四十秒。";
        alice
            .post(
                "/items",
                json!({"title":"关闭后","body":skipped}),
            )
            .await;
        wait_for_work(&db, 0).await;
        let resumed = read(change().json(&enable)).await;
        rejected(change().json(&revoke),409).await;
        assert_eq!(read(status()).await["ruleRevision"],resumed["ruleRevision"]);
        assert_eq!(resumed["enabled"], true);
        assert_eq!(resumed["firstRun"], false);
        assert_eq!(resumed["historyCount"], 0);
        assert_eq!(resumed["historySucceeded"], 0);
        wait_for_work(&db, 0).await;
        assert_calls(&db, 6).await;

        let after = "再次调节阀门后，水温降低了三度。";
        alice
            .post("/items", json!({"title":"恢复后","body":after}))
            .await;
        wait_for_work(&db, 1).await;
        assert_calls(&db, 7).await;
        let latest = read(
            request(&alice, Method::GET, INSIGHTS, "alice").header("x-symbia-library", "knowledge"),
        )
        .await;
        let groups = &latest["knowledge"]["groups"];
        assert!(groups.as_array().unwrap().iter().any(|g| g["statement"] == after));
        assert!(!groups.to_string().contains(skipped));
        child.kill().await.unwrap();
        db.close().await;
    })
    .await;
}
