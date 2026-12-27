use super::*;
mod discussion_jobs;
mod post_analysis;
mod retrieval;
mod scale;
mod support {
    include!("../../postgres/tests/support/mod.rs");
}

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn selective_extraction_with_noisy_model_output() {
    support::isolated(|pool| async move {
        symbia_postgres::migrate(&pool).await.unwrap();
        symbia_postgres::seed(&pool, true).await.unwrap();
        noisy_output(&pool).await.unwrap();
    })
    .await
}

async fn noisy_output(pool: &PgPool) -> Result<()> {
    let mut db = pool.begin().await?;
    let title = "如何减少漏检？";
    let prompt = "采样间隔会影响检出率吗";
    let finding = "我们最近将采样间隔改成 60 秒，漏掉了两个短峰。";
    run!(
        db,
        "INSERT INTO items(id,author,title,body,conditions)
        VALUES('meter','bob',$1,$2,'低功耗模式')",
        title,
        format!("{prompt}？{finding}")
    );
    run!(
        db,
        "INSERT INTO revisions(item,version,actor,title,body,conditions,status)
        SELECT id,version,author,title,body,conditions,status FROM items"
    );
    run!(db, "UPDATE graph_jobs SET run_at=now()");
    let job = one!(db, include_str!("../sql/claim.sql"), "extract", false);
    let (payload, next) = extract::fragment(&job)?;
    assert_eq!(payload["sourceConditions"], "低功耗模式");
    let description = "本次调整的相邻读数时间差，设为 60 秒。";
    let claim = "低功耗模式下，采样间隔设为 60 秒后漏检了两个短峰。";
    let output = json!({"points":[
        {"kind":"question","excerpt":prompt,"body":prompt,"concepts":["采样间隔"]},
        {"kind":"plan","excerpt":finding,"body":"准备再次测量。","concepts":[]},
        {"kind":"report","excerpt":finding,"body":claim,"conditions":"低功耗模式","concepts":[
            {"label":"采样间隔","description":description},
            {"label":"频谱分析","description":"原文没有这个词。"}
        ]}
    ]});
    extract::publish(&mut db, &job, &payload, &output, next).await?;
    assert_eq!(run!(db, "SELECT * FROM live_claims"), 1);
    assert_eq!(run!(db, "SELECT * FROM concepts"), 1);
    assert_eq!(run!(db, "SELECT * FROM graph_jobs WHERE stage='first'"), 1);
    assert_eq!(
        run!(
            db,
            "SELECT * FROM fragment_features WHERE channel='concept'"
        ),
        1
    );
    let saved = one!(
        db,
        "SELECT c.body,f.position,f.features->'concepts' AS concepts,k.name,k.description
        FROM live_claims c JOIN search_fragments f ON c.id=f.claim
        JOIN mentions m ON c.id=m.claim JOIN concepts k ON k.id=m.concept"
    );
    assert_eq!(
        saved,
        json!({"body":claim,"position":format!("{title}\n{prompt}？").len(),
        "concepts":[{"label":"采样间隔","description":description}],"name":"采样间隔","description":description})
    );
    let progress = one!(db, "SELECT summary,question FROM progress_revisions");
    assert_eq!(progress, json!({"summary":claim,"question":""}));
    db.rollback().await?;
    glossary_without_claims(pool).await?;
    Ok(())
}

