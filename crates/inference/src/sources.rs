use super::*;
use std::collections::BTreeSet;

pub(super) fn valid(text: &str, limit: usize) -> bool {
    !text.trim().is_empty() && text.chars().count() <= limit && !text.contains('\0')
}
pub(super) fn exact(quote: &str, source: &str) -> bool {
    valid(quote, 240) && source.contains(quote)
}
pub(super) async fn candidates(
    db: &mut Db,
    source: &str,
    claim: &str,
    terms: &[String],
    question: Option<&str>,
) -> Result<Vec<V>> {
    run!(db, "SET LOCAL statement_timeout='2500ms'");
    let rows = rows!(
        db,
        include_str!("../sql/candidates.sql"),
        source,
        claim,
        terms,
        question
    );
    run!(db, "SET LOCAL statement_timeout=DEFAULT");
    Ok(rows)
}

// Do not trust the state captured before dispatch. Lock in the same order for
// every model task, including the material used only for context.
pub(super) async fn verify(
    db: &mut Db,
    role: &str,
    owner: Option<&str>,
    inputs: &[V],
) -> Result<()> {
    if let Some(u) = owner {
        check(
            run!(
                db,
                "SELECT id FROM users WHERE id=$1 AND NOT banned FOR SHARE",
                u
            ) == 1,
            403,
            "Suspended",
        )?;
    }
    check(
        run!(
            db,
            "SELECT id FROM agents WHERE id=$1 AND enabled AND owner IS NULL FOR SHARE",
            role
        ) == 1,
        403,
        "Public AI disabled",
    )?;
    if let Some(parent) = inputs.first().filter(|x| x["question_id"].is_string()) {
        // The question is immutable. Its workflow status can change without
        // changing either the question text or the revision being answered.
        check(
            run!(
                db,
                "SELECT q.id FROM questions q JOIN items i ON i.id=q.item
            WHERE q.id=$1 AND q.item=$2 AND q.body=$3 AND i.version=$4
              AND i.status='published' FOR SHARE OF q,i",
                s(parent, "question_id"),
                s(parent, "item"),
                s(parent, "question"),
                int(parent, "version")
            ) == 1,
            409,
            "Public question or parent revision changed",
        )?;
    }
    let mut refs = inputs.iter().collect::<Vec<_>>();
    refs.sort_by_key(|src| s(src, "id"));
    for src in &refs {
        check(
            run!(
                db,
                "SELECT id FROM source_refs r WHERE id=$1 AND source_visible(r) AND generation=$2 AND version=$3 FOR SHARE",
                s(src, "id"),
                int(src, "generation"),
                int(src, "version")
            ) == 1,
            409,
            "Source changed",
        )?;
    }
    refs.sort_by_key(|src| s(src, "claim"));
    for src in refs {
        if let Some(claim) = src["claim"].as_str() {
            check(
                run!(
                    db,
                    "SELECT id FROM claims WHERE id=$1 AND source_ref=$2 AND generation=$3 AND version=$4 AND active
                     AND status=$5 AND status<>'superseded'
                     AND EXISTS(SELECT FROM live_claims WHERE id=$1) FOR SHARE",
                    claim,
                    s(src, "id"),
                    int(src, "generation"),
                    int(src, "claim_version"),
                    s(src,"point_status")
                ) == 1,
                409,
                "Claim changed",
            )?;
        }
    }
    Ok(())
}

pub(super) fn dependency(src: &V) -> &V {
    if src["claim"].is_string() {
        &src["claim"]
    } else {
        &src["id"]
    }
}
pub(super) fn answer_input(inputs: &[V]) -> V {
    let sources: Vec<_> = inputs
        .iter()
        .enumerate()
        .map(|(i, v)| {
            json!({
                "index":i+1,"kind":v["kind"],"version":v["version"],"text":v["excerpt"],
                "pointKind":v["point_kind"],"status":v["point_status"],
                "authorCorrection":v["correction"],"counterexample":v["counterexample"]==true,
                "testedVersion":v["tested_version"],
                "counterTo": inputs.iter().enumerate().filter_map(|(i,x)|
                  array(&v["targets"]).contains(dependency(x)).then_some(i+1)).collect::<Vec<_>>()
            })
        })
        .collect();
    json!({"question":inputs[0]["question"],"sources":sources})
}

async fn failures(db: &mut Db, inputs: &[V]) -> Result<Vec<V>> {
    let counter = rows!(db, include_str!("../sql/failures.sql"), json!(inputs));
    // There must be room for *all* directly conflicting evidence. Never
    // quietly present an over-full disagreement as a one-sided finding.
    check(
        counter.len() <= 6,
        409,
        "Too many disputed sources for a reliable answer",
    )?;
    Ok(counter)
}

pub(super) async fn review_failures(db: &mut Db, inputs: &[V]) -> Result<()> {
    let seen: BTreeSet<_> = inputs
        .iter()
        .filter(|x| x["counterexample"] == true)
        .map(|x| (s(x, "id"), x["targets"].to_string()))
        .collect();
    let originals: Vec<_> = inputs
        .iter()
        .filter(|x| x["appended"] != true)
        .cloned()
        .collect();
    let current = failures(db, &originals).await?;
    check(
        seen == current
            .iter()
            .map(|x| (s(x, "id"), x["targets"].to_string()))
            .collect(),
        409,
        "Counterexamples changed",
    )
}

