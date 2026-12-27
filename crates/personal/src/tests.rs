use super::*;
use sqlx::postgres::PgConnectOptions;
use symbia_identity::User;

type TestResult = std::result::Result<(), Box<dyn std::error::Error>>;

#[tokio::test]
#[ignore = "Requires a dedicated TEST_DATABASE_URL"]
async fn automation_and_private_question() -> TestResult {
    let options: PgConnectOptions = std::env::var("TEST_DATABASE_URL")?.parse()?;
    let admin = PgPool::connect_with(options.clone()).await?;
    let db: String = sqlx::query_scalar("SELECT current_database()")
        .fetch_one(&admin)
        .await?;
    assert!(db.ends_with("_test") || db == "identity");
    let schema = format!("personal_test_{}", uuid::Uuid::new_v4().simple());
    sqlx::query(&format!("CREATE SCHEMA {schema}"))
        .execute(&admin)
        .await?;
    let pool = PgPool::connect_with(options.options([("search_path", schema.as_str())])).await?;
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT current_schema()")
            .fetch_one(&pool)
            .await?,
        schema
    );
    let runtime = tokio::task::LocalSet::new();
    let task = runtime.spawn_local(async move { exercise(pool).await.map_err(|e| e.to_string()) });
    let result = runtime.run_until(task).await;
    sqlx::query(&format!("DROP SCHEMA {schema} CASCADE"))
        .execute(&admin)
        .await?;
    result??;
    Ok(())
}
struct Fixture {
    pool: PgPool,
    auth: Auth,
    member: Identity,
}
impl Fixture {
    async fn call(&self, route: &str, target: &str, input: V) -> Result<V> {
        let d = if input.is_null() {
            input
        } else {
            parse(route, &input)?
        };
        dispatch(
            &self.pool,
            &self.auth,
            &self.member,
            &Action {
                route,
                target,
                data: &d,
                key: (route == "/ask").then_some(if target.is_empty() { "one" } else { target }),
                demo: true,
            },
        )
        .await
    }
    async fn state(&self) -> V {
        self.call("/automations", "", V::Null).await.unwrap()
    }
}