async fn glossary_without_claims(pool: &PgPool) -> Result<()> {
    let mut db = pool.begin().await?;
    let text = "我试着用直筒杯观察面团，担心小面团升温更快。";
    run!(
        db,
        "INSERT INTO items(id,author,title,body) VALUES('proof','bob','发酵',$1)",
        text
    );
    run!(
        db,
        "INSERT INTO revisions(item,version,actor,title,body,status)
        SELECT id,version,author,title,body,status FROM items"
    );
    run!(db, "UPDATE graph_jobs SET strategy=2");
    let job = one!(
        db,
        "SELECT j.*,r.kind,r.item,r.version,r.source_id,r.body FROM graph_jobs j
           JOIN source_refs r ON j.source_ref=r.id WHERE r.source_id='proof' AND j.stage='extract'"
    );
    let (payload, next) = extract::fragment(&job)?;
    let output = json!({
        "summary":"用小块面团观察发酵时，升温速度是否相同还有待测量。",
        "terms":[{"label":"直筒杯","description":"上下粗细一致，便于从高度变化估计体积的杯子。"}],
        "points":[{"kind":"method","body":"小面团升温更快。","excerpt":text,
            "verdict":"insufficient","proposition":"小面团升温更快。","resultQuote":"小面团升温更快"}]
    });
    extract::publish(&mut db, &job, &payload, &output, next).await?;
    assert_eq!(run!(db, "SELECT * FROM live_claims"), 0);
    assert_eq!(run!(db, "SELECT * FROM graph_jobs WHERE stage='first'"), 0);
    let row = one!(
        db,
        "SELECT sources->0->'terms'->0 AS term FROM progress_revisions"
    );
    assert_eq!(row["term"]["label"], "直筒杯");
    assert_eq!(row["term"]["excerpt"], text);
    db.rollback().await?;
    Ok(())
}

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn first_round_before_paid_depth() {
    support::isolated(|pool| async move {
        symbia_postgres::migrate(&pool).await.unwrap();
        symbia_postgres::seed(&pool, true).await.unwrap();
        coverage(&pool).await.unwrap();
    })
    .await
}

