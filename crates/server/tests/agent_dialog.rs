//! Check the browser contract against an isolated database and the demo model.
#[allow(dead_code)]
mod support;

use reqwest::Method;
use serde_json::{Value, json};

fn check_capture(reply: &Value, status: &str) {
    assert_eq!(reply["experienceCapture"], status);
    assert_eq!(
        reply["experienceSaved"],
        matches!(status, "saved" | "duplicate")
    );
    assert_eq!(reply["experienceSaveFailed"], status == "failed");
    assert!(reply.get("experience").is_none());
    assert!(!reply["answer"].as_str().unwrap().is_empty());
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn follow_ups_recheck_public_evidence_and_only_capture_current_opted_in_observations() {
    support::isolated(|server| async move {
        let alice = server.guest.login("alice").await;
        let bob = server.guest.login("bob").await;
        sqlx::query("INSERT INTO items(id,author,title,body) VALUES ('test-source','bob','Borealis','Public observation')")
            .execute(&server.db).await.unwrap();
        let state = alice.get("/state").await;
        assert_eq!(state["experienceMode"], "manual");
        assert!(state["experienceRevision"].is_string());
        let question = "Note · 实验条件记录 · 温度改变后耗时减少。";
        let first = alice.post("/ask", json!({"message":question})).await;
        check_capture(&first, "disabled");
        assert_eq!(first["historyCount"], 0);
        let mode = alice.post("/experiences/mode",json!({
            "mode":"private","experienceRevision":state["experienceRevision"]
        })).await;
        let revision = &mode["experienceRevision"];
        assert_ne!(revision, &state["experienceRevision"]);

        let topic = alice.post("/ask", json!({"message":"Borealis","experienceRevision":revision})).await;
        assert_eq!(topic["sources"][0]["id"], "test-source");
        check_capture(&topic,"skipped");
        let history = json!([
            {"role":"user","content":"Borealis"},
            {"role":"assistant","content":"Unverified previous reply [4]"}
        ]);
        let mut follow = json!({"message":question,"history":history});
        let legacy = alice.post("/ask", follow.clone()).await;
        check_capture(&legacy,"disabled");
        assert_eq!(legacy["historyCount"], 2);
        follow["experienceRevision"] = revision.clone();
        let reply = alice.submit("/ask", &follow, Some("follow"), 200).await;
        check_capture(&reply, "saved");
        assert_eq!(reply["historyCount"], 2);
        assert_eq!(reply["draft"], "");
        assert_eq!(reply["needsReview"], true);
        assert_eq!(reply["sources"][0]["id"], "test-source");
        assert!(reply["answer"].as_str().unwrap().contains("Borealis"));
        alice.submit("/ask",&follow,Some("follow"),409).await;
        let duplicate = alice.post("/ask",follow.clone()).await;
        check_capture(&duplicate,"duplicate");

        sqlx::query("UPDATE items SET status='withdrawn' WHERE id='test-source'")
            .execute(&server.db).await.unwrap();
        let temporary = alice.post("/ask",json!({
            "message":question,"history":history,"temporary":true,"experienceRevision":revision
        })).await;
        assert_eq!(temporary["sources"], json!([]));
        assert_eq!(temporary["privateCount"],0);
        assert_eq!(temporary["historyCount"],2);
        check_capture(&temporary,"disabled");
        for content in ["https://example.org", "温度改变后耗时减少。"] {
            let mut unsafe_turn = follow.clone();
            unsafe_turn["history"][1]["content"] = json!(content);
            check_capture(&alice.post("/ask",unsafe_turn).await,"skipped");
        }
        let recall = json!({"message":"实验条件记录","useExperiences":true});
        let own = alice.post("/ask", recall.clone()).await;
        assert_eq!(own["privateCount"],1);
        assert!(own["answer"].as_str().unwrap().contains("温度改变后耗时减少。"));
        check_capture(&own,"disabled");
        let other = bob.post("/ask",recall.clone()).await;
        assert_eq!(other["privateCount"],0);
        assert!(!other.to_string().contains("温度改变后耗时减少。"));
        let off = alice.post("/experiences/mode",json!({"mode":"off","experienceRevision":revision})).await;
        alice.submit("/ask",&follow,None,409).await;
        follow["experienceRevision"] = off["experienceRevision"].clone();
        check_capture(&alice.post("/ask",follow).await,"disabled");
        assert_eq!(alice.post("/ask", recall).await["privateCount"],1);
        let notes = alice.post("/experiences/search",json!({})).await;
        assert_eq!(notes["experiences"].as_array().unwrap().len(),1);
        assert!(!notes.to_string().contains("Unverified previous reply"));
        let leaked: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM usage_ledger l WHERE to_jsonb(l)::text LIKE '%Unverified previous reply%')")
            .fetch_one(&server.db).await.unwrap();
        assert!(!leaked);
    }).await;
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn private_follow_ups_only_search_owned_current_notes_by_authorized_user_questions() {
    support::isolated(|server| async move {
        let alice = server.guest.login("alice").await;
        let consent = alice.post("/experiences/mode", json!({"mode":"private"})).await;
        let note = alice.post("/experiences", json!({
            "title":"Borealis","summary":"Only here","outcome":"partial"
        })).await;
        let mut follow = json!({
            "message":"然后呢？","useExperiences":true,
            "history":[{"role":"user","content":"Borealis"},{"role":"assistant","content":"Previous answer"}]
        });
        assert_eq!(alice.post("/ask",follow.clone()).await["privateCount"],0);
        follow["experienceRevision"] = consent["experienceRevision"].clone();
        let answer = alice.post("/ask",follow.clone()).await;
        assert_eq!(answer["privateCount"],1);
        assert!(answer["answer"].as_str().unwrap().contains("Only here"));
        check_capture(&answer,"disabled");

        let mut different = follow.clone();
        different["history"][0]["content"] = json!("Unrelated");
        different["history"][1]["content"] = json!("Borealis");
        assert_eq!(alice.post("/ask",different).await["privateCount"],0);
        let mut plain = follow.clone();
        plain["useExperiences"] = json!(false);
        assert_eq!(alice.post("/ask",plain).await["privateCount"],0);

        let id = note["id"].as_str().unwrap();
        let removed = alice.site_request(Method::DELETE,&format!("/api/v1/experiences/{id}"))
            .header("if-match","\"1\"").send().await.unwrap();
        assert_eq!(removed.status(),200);
        let after = alice.post("/ask",follow).await;
        assert_eq!(after["privateCount"],0);
        assert!(!after.to_string().contains("Only here"));
    }).await;
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn invalid_context_spends_nothing_and_policy_changes_discard_even_a_billed_reply() {
    support::isolated(|server| async move {
        let alice = server.guest.login("alice").await;
        let old = alice.get("/state").await;
        let grant = alice.post("/experiences/mode",json!({"mode":"private"})).await;
        let message = "Note · 测试记录 · 调整温度后耗时减少。";
        let request = json!({"message":message,"experienceRevision":grant["experienceRevision"]});
        let wrong_account = alice.site_request(Method::POST, "/api/v1/ask")
            .header("x-symbia-account","bob").json(&request).send().await.unwrap();
        assert_eq!(wrong_account.status(), 409);
        alice.submit("/ask",&json!({"message":message,"experienceRevision":old["experienceRevision"]}),None,409).await;
        alice.submit("/ask",&json!({"message":message,"temporary":true,"useExperiences":true}),None,400).await;
        alice.submit("/ask",&json!({"message":message,"history":[
            {"role":"assistant","content":"hello"},{"role":"user","content":"hello"}
        ]}),None,400).await;
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM usage_ledger WHERE payer='alice'")
            .fetch_one(&server.db).await.unwrap();
        assert_eq!(count,0);

        // Exercise a real PostgreSQL failure inside the optional capture.
        sqlx::query("ALTER TABLE experiences ADD CHECK (title <> '测试记录')")
            .execute(&server.db).await.unwrap();
        let answer = alice.post("/ask",request.clone()).await;
        check_capture(&answer,"failed");

        // Change consent exactly between dispatch and delivery, without sleeps.
        sqlx::raw_sql("CREATE FUNCTION revoke_on_settle() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
              UPDATE users SET experience_mode='off', model_policy_revision=model_policy_revision+1
                WHERE id=NEW.payer;
              RETURN NEW;
            END $$;
            CREATE TRIGGER revoke_on_settle AFTER UPDATE OF status ON usage_ledger
              FOR EACH ROW WHEN (NEW.status='charged') EXECUTE FUNCTION revoke_on_settle();")
            .execute(&server.db).await.unwrap();
        let error = alice.submit("/ask", &json!({
            "message":"Note · 观察结果 · 温度降低。","experienceRevision":grant["experienceRevision"]
        }),None,409).await;
        assert!(error.get("answer").is_none());
        assert_eq!(alice.get("/state").await["experienceMode"],"off");
        assert_eq!(alice.post("/experiences/search",json!({})).await["experiences"],json!([]));
        let runs: Vec<String> = sqlx::query_scalar(
            "SELECT run_status FROM usage_ledger WHERE payer='alice' ORDER BY run_status")
            .fetch_all(&server.db).await.unwrap();
        assert_eq!(runs,["discarded","succeeded"]);
    }).await;
}
