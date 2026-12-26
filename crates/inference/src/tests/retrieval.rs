//! Contract fixtures with supplied (not LLM-predicted) normalized features.
//! Reproduce with TEST_DATABASE_URL pointing only to a *_test database and
//! cargo test -p symbia-inference --lib offline_ranking -- --ignored --nocapture
use super::*;

// The first eight observations are four bidirectional gold pairs. The rest
// deliberately share names but differ in method, goal or applicability.
const DATA: &[(&str, &str, &str, &str, &str)] = &[
    (
        "Use each optical result to select the next mirror setting.",
        "optical",
        "sequential design",
        "optimize parameters",
        "limited trials",
    ),
    (
        "每完成一轮窑烧再调整下一组釉料配方。",
        "窑烧",
        "sequential design",
        "optimize parameters",
        "limited trials",
    ),
    (
        "Port request queue fills faster than workers can drain it.",
        "Port",
        "adjust service capacity",
        "reduce waiting",
        "burst arrivals",
    ),
    (
        "午餐高峰增开收银台以缩短排队时间。",
        "收银台",
        "adjust service capacity",
        "reduce waiting",
        "burst arrivals",
    ),
    (
        "We smooth air sensor readings with a moving average.",
        "moving average",
        "window smoothing",
        "reduce measurement noise",
        "fixed window",
    ),
    (
        "水位序列使用移动平均 (moving average) 减少波动。",
        "移动平均",
        "window smoothing",
        "reduce measurement noise",
        "fixed window",
    ),
    (
        "CAD here means computer aided design of a pump casing.",
        "CAD",
        "shape modeling",
        "reduce prototype waste",
        "fixed envelope",
    ),
    (
        "新鞋楦的几何先在三维软件里迭代，减少实物样品。",
        "鞋楦",
        "shape modeling",
        "reduce prototype waste",
        "fixed envelope",
    ),
    (
        "Port is the harbor where our boat docks.",
        "Port",
        "harbor navigation",
        "locate vessel",
        "low tide",
    ),
    (
        "CAD is the currency in this finance report.",
        "CAD",
        "currency conversion",
        "estimate revenue",
        "exchange rates",
    ),
    (
        "所有窑烧样品都必须在同一炉一次烧完。",
        "窑烧",
        "batch design",
        "optimize parameters",
        "no sequential measurements",
    ),
    (
        "Air pollution forecasts use an average annual cycle.",
        "average",
        "seasonal prediction",
        "forecast pollution",
        "annual cycle",
    ),
];

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn offline_ranking() {
    support::isolated(|pool| async move {
        symbia_postgres::migrate(&pool).await.unwrap();
        symbia_postgres::seed(&pool, true).await.unwrap();
        evaluate(&pool).await.unwrap();
    })
    .await
}

async fn evaluate(pool: &PgPool) -> Result<()> {
    let mut tx = pool.begin().await?;
    let mut samples = vec![];
    for (n, (text, label, method, goal, constraint)) in DATA.iter().enumerate() {
        let key = format!("case{n:02}");
        run!(
            tx,
            "INSERT INTO practices(id,author,entry,source) VALUES($1,'alice',$2,'manual')",
            &key,
            json!({"title":text})
        );
        let job = one!(
            tx,
            "SELECT j.*,r.kind,r.version,r.source_id,r.body FROM graph_jobs j
            JOIN source_refs r ON j.source_ref=r.id WHERE r.source_id=$1 AND j.stage='extract'",
            &key
        );
        let (input, next) = extract::fragment(&job)?;
        let point = json!({"body":text,"excerpt":text,"concepts":[label],"method":method,
            "goal":goal,"constraint":constraint,"conditions":"","outcome":"","kind":"observation"});
        extract::publish(&mut tx, &job, &input, &json!({"points":[point]}), next).await?;
        let sample = one!(
            tx,
            "SELECT c.id claim,c.excerpt,r.id,r.source_id FROM live_claims c JOIN source_refs r
            ON c.source_ref=r.id WHERE r.source_id=$1",
            &key
        );
        samples.push(sample);
    }
    let mut top1 = 0;
    let mut top3 = 0;
    let mut reciprocal = 0.0;
    for i in 0..8 {
        let query = &samples[i];
        let gold = &samples[i ^ 1];
        let ranked = candidates(&mut tx, s(query, "id"), s(query, "claim"), &[], None).await?;
        let rank = ranked
            .iter()
            .position(|v| v["claim"] == gold["claim"])
            .map(|p| p + 1);
        if rank == Some(1) {
            top1 += 1;
        }
        if rank.is_some_and(|r| r <= 3) {
            top3 += 1;
        }
        if let Some(n) = rank {
            reciprocal += 1.0 / n as f64;
        }
        assert!(ranked.len() <= 10);
    }
    println!(
        "12 fixed-feature documents, 8 directed queries: hits@1={top1}/8 hits@3={top3}/8 MRR@10={:.3}",
        reciprocal / 8.0
    );
    assert_eq!(top3, 8);
    assert!(top1 >= 7);

    // Exercise the actual publication guard, with an intentionally overconfident
    // model response for homonyms. Only the explicit bilingual gloss is merged.
    let budget = Budget::load(true)?;
    for (i, j, expected) in [(2, 8, "related"), (6, 9, "related"), (4, 5, "equivalent")] {
        let sources = vec![samples[i].clone(), samples[j].clone()];
        let debit = budget
            .claim(&mut tx, &id(), "first", "alice")
            .await?
            .unwrap();
        let mut output = relation::demo(&relation::payload(&sources));
        output["kind"] = json!("equivalent");
        output["leftLabel"] = json!(DATA[i].1);
        output["rightLabel"] = json!(DATA[j].1);
        assert_eq!(
            relation::publish(&mut tx, &sources, &output, &id(), &debit).await?,
            expected
        );
    }
    assert_eq!(run!(tx, "SELECT * FROM concept_history"), 1);
    run!(tx, "UPDATE practices SET withdrawn=true WHERE id='case01'");
    let q = &samples[0];
    assert!(
        !candidates(&mut tx, s(q, "id"), s(q, "claim"), &[], None)
            .await?
            .iter()
            .any(|x| x["source_id"] == "case01")
    );
    tx.rollback().await?;
    Ok(())
}
