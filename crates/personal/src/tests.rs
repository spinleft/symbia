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
    let id = s(draft, "id");
    assert!(s(draft, "body").contains("Private marker"));
    let review = "/drafts/{id}/review";
    f.call(
        review,
        id,
        json!({"action":"edit","revision":1,"title":"LED test","body":"Public result"}),
    )
    .await?;
    let approve = json!({"action":"approve","revision":2,"confirmed":true});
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
    assert!(!public.to_string().contains("Private marker"));
    assert!(!public.to_string().contains(id));
    sqlx::query("UPDATE users SET experience_mode='private' WHERE id='alice'")
        .execute(&pool)
        .await?;
    let question = json!({"message":"Note · 实验条件记录 · 调整温度后耗时减少。"});
    let reply = f.call("/ask", "", question.clone()).await?;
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
    fixture.member.scopes = Some(vec!["draft:create".into()]);
    assert_eq!(
        fixture.call("/ask", "", question).await.unwrap_err().status,
        403
    );
    model::exercise_billing(&pool).await?;
    Ok(())
}
