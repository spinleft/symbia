//! Start real processes against one disposable database at a time.
use super::support::{self, Api};
use serde_json::json;
use tokio::{net::TcpListener, process::Child};
use url::Url;

async fn reserve() -> TcpListener {
    TcpListener::bind("127.0.0.1:0").await.unwrap()
}

async fn start(db: &Url, socket: TcpListener, demo: bool) -> (Child, Api) {
    let port = socket.local_addr().unwrap().port();
    let mut cmd = if demo {
        support::demo(db, port)
    } else {
        let mut cmd = support::process(port);
        cmd.arg("--loopback")
            .env("SYMBIA_ENV", "production")
            .env("DATABASE_URL", db.as_str())
            .env("SITE_URL", format!("http://127.0.0.1:{port}"))
            .env("PUBLIC_BUDGET_UNIT", "tokens")
            .env("PUBLIC_BUDGET_TOKENS", "0");
        cmd
    };
    drop(socket);
    (support::launch(&mut cmd, port).await, Api::guest(port))
}

async fn empty(api: &Api, demo: bool) -> String {
    let state = api.get("/state").await;
    let id = state["instanceId"].as_str().unwrap();
    assert!(!id.is_empty());
    assert_eq!(state["demo"], demo);
    assert_eq!(state["items"], json!([]));
    assert_eq!(state["tasks"], json!([]));
    assert_eq!(state["agents"].as_array().unwrap().len(), 4);
    let users: Vec<_> = state["users"]
        .as_array()
        .unwrap()
        .iter()
        .map(|u| u["id"].as_str().unwrap())
        .collect();
    if demo {
        assert_eq!(users, ["alice", "bob", "carol", "symbia"]);
    } else {
        assert_eq!(users, ["symbia"]);
    }
    assert_eq!(api.get("/feed").await["items"], json!([]));
    assert_eq!(api.get("/search?q=sample").await["items"], json!([]));
    let graph = api.get("/graph").await;
    for key in ["claims", "concepts", "relations"] {
        assert_eq!(graph[key], json!([]));
    }
    assert_eq!(
        api.get("/changes").await,
        json!({
            "instanceId":id, "changes":[], "cursor":"0", "hasMore":false, "reset":false
        })
    );
    id.to_owned()
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn simultaneous_first_launch_and_empty_restart() {
    support::with_database(|url| async move {
        // Allocate both listeners before either child can bind its address.
        let ports = (reserve().await, reserve().await);
        let ((mut first, a), (mut second, b)) =
            tokio::join!(start(&url, ports.0, false), start(&url, ports.1, false));
        let (id, other) = tokio::join!(empty(&a, false), empty(&b, false));
        assert_eq!(id, other);
        first.kill().await.unwrap();
        second.kill().await.unwrap();
        let (mut restarted, api) = start(&url, reserve().await, false).await;
        assert_eq!(empty(&api, false).await, id);
        restarted.kill().await.unwrap();
    })
    .await
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn first_member_post_survives_restart_without_reseeding() {
    support::with_database(|url| async move {
        // Keep the queue paused so a restart cannot hide duplicate dispatch
        // behind asynchronous extraction. All writes use the public HTTP API.
        let (mut first, guest) = start(&url, reserve().await, true).await;
        let instance = empty(&guest, true).await;
        let member = guest.login("bob").await;
        let post = member
            .post(
                "/items",
                json!({
                    "title":"First measurement", "body":"Two samples used the same interval."
                }),
            )
            .await;
        let id = post["item"]["id"].as_str().unwrap();
        let path = format!("/items/{id}");
        let original = guest.get(&path).await;
        assert_eq!(original["item"]["author"], "bob");
        assert_eq!(original["item"]["version"], 1);
        let changes = guest.get("/changes").await;
        assert!(
            changes["changes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["kind"] == "item" && c["id"] == id)
        );
        first.kill().await.unwrap();

        let (mut restarted, api) = start(&url, reserve().await, true).await;
        let state = api.get("/state").await;
        assert_eq!(state["instanceId"], instance);
        assert_eq!(state["items"], json!([original["item"]]));
        assert_eq!(api.get(&path).await, original);
        assert_eq!(api.get("/changes").await, changes);
        assert_eq!(
            api.get("/search?q=measurement").await["items"],
            state["items"]
        );
        assert_eq!(api.get(&format!("{path}/progress")).await["pending"], true);
        restarted.kill().await.unwrap();
    })
    .await
}