pub(super) async fn context(db: &mut Db, d: &V) -> Result<Vec<V>> {
    let q = s(d, "questionId");
    let parent = one!(
        db,
        "SELECT r.id,r.kind,r.source_id,r.item,r.version,r.generation,
            q.id question_id,q.body question,r.correction,left(r.body,1000) excerpt
        FROM questions q JOIN items i ON i.id=q.item JOIN source_refs r
          ON r.kind='item' AND r.source_id=i.id AND r.version=i.version AND r.active
        WHERE q.id=$1 AND i.status='published'",
        q
    );
    check(!parent.is_null(), 400, "Expected a public question")?;
    check(
        parent["version"] == d["version"],
        409,
        "Parent revision changed",
    )?;
    let item = s(&parent, "item");
    let mut inputs = vec![parent.clone()];
    if let Some(note) = d["supplementId"].as_str() {
        let extra = one!(
            db,
            "SELECT r.id,r.kind,r.source_id,r.item,r.version,r.generation,r.correction,left(r.body,420) excerpt
            FROM source_refs r JOIN comments c ON c.id=r.source_id AND c.item=r.item
            WHERE r.kind='comment' AND r.item=$1 AND r.source_id=$2 AND r.active
              AND (c.question_id IS NULL OR c.question_id=$3)",
            item,
            note,
            q
        );
        check(!extra.is_null(), 409, "Supplement unavailable")?;
        inputs.push(extra);
    }
    let mut related = rows!(
        db,
        "SELECT id,kind,source_id,item,version,generation,correction,left(body,350) excerpt
        FROM (
          SELECT r.* FROM link_status l JOIN source_refs r
            ON r.kind='item' AND r.source_id=l.target AND r.version=l.target_version AND r.active
          WHERE l.item=$1 AND l.version=$2 AND l.purpose='evidence' AND l.state='current'
          UNION ALL
          SELECT r.* FROM source_refs r JOIN comments c ON c.id=r.source_id AND c.item=r.item
          WHERE r.active AND r.item=$1 AND r.kind='comment' AND c.question_id=$3
        ) inputs WHERE NOT EXISTS(SELECT 1 FROM claims c WHERE c.source_ref=inputs.id)
        ORDER BY (kind='item') DESC,created_at DESC,id LIMIT 3",
        item,
        int(&parent, "version"),
        q
    );
    let terms = symbia_postgres::terms(&format!(
        "{} {}",
        s(&parent, "question"),
        s(&parent, "excerpt")
    ));
    let ranked = candidates(db, s(&parent, "id"), "", &terms, Some(q)).await?;
    // Prefer precise point dependencies over a whole-document fallback.
    // Unreviewed comments require an explicit link to this question or a
    // selected supplement. General comments can still contribute ranked facts.
    related.retain(|v| !ranked.iter().any(|x| x["id"] == v["id"]));
    related.extend(ranked);
    for r in related {
        if inputs.len() >= 7 {
            break;
        }
        if inputs.iter().any(|x| {
            x["id"] == r["id"]
                && x["question_id"].is_null()
                && (x["claim"].is_null() || r["claim"].is_null() || x["claim"] == r["claim"])
        }) {
            continue;
        }
        inputs.push(r);
        if !fits("answer", &answer_input(&inputs)) {
            inputs.pop();
        }
    }
    // Prefer dropping optional positive examples to omitting negative evidence.
    let required = 1 + usize::from(d["supplementId"].is_string());
    loop {
        let negative = failures(db, &inputs).await?;
        // Never omit a directly conflicting reply while keeping the claim
        // it challenges. Leave that claim out of this question's context.
        if let Some(conflict) = negative.iter().find(|n| n["other_thread"] == true) {
            let targets = array(&conflict["targets"]);
            let index = inputs
                .iter()
                .enumerate()
                .skip(required)
                .find(|(_, r)| targets.contains(dependency(r)))
                .map(|(i, _)| i)
                .ok_or_else(|| Problem::new(409, "Counterexample belongs to another question"))?;
            inputs.remove(index);
            continue;
        }
        if let Some(i) = inputs.iter().enumerate().skip(required).find_map(|(i, r)| {
            (r["kind"] == "practice"
                && negative.iter().any(|n| {
                    n["linked_trial"] == r["source_id"]
                        && array(&n["targets"]).iter().any(|id| id != dependency(r))
                }))
            .then_some(i)
        }) {
            inputs.remove(i);
            continue;
        }
        let mut supplied = inputs.clone();
        for mut n in negative {
            if let Some(src) = supplied.iter_mut().find(|x| x["id"] == n["id"]) {
                src["counterexample"] = json!(true);
                src["targets"] = n["targets"].clone();
                src["tested_version"] = n["tested_version"].clone();
            } else {
                n["appended"] = json!(true);
                supplied.push(n);
            }
        }
        if fits("answer", &answer_input(&supplied)) {
            return Ok(supplied);
        }
        check(
            inputs.len() > required,
            409,
            "Disputed evidence exceeds answer context",
        )?;
        inputs.pop();
    }
}