async fn coverage(pool: &PgPool) -> Result<()> {
    let mut db = pool.acquire().await?;
    let budget = Budget::load(true)?;
    run!(
        db,
        "INSERT INTO practices(id,author,entry,source)
        SELECT x::text,CASE WHEN x%2=0 THEN 'alice' ELSE 'bob' END,
            jsonb_build_object('title','Trial '||x),'manual' FROM generate_series(1,103) x"
    );
    run!(
        db,
        "UPDATE graph_jobs SET status='done' WHERE stage='extract'"
    );
    run!(
        db,
        "INSERT INTO claims(id,source_ref,generation,body,excerpt,kind)
        SELECT source_id,id,generation,body,body,'report' FROM source_refs"
    );
    run!(
        db,
        "INSERT INTO search_fragments SELECT id,source_ref,generation,0,1,'{}'::jsonb FROM claims"
    );
    run!(
        db,
        "INSERT INTO fragment_features(claim,channel,feature)
        SELECT id,'method','trial' FROM claims"
    );
    run!(db,"INSERT INTO graph_jobs(source_ref,generation,stage,claim)
        SELECT source_ref,generation,v.stage,id FROM claims CROSS JOIN (VALUES('first'),('extra')) v(stage)
        WHERE id::int<=100");
    for round in 1..=100 {
        assert!(step(pool, &budget).await?);
        if round == 40 || round == 80 || round == 100 {
            assert_eq!(
                run!(
                    db,
                    "SELECT DISTINCT claim FROM graph_jobs WHERE stage='first' AND status='checked'"
                ),
                round
            );
            assert_eq!(
                run!(db, "SELECT * FROM usage_ledger WHERE workload='extra'"),
                0
            );
        }
    }
    assert!(step(pool, &budget).await?);
    assert_eq!(
        run!(db, "SELECT * FROM usage_ledger WHERE workload='extra'"),
        1
    );
    Ok(())
}

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn reservations_and_late_usage() {
    support::isolated(|pool| async move {
        symbia_postgres::migrate(&pool).await.unwrap();
        meter_test(&pool).await.unwrap();
    })
    .await
}

async fn meter_test(pool: &PgPool) -> Result<()> {
    let configured = |unit: &str| {
        Budget::from_settings(false, |k| {
            match k {
                "PUBLIC_BUDGET_UNIT" => unit,
                "PUBLIC_BUDGET_TOKENS" | "PUBLIC_ANSWER_BUDGET_TOKENS" => "16384",
                "PUBLIC_BUDGET_USD" => "1",
                "PUBLIC_LLM_BASE_URL" => "https://provider.example",
                "PUBLIC_LLM_API_KEY" => "local-meter-test",
                "PUBLIC_LLM_MODEL" => "test-model",
                _ => "",
            }
            .to_owned()
        })
    };
    let budget = configured("tokens")?;
    async fn reserve(pool: &PgPool, budget: &Budget, stage: &str) -> Result<Option<String>> {
        let mut tx = pool.begin().await?;
        let key = budget.claim(&mut tx, &id(), stage, "person").await?;
        tx.commit().await?;
        Ok(key)
    }
    let (a, b) = tokio::join!(
        reserve(pool, &budget, "extract"),
        reserve(pool, &budget, "answer")
    );
    let (a, b) = (a?, b?);
    assert_ne!(a.is_some(), b.is_some());
    let debit = a.or(b).unwrap();
    let mut db = pool.acquire().await?;
    assert_eq!(budget.info(pool).await?["spent"], 16384);
    settle(pool, &debit, &Completion::default()).await?;
    assert!(reserve(pool, &budget, "first").await?.is_none());
    run!(
        db,
        "UPDATE usage_ledger SET run_status='failed',failure_code='interrupted' WHERE id=$1",
        &debit
    );
    settle(
        pool,
        &debit,
        &Completion {
            total: Some(17),
            ..Default::default()
        },
    )
    .await?;
    settle(pool, &debit, &Completion::demo(V::Null)).await?;
    assert_eq!(budget.info(pool).await?["spent"], 17);
    let row = one!(
        db,
        "SELECT status,token_amount,run_status FROM usage_ledger WHERE id=$1",
        &debit
    );
    assert_eq!(
        row,
        json!({"status":"charged","token_amount":17,"run_status":"failed"})
    );
    assert!(finish(&mut db, &debit, "succeeded", None).await.is_err());
    let budget = configured("usd")?;
    assert!(reserve(pool, &budget, "first").await?.is_none());
    Ok(())
}

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn unlimited_still_accounts_for_usage_and_honours_independent_limits() {
    for unit in ["tokens", "usd"] {
        support::isolated(move |pool| async move {
            symbia_postgres::migrate(&pool).await.unwrap();
            unlimited_test(&pool, unit).await.unwrap();
        })
        .await;
    }
}

async fn unlimited_test(pool: &PgPool, unit: &str) -> Result<()> {
    let configured = |unit: &str, limit: &str, amount: &str| {
        let field = format!("PUBLIC_{limit}_{}", unit.to_uppercase());
        Budget::from_settings(false, |k| {
            match k {
                _ if k == field => amount,
                "PUBLIC_BUDGET_UNIT" => unit,
                "PUBLIC_BUDGET_TOKENS"
                | "PUBLIC_ANSWER_BUDGET_TOKENS"
                | "PUBLIC_BUDGET_USD"
                | "PUBLIC_ANSWER_BUDGET_USD" => "unlimited",
                "PUBLIC_LLM_BASE_URL" => "https://provider.example",
                "PUBLIC_LLM_API_KEY" => "local-meter-test",
                "PUBLIC_LLM_MODEL" => "test-model",
                _ => "",
            }
            .to_owned()
        })
    };
    let budget = configured(unit, "", "")?;
    let mut db = pool.begin().await?;
    assert_eq!(budget.answer_status(&mut db, "alice").await?, "ready");
    let debit = budget.claim_answer(&mut db, &id(), "alice").await?;
    db.commit().await?;
    let info = budget.info(pool).await?;
    for key in ["budget", "answerBudget", "dailyBudget", "authorDailyBudget"] {
        assert_eq!(info[key], "unlimited");
    }
    assert_eq!(info["stageBudgets"]["discussion"], "unlimited");
    assert_eq!(info["answerSpent"], info["reservation"]);
    settle(
        pool,
        &debit,
        &Completion {
            total: Some(50_000),
            cost: Some(rust_decimal::Decimal::new(25, 2)),
            ..Default::default()
        },
    )
    .await?;
    let info = budget.info(pool).await?;
    let tokens = unit == "tokens";
    assert_eq!(
        info["spent"],
        if tokens { json!(50_000) } else { json!(0.25) }
    );
    assert_eq!(info["answerSpent"], info["spent"]);
    let mut db = pool.begin().await?;
    finish(&mut db, &debit, "succeeded", None).await?;
    let cap = if tokens { "50000" } else { "0.25" };
    for scope in [
        "BUDGET",
        "DAILY_BUDGET",
        "ANSWER_BUDGET",
        "AUTHOR_DAILY_BUDGET",
    ] {
        let finite = configured(unit, scope, cap)?;
        assert_eq!(finite.answer_status(&mut db, "alice").await?, "budget");
        let error = finite
            .claim_answer(&mut db, &id(), "alice")
            .await
            .unwrap_err();
        assert_eq!(error.status, 429);
        assert_eq!(error.message, ANSWERS_EXHAUSTED);
        if scope == "AUTHOR_DAILY_BUDGET" {
            assert_eq!(finite.answer_status(&mut db, "bob").await?, "ready");
        }
    }
    let off = configured(unit, "ANSWER_BUDGET", "0")?;
    assert_eq!(off.answer_status(&mut db, "alice").await?, "disabled");
    assert_eq!(
        off.claim_answer(&mut db, &id(), "alice")
            .await
            .unwrap_err()
            .status,
        503
    );
    let other = configured(if tokens { "usd" } else { "tokens" }, "", "")?;
    assert_eq!(other.answer_status(&mut db, "bob").await?, "budget");
    let limited = configured(
        unit,
        "EXTRACT_BUDGET",
        if tokens { "16384" } else { "0.01" },
    )?;
    assert!(
        limited
            .claim(&mut db, &id(), "extract", "alice")
            .await?
            .is_some()
    );
    assert!(
        limited
            .claim(&mut db, &id(), "extract", "bob")
            .await?
            .is_none()
    );
    for stage in ["first", "backfill", "discussion"] {
        assert!(
            limited
                .claim(&mut db, &id(), stage, "alice")
                .await?
                .is_some()
        );
    }
    assert_eq!(budget.answer_status(&mut db, "alice").await?, "rate");
    let error = budget
        .claim_answer(&mut db, &id(), "alice")
        .await
        .unwrap_err();
    assert_eq!(error.status, 429);
    assert_eq!(error.message, ANSWERS_LIMITED);
    db.rollback().await?;
    let mut db = pool.begin().await?;
    run!(db, "INSERT INTO users(id,name) VALUES('asker','Asker')");
    run!(
        db,
        "INSERT INTO items(id,author,title,body) VALUES('q','asker','提问','问题背景')"
    );
    run!(
        db,
        "INSERT INTO questions(id,item,author,body,status,revision)
        VALUES('question','q','asker','如何核对来源？','open',1)"
    );
    run!(
        db,
        "INSERT INTO public_answers(id,question,version,requester,fingerprint,sources,status)
        SELECT n::text,'question',1,'asker',n::text,'[]','running' FROM generate_series(1,10) n"
    );
    assert!(
        official::answer_window(&mut db, "asker", Some("10"))
            .await?
            .1
    );
    assert_eq!(budget.answer_status(&mut db, "asker").await?, "rate");
    assert_eq!(budget.answer_status(&mut db, "bob").await?, "ready");
    Ok(())
}

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn public_graph_and_answers() {
    support::isolated(|pool| async move {
        symbia_postgres::migrate(&pool).await.unwrap();
        symbia_postgres::seed(&pool, true).await.unwrap();
        graph_test(&pool).await.unwrap();
    })
    .await
}

async fn graph_test(pool: &PgPool) -> Result<()> {
    let budget = Budget::load(true)?;
    let mut db = pool.acquire().await?;
    assert!(next_pending_seconds(pool).await?.is_none());
    run!(db,"INSERT INTO items(id,title,body,author,status) VALUES
        ('q','烧制记录','只能试验十二次。','alice','published'),
        ('m','adaptive sequential design',E'Use the last optical measurement for the next run.\nChange the mirror angle between trials.','bob','published'),
        ('gone','Withdrawn record','Do not learn this','bob','withdrawn')");
    run!(
        db,
        "INSERT INTO revisions(item,version,title,body,status,actor)
        SELECT id,version,title,body,status,author FROM items"
    );
    run!(
        db,
        "INSERT INTO questions(id,item,author,body,status,revision) VALUES
          ('one','q','alice','有限预算如何逐次安排烧制？','open',1),
          ('two','q','bob','怎样记录失败条件？','open',1)"
    );
    run!(
        db,
        "INSERT INTO comments(id,item,author,body,question_id) VALUES
          ('note','q','bob','The result was measured after each trial.',NULL),
          ('reply','q','alice','烧制时逐次记录失败条件。','two')"
    );
    run!(
        db,
        "INSERT INTO practices(id,author,entry,source)
        VALUES('standalone','bob','{\"title\":\"independent practice\"}','manual')"
    );
    run!(
        db,
        "INSERT INTO evidence(id,item,author,source,outcome,body)
        VALUES('failure','q','bob','manual','failure','The whole batch was fired at once.')"
    );
    let question = json!({"questionId":"one","version":1,"supplementId":"note","confirmed":true});
    let mut tx = pool.begin().await?;
    // The thread rule also applies before any claims have been extracted.
    run!(
        tx,
        "INSERT INTO comments(id,item,author,body) VALUES('followup','q','alice','该如何复现？')"
    );
    let raw = context(&mut tx, &question).await?;
    assert!(
        !raw.iter()
            .any(|r| matches!(s(r, "source_id"), "reply" | "followup"))
    );
    let raw = context(&mut tx, &json!({"questionId":"two","version":1})).await?;
    assert!(raw.iter().any(|r| r["source_id"] == "reply"));
    run!(
        tx,
        "INSERT INTO comments(id,item,author,body) VALUES('foreign','m','bob','Another item')"
    );
    assert!(
        context(
            &mut tx,
            &json!({"questionId":"one","version":1,"supplementId":"foreign"})
        )
        .await
        .is_err()
    );
    tx.rollback().await?;
    assert_eq!(run!(db, "SELECT * FROM graph_jobs"), 8);
    for _ in 0..64 {
        if !step(pool, &budget).await? {
            break;
        }
    }
    let stats = rows!(db, "SELECT stage,status,result,attempts FROM graph_jobs");
    assert!(
        stats.iter().all(|j| matches!(
            s(j, "status"),
            "checked" | "done" | "no_candidate" | "obsolete"
        )),
        "{stats:?}"
    );
    assert!(run!(db, "SELECT * FROM live_claims") >= 5);
    assert!(run!(db, "SELECT * FROM live_relations") >= 1);
    assert_eq!(run!(db, "SELECT * FROM graph_jobs WHERE stage='extra'"), 0);
    assert_eq!(
        run!(
            db,
            "SELECT c.* FROM live_claims c JOIN source_refs s ON s.id=c.source_ref
        WHERE s.kind='question' OR c.kind='question'"
        ),
        0
    );
    assert_eq!(
        run!(
            db,
            "SELECT j.id FROM graph_jobs j JOIN source_refs s ON s.id=j.source_ref
            WHERE s.kind='question' AND s.active AND j.status='obsolete'
            AND j.attempts=0 AND j.debit IS NULL"
        ),
        2
    );
    run!(
        db,
        "INSERT INTO item_links(item,version,target,target_version,purpose)
        VALUES('q',1,'m',1,'evidence')"
    );
    for invalid in [
        json!({"questionId":"one","version":1}),
        json!({"questionId":"one","version":2,"confirmed":true}),
        json!({"questionId":"q","version":1,"confirmed":true}),
        json!({"questionId":"one","version":1,"confirmed":true,"supplementId":"unknown"}),
        json!({"questionId":"one","version":1,"confirmed":true,"supplementId":"reply"}),
        json!({"questionId":"one","version":1,"confirmed":true,"draft":"must never be sent"}),
    ] {
        assert!(
            answer(pool, &budget, "alice", &invalid, None)
                .await
                .is_err()
        );
    }
    run!(db, "UPDATE agents SET enabled=false WHERE id='reviewer'");
    assert!(
        answer(pool, &budget, "alice", &question, None)
            .await
            .is_err()
    );
    run!(db, "UPDATE agents SET enabled=true WHERE id='reviewer'");
    assert_eq!(
        run!(db, "SELECT * FROM usage_ledger WHERE purpose='answer'"),
        0
    );
    assert_eq!(run!(db, "SELECT * FROM graph_jobs WHERE stage='extra'"), 0);
    let target = one!(
        db,
        "SELECT c.id FROM live_claims c JOIN source_refs r ON r.id=c.source_ref
        WHERE r.source_id='m' ORDER BY c.id LIMIT 1"
    );
    run!(db,"INSERT INTO evidence(id,item,author,source,outcome,body,claim_id)
        VALUES('specific','m','bob','manual','failure','The second measurement was unavailable.',$1)",s(&target,"id"));
    run!(
        db,
        "UPDATE claims SET status='disputed' WHERE id=$1",
        s(&target, "id")
    );
    let mut tx = pool.begin().await?;
    let selected = context(&mut tx, &question).await?;
    assert!(!selected.iter().any(|x| x["source_id"] == "reply"));
    let same_thread = context(
        &mut tx,
        &json!({"questionId":"two","version":1,"supplementId":"reply"}),
    )
    .await?;
    assert_eq!(same_thread[1]["source_id"], "reply");
    let ranked = context(&mut tx, &json!({"questionId":"two","version":1})).await?;
    assert!(
        ranked
            .iter()
            .any(|x| x["source_id"] == "reply" && x["claim"].is_string())
    );
    let payload = answer_input(&selected);
    assert_eq!(payload["question"], "有限预算如何逐次安排烧制？");
    assert!(s(&payload["sources"][0], "text").contains("烧制记录"));
    assert!(
        selected
            .iter()
            .all(|x| x["kind"] != "question" && x["point_kind"] != "question")
    );
    let counter = selected
        .iter()
        .find(|x| x["source_id"] == "specific")
        .unwrap();
    assert_eq!(counter["targets"], json!([target["id"]]));
    // A cross-thread conflict cannot be silently stripped from the evidence.
    assert_eq!(
        run!(
            tx,
            "INSERT INTO relations(left_claim,right_claim,kind,reason)
         SELECT $1,c.id,'conflicts','contradictory conditions'
         FROM live_claims c JOIN source_refs r ON r.id=c.source_ref
         WHERE r.kind='comment' AND r.source_id='reply'",
            s(&target, "id")
        ),
        1
    );
    let filtered = context(&mut tx, &question).await?;
    assert!(
        filtered
            .iter()
            .all(|x| x["source_id"] != "reply" && x["claim"] != target["id"])
    );
    tx.rollback().await?;
    let first = answer(pool, &budget, "alice", &question, Some("nonce")).await?;
    let again = answer(pool, &budget, "alice", &question, Some("nonce")).await?;
    assert_eq!(first["reused"], false);
    assert_eq!(again["reused"], true);
    assert_eq!(first["answer"]["itemId"], "q");
    assert_eq!(first["answer"]["questionId"], "one");
    assert_eq!(first["answer"]["question"], "有限预算如何逐次安排烧制？");
    assert_eq!(
        run!(
            db,
            "SELECT * FROM graph_jobs j JOIN source_refs r ON r.id=j.source_ref
        WHERE j.stage='extra' AND r.kind='question'"
        ),
        0
    );
    assert_eq!(
        run!(
            db,
            "SELECT DISTINCT d.claim FROM block_inputs d JOIN source_refs r ON d.source_ref=r.id
        WHERE r.source_id='m' AND d.claim IS NOT NULL"
        ),
        2
    );
    assert!(
        first["answer"]["blocks"][0]["sources"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["id"] == "failure")
    );
    assert_eq!(
        run!(db, "SELECT * FROM usage_ledger WHERE purpose='answer'"),
        1
    );
    let mut other = question.clone();
    other["questionId"] = json!("two");
    assert!(
        answer(pool, &budget, "alice", &other, Some("nonce"))
            .await
            .is_err()
    );
    let second = answer(pool, &budget, "alice", &other, Some("other")).await?;
    assert_eq!(second["reused"], false);
    assert_ne!(first["answer"]["id"], second["answer"]["id"]);
    assert_eq!(second["answer"]["question"], "怎样记录失败条件？");
    assert_eq!(second["answer"]["itemId"], "q");
    assert_eq!(
        run!(db, "SELECT * FROM usage_ledger WHERE purpose='answer'"),
        2
    );
    run!(
        db,
        "INSERT INTO corrections(claim,version,author,body)
        SELECT c.id,c.version,r.author,'The batches were simultaneous.' FROM live_claims c
        JOIN source_refs r ON r.id=c.source_ref WHERE r.source_id='note'"
    );
    run!(
        db,
        "UPDATE claims SET active=false WHERE id IN (SELECT claim FROM corrections)"
    );
    run!(
        db,
        "UPDATE source_refs SET generation=generation+1,correction='The batches were simultaneous.' WHERE source_id='note'"
    );
    assert_eq!(run!(db, "SELECT * FROM visible_answers"), 0);
    assert_eq!(
        run!(
            db,
            "SELECT * FROM graph_jobs WHERE stage='reassess' AND status='pending'"
        ),
        1
    );
    assert!(step(pool, &budget).await?);
    assert_eq!(
        run!(
            db,
            "SELECT * FROM live_claims WHERE body='The batches were simultaneous.'"
        ),
        1
    );
    // Separate corrections to two points may arrive before the first review
    // starts. Only their own spans are replaced, once each.
    for (n, note) in ["First amendment", "Second amendment"].iter().enumerate() {
        let target = one!(
            db,
            "SELECT c.id,c.source_ref FROM live_claims c JOIN source_refs r ON r.id=c.source_ref
            WHERE r.source_id='m' ORDER BY c.id LIMIT 1"
        );
        let source = s(&target, "source_ref");
        run!(
            db,
            "INSERT INTO corrections(claim,version,author,body) SELECT id,version,'bob',$2 FROM claims WHERE id=$1",
            s(&target, "id"),
            note
        );
        run!(
            db,
            "UPDATE claims SET active=false WHERE id=$1",
            s(&target, "id")
        );
        run!(
            db,
            "UPDATE claims SET generation=generation+1 WHERE source_ref=$1 AND active",
            source
        );
        run!(
            db,
            "UPDATE search_fragments f SET generation=f.generation+1 FROM claims c
            WHERE f.claim=c.id AND c.active AND f.source_ref=$1",
            source
        );
        run!(
            db,
            "UPDATE source_refs SET generation=generation+1,correction=$2 WHERE id=$1",
            source,
            note
        );
        assert_eq!(
            run!(db, "SELECT * FROM live_claims WHERE source_ref=$1", source),
            1 - n as u64
        );
    }
    assert!(step(pool, &budget).await?);
    assert!(step(pool, &budget).await?);
    assert_eq!(
        run!(
            db,
            "SELECT * FROM live_claims WHERE body IN ('First amendment','Second amendment')"
        ),
        2
    );
    run!(
        db,
        "UPDATE items SET status='withdrawn',version=2 WHERE id='q'"
    );
    run!(
        db,
        "INSERT INTO revisions(item,version,title,body,status,actor)
        SELECT id,version,title,body,status,author FROM items WHERE id='q'"
    );
    assert!(
        answer(pool, &budget, "alice", &question, None)
            .await
            .is_err()
    );
    assert_eq!(
        run!(db, "SELECT * FROM usage_ledger WHERE purpose='answer'"),
        2
    );
    cleanup(pool).await?;
    Ok(())
}