async fn exercise(pool: PgPool) -> TestResult {
    symbia_postgres::migrate(&pool).await?;
    symbia_postgres::seed(&pool, true).await?;
    let auth = Auth::new(pool.clone(), "http://localhost:3000", true)?;
    let member = Identity {
        user: User {
            id: "alice".into(),
            name: "Alice".into(),
            role: "admin".into(),
            avatar: None,
            banned: false,
        },
        scopes: None,
        token_id: None,
        space: "personal".into(),
    };
    let mut fixture = Fixture {
        pool: pool.clone(),
        auth: auth.clone(),
        member,
    };
    let f = &fixture;
    let expires =
        (Utc::now() + chrono::Duration::days(10)).to_rfc3339_opts(SecondsFormat::Millis, true);
    let project = f.call("/projects", "", json!({"name":"Trial"})).await?;
    let p = s(&project, "id");
    let source=f.call("/projects/{id}/sources",p,json!({"kind":"chat","title":"LED","body":"Private marker","expiresAt":expires,"confirmed":true})).await?;
    let mut rule = json!({"action":"post","projectId":p,"model":"openai/gpt-4.1-mini","connectionId":"demo","monthlyLimit":1,"expiresAt":expires,"timeZone":"Asia/Shanghai"});
    let preview = f.call("/rules/preview", "", rule.clone()).await?;
    assert_eq!(preview["sources"][0]["id"], source["id"]);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM usage_ledger WHERE payer='alice'")
            .fetch_one(&pool)
            .await?,
        0
    );
    rule["previewId"] = preview["previewId"].clone();
    rule["confirmed"] = json!(true);
    let mut wrong = rule.clone();
    wrong["monthlyLimit"] = json!(2);
    assert_eq!(
        f.call("/rules", "", wrong.clone())
            .await
            .unwrap_err()
            .status,
        409
    );
    wrong["monthlyLimit"] = json!("unlimited");
    assert_eq!(f.call("/rules", "", wrong).await.unwrap_err().status, 409);
    f.call("/rules", "", rule.clone()).await?;
    f.call("/rules", "", rule.clone()).await?;
    assert_eq!(list(&f.state().await["jobs"]).len(), 1);
    let (a, b) = tokio::join!(step(&pool, &auth, true), step(&pool, &auth, true));
    assert!(a? | b?);
    let state = f.state().await;
    assert_eq!(state["jobs"][0]["status"], "done");
    assert_eq!(state["jobs"][0]["billing"], "charged");
    let draft = &state["drafts"][0];
    assert_eq!(draft["mode"], "demo");
    assert_eq!(draft["provider"], "demo");
    assert_eq!(draft["model"], rule["model"]);
    let id = s(draft, "id");
    assert!(s(draft, "body").contains("Private marker"));
    let review = "/drafts/{id}/review";
    let mut tx = pool.begin().await?;
    let cited = symbia_app::community::create(
        &mut tx,
        "bob",
        &parse(
            "/items",
            &json!({"title":"Reading","body":"Original measurements"}),
        )?,
        None,
    )
    .await?;
    tx.commit().await?;
    let links = json!([{"target":cited["id"],"version":1,"purpose":"reading"}]);
    // Fixture::call enters after the HTTP layer has prepared the WebP.
    let mut edit = json!({"action":"edit","revision":1,"title":"LED test","body":"Public result",
        "images":[{"data":"UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==","caption":"A pixel"}],
        "links":links});
    let mut stale = edit.clone();
    stale["links"][0]["version"] = json!(2);
    assert_eq!(f.call(review, id, stale).await.unwrap_err().status, 409);
    let saved = f.call(review, id, edit.clone()).await?;
    assert_eq!(saved["revision"], 2);
    let snapshot = &f.state().await["drafts"][0];
    assert_eq!(snapshot["images"], saved["images"]);
    assert_eq!(snapshot["links"], links);
    assert!(snapshot["images"][0].get("data").is_none());
    let image = s(&saved["images"][0], "id");
    assert!(
        !symbia_app::pending::image(&pool, "alice", image)
            .await?
            .is_empty()
    );
    assert_eq!(
        symbia_app::pending::image(&pool, "bob", image)
            .await
            .unwrap_err()
            .status,
        404
    );
    edit["revision"] = json!(2);
    edit["images"] = saved["images"].clone();
    edit.as_object_mut().unwrap().remove("links");
    assert_eq!(f.call(review, id, edit).await.unwrap_err().status, 400);
    let mut approve = json!({"action":"approve","revision":2,"confirmed":true});
    assert_eq!(
        f.call(review, id, approve.clone())
            .await
            .unwrap_err()
            .status,
        400
    );
    approve["confirmImages"] = json!(true);
    assert_eq!(
        f.call(review, id, approve.clone())
            .await
            .unwrap_err()
            .status,
        400
    );
    approve["confirmLinks"] = json!(true);
    let (a, b) = tokio::join!(
        f.call(review, id, approve.clone()),
        f.call(review, id, approve)
    );
    let (ok, failed) = if a.is_ok() { (a, b) } else { (b, a) };
    assert_eq!(failed.unwrap_err().status, 409);
    let item = ok?["itemId"].as_str().unwrap().to_owned();
    let public = symbia_postgres::query(&pool, &format!("/items/{item}"), &HashMap::new()).await?;
    assert_eq!(public["item"]["body"], "Public result");
    assert_eq!(public["item"]["status"], "published");
    assert_eq!(public["item"]["questions"], json!([]));
    assert_eq!(public["links"][0]["target"], cited["id"]);
    assert_eq!(public["item"]["images"][0]["caption"], "A pixel");
    assert_ne!(public["item"]["images"][0]["id"], image);
    assert_eq!(
        symbia_app::pending::image(&pool, "alice", image)
            .await
            .unwrap_err()
            .status,
        404
    );
    assert!(!public.to_string().contains("Private marker"));
    assert!(!public.to_string().contains(id));
    sqlx::query("UPDATE users SET experience_mode='private' WHERE id='alice'")
        .execute(&pool)
        .await?;
    let question = json!({"message":"Note · 实验条件记录 · 调整温度后耗时减少。"});
    let reply = f.call("/ask", "", question.clone()).await?;
    assert_eq!(reply["mode"], "demo");
    assert_eq!(reply["provider"], "demo");
    assert!(!s(&reply, "model").is_empty());
    assert_eq!(reply["experienceSaved"], true);
    assert_eq!(
        f.call("/ask", "", question.clone())
            .await
            .unwrap_err()
            .status,
        409
    );
    let note = sqlx::query_scalar::<_, String>(
        "SELECT id FROM experiences WHERE owner='alice' AND title='实验条件记录'",
    )
    .fetch_one(&pool)
    .await?;
    let mut tx = pool.begin().await?;
    owner(&mut tx, "bob").await?;
    symbia_app::personal::save_note(
        &mut tx,
        "bob",
        "",
        &json!({
            "title":"实验条件记录","summary":"Only Bob may see this marker",
            "conditions":"LED","outcome":"partial"
        }),
        "manual",
    )
    .await?;
    tx.commit().await?;
    let private = f
        .call(
            "/ask",
            "recall",
            json!({
                "message":"实验条件记录","useExperiences":true
            }),
        )
        .await?;
    assert!(private["privateCount"].as_u64().unwrap() > 0);
    assert!(s(&private, "answer").contains("我的经验"));
    assert!(!private.to_string().contains("Only Bob"));
    assert_eq!(private["draft"], "");
    assert_eq!(private["experienceSaved"], false);
    let temporary = f
        .call(
            "/ask",
            "temporary",
            json!({
                "message":"实验条件记录","temporary":true
            }),
        )
        .await?;
    assert_eq!(temporary["privateCount"], 0);
    assert_eq!(temporary["experienceSaved"], false);
    exercise_knowledge(f).await?;
    assert_eq!(
        f.call(
            "/ask",
            "conflict",
            json!({
                "message":"实验条件记录","temporary":true,"useExperiences":true
            })
        )
        .await
        .unwrap_err()
        .status,
        400
    );
    f.call(
        "/projects/{id}/sources",
        p,
        json!({"kind":"experience","experienceId":note}),
    )
    .await?;
    assert!(step(&pool, &auth, true).await?);
    let first = f.state().await;
    assert_eq!(list(&first["drafts"]).len(), 2);
    let mut tx = pool.begin().await?;
    owner(&mut tx, "alice").await?;
    symbia_app::personal::save_note(&mut tx,"alice",&note,&json!({"title":"新记录","summary":"实验条件已更新","conditions":"LED","outcome":"partial"}),"manual").await?;
    tx.commit().await?;
    let changed = f.state().await;
    assert_eq!(list(&changed["drafts"]).len(), 1);
    assert_eq!(changed["jobs"][0]["trigger"], "changed");
    worker::exercise_revocation(&pool, &auth, s(&preview, "previewId")).await?;
    rule.as_object_mut().unwrap().remove("previewId");
    rule.as_object_mut().unwrap().remove("confirmed");
    rule["monthlyLimit"] = json!("unlimited");
    let unlimited = f.call("/rules/preview", "", rule.clone()).await?;
    assert_eq!(unlimited["monthlyLimit"], "unlimited");
    rule["previewId"] = unlimited["previewId"].clone();
    rule["confirmed"] = json!(true);
    let active = f.call("/rules", "", rule).await?;
    assert!(step(&pool, &auth, true).await?);
    let state = f.state().await;
    assert_eq!(state["rules"][0]["id"], active["id"]);
    assert_eq!(state["rules"][0]["monthlyLimit"], "unlimited");
    assert_eq!(state["jobs"][0]["ruleId"], active["id"]);
    assert_eq!(state["jobs"][0]["status"], "done");
    assert_eq!(state["jobs"][0]["billing"], "charged");
    fixture.member.scopes = Some(vec!["draft:create".into()]);
    assert_eq!(
        fixture.call("/ask", "", question).await.unwrap_err().status,
        403
    );
    model::exercise_billing(&pool).await?;
    Ok(())
}

async fn exercise_knowledge(f: &Fixture) -> TestResult {
    let sources = [
        json!({"index":1,"fresh":true,"title":"测量","conditions":"室温",
        "text":"室温测量用时减少了两秒。","proposition":"室温测量用时缩短。","id":"private-id"}),
    ];
    let connection = json!({"id":"demo"});
    let model = "openai/gpt-4.1-mini";
    let counts = || {
        sqlx::query_scalar::<_, V>(
            "SELECT jsonb_build_array((SELECT count(*) FROM items),(SELECT count(*) FROM claims),
            (SELECT count(*) FROM experiences),(SELECT count(*) FROM requests),
            (SELECT count(*) FROM automation_drafts))",
        )
        .fetch_one(&f.pool)
    };
    let ledger = || {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM usage_ledger WHERE payer='alice'")
            .fetch_one(&f.pool)
    };
    let charged = ledger().await?;
    for (choice, name, status) in [
        (json!({"id":"not-mine"}), model, 409),
        (json!({"id":"local-interactive"}), model, 403),
        (json!({"id":"demo","interactiveOnly":true}), model, 403),
        (json!({"id":"demo","settingsVersion":"stale"}), model, 409),
        (connection.clone(), "unknown", 400),
    ] {
        let err = authorize_knowledge(&f.pool, &f.auth, &f.member, &choice, name)
            .await
            .unwrap_err();
        assert_eq!(err.status, status);
    }
    let mut scoped = f.member.clone();
    scoped.scopes = Some(vec!["draft:create".into()]);
    let err = authorize_knowledge(&f.pool, &f.auth, &scoped, &connection, model)
        .await
        .unwrap_err();
    assert_eq!(err.status, 403);
    authorize_knowledge(&f.pool, &f.auth, &f.member, &connection, model).await?;
    sqlx::query("INSERT INTO experiences(id,owner,title,summary,conditions,outcome,origin,fingerprint)
        VALUES ('measurement','alice','测量','室温测量用时减少了两秒。','室温','success','manual','knowledge-test')")
        .execute(&f.pool).await?;
    let before = counts().await?;
    let id = sqlx::query_scalar::<_, String>(
        "UPDATE knowledge_jobs SET status='running',lease_until=now()-interval '1 minute'
        WHERE owner='alice' AND target='measurement' RETURNING id",
    )
    .fetch_one(&f.pool)
    .await?;
    let run = || synthesize_knowledge(&f.pool, &f.auth, "alice", &id, &sources);
    assert_eq!(run().await.unwrap_err().status, 409);
    sqlx::query("UPDATE knowledge_jobs SET lease_until=now()+interval '2 minutes' WHERE id=$1")
        .bind(&id)
        .execute(&f.pool)
        .await?;
    sqlx::query("UPDATE agents SET enabled=false WHERE id='personal-alice'")
        .execute(&f.pool)
        .await?;
    assert_eq!(run().await.unwrap_err().status, 403);
    sqlx::query("UPDATE agents SET enabled=true WHERE id='personal-alice'")
        .execute(&f.pool)
        .await?;
    sqlx::query("UPDATE knowledge_rules SET policy_revision=policy_revision+1 WHERE owner='alice'")
        .execute(&f.pool)
        .await?;
    assert_eq!(run().await.unwrap_err().status, 409);
    sqlx::query("UPDATE knowledge_rules SET policy_revision=policy_revision-1 WHERE owner='alice'")
        .execute(&f.pool)
        .await?;
    assert_eq!(
        synthesize_knowledge(&f.pool, &f.auth, "bob", &id, &sources)
            .await
            .unwrap_err()
            .status,
        409
    );
    assert_eq!(
        synthesize_knowledge(
            &f.pool,
            &f.auth,
            "alice",
            &id,
            &[json!({"index":1,"text":"Old"})]
        )
        .await
        .unwrap_err()
        .status,
        400
    );
    assert_eq!(ledger().await?, charged);
    let (a, b) = tokio::join!(run(), run());
    let (ok, rejected) = if a.is_ok() { (a, b) } else { (b, a) };
    assert_eq!(rejected.unwrap_err().status, 409);
    let result = ok?;
    assert_eq!(result["groups"][0]["statement"], sources[0]["text"]);
    assert_eq!(
        result["groups"][0]["evidence"][0]["resultQuote"],
        sources[0]["text"]
    );
    assert!(!result.to_string().contains("private-id"));
    assert_eq!(counts().await?, before);
    assert_eq!(ledger().await?, charged + 1);
    let billed = sqlx::query_scalar::<_, bool>(
        "SELECT l.status='charged' AND l.run_status='succeeded'
        AND l.purpose='automation' AND l.automation_rule=j.rule_revision
        FROM usage_ledger l JOIN knowledge_jobs j ON j.debit=l.id WHERE j.id=$1",
    )
    .bind(&id)
    .fetch_one(&f.pool)
    .await?;
    assert!(billed);
    // Even if a worker mistakenly resets the job, its ledger event is unique.
    sqlx::query("UPDATE knowledge_jobs SET debit=NULL WHERE id=$1")
        .bind(&id)
        .execute(&f.pool)
        .await?;
    assert_eq!(run().await.unwrap_err().status, 409);
    assert_eq!(ledger().await?, charged + 1);
    assert!(
        !sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT FROM usage_ledger u WHERE to_jsonb(u)::text LIKE '%室温测量%')"
        )
        .fetch_one(&f.pool)
        .await?
    );
    knowledge::exercise_revocation(&f.pool, &f.auth, &f.member, &connection, model, &sources)
        .await?;
    Ok(())
}
