use super::*;

pub(super) fn payload(sources: &[V]) -> V {
    let sources: Vec<_> = sources
        .iter()
        .enumerate()
        .map(|(i, v)| {
            json!({
                "index":i+1,"excerpt":v["excerpt"],"point":v["point"],"conditions":v["conditions"],
                "authorCorrection":v["correction"],"version":v["version"],
                "proposition":if s(v,"correction").is_empty() { &v["proposition"] } else { &v["point"] },
                "pointKind":v["point_kind"],"status":v["point_status"]
            })
        })
        .collect();
    json!({"sources":sources})
}
pub(super) fn demo(input: &V) -> V {
    let left = s(&input["sources"][0], "excerpt");
    let right = s(&input["sources"][1], "excerpt");
    let chinese = zh(left);
    json!({"left":1,"right":2,"leftQuote":left,"rightQuote":right,"kind":"related",
        "leftLabel":"","rightLabel":"","sameProposition":false,
        "reason":if chinese{"两条记录有共同检索线索，可能值得对照。"}else{"A shared search feature suggests a possible comparison."},
        "conditions":if chinese{"需要对照两组记录的条件。"}else{"Compare the conditions in both sources."},
        "uncertainty":if chinese{"尚无独立验证。"}else{"No independent verification."}})
}

async fn merge(db: &mut Db, left: &str, right: &str, output: &V) -> Result<bool> {
    let a = s(output, "leftLabel");
    let b = s(output, "rightLabel");
    let acronym = |v: &str| {
        v.len() <= 6
            && v.chars()
                .all(|x| x.is_ascii_uppercase() || x.is_ascii_digit())
    };
    if !valid(a, 90)
        || !valid(b, 90)
        || acronym(a)
        || acronym(b)
        || !s(output, "leftQuote").contains(a)
        || !s(output, "rightQuote").contains(b)
    {
        return Ok(false);
    }
    // A homonym alone is not an identity. For labels without an explicit
    // bilingual/synonym gloss require both a method and a goal in common.
    let gloss = a.to_lowercase() != b.to_lowercase()
        && (s(output, "leftQuote")
            .to_lowercase()
            .contains(&b.to_lowercase())
            || s(output, "rightQuote")
                .to_lowercase()
                .contains(&a.to_lowercase()));
    if !gloss
        && run!(
            db,
            "SELECT 1 FROM fragment_features a JOIN fragment_features b
        USING(channel,feature) WHERE a.claim=$1 AND b.claim=$2 AND a.channel IN ('method','goal')
        GROUP BY a.claim HAVING count(DISTINCT a.channel)=2",
            left,
            right
        ) == 0
    {
        return Ok(false);
    }
    let mentions = rows!(
        db,
        "SELECT claim,concept,locked FROM mentions WHERE (claim=$1 AND label=$2)
        OR (claim=$3 AND label=$4) ORDER BY claim,concept FOR UPDATE",
        left,
        a,
        right,
        b
    );
    if mentions.len() != 2 || mentions.iter().any(|m| m["locked"] == true) {
        return Ok(false);
    }
    let keep = s(&mentions[0], "concept");
    let old = s(&mentions[1], "concept");
    if keep == old {
        return Ok(true);
    }
    let target = s(&mentions[1], "claim");
    // Move just this occurrence. Never rewrite an entire concept neighborhood.
    // History retains both endpoints so an author can undo the consolidation.
    let moved = run!(
        db,
        "UPDATE mentions SET concept=$1 WHERE claim=$2 AND concept=$3 AND NOT locked
        AND NOT EXISTS (SELECT 1 FROM mentions WHERE claim=$2 AND concept=$1)",
        keep,
        target,
        old
    );
    if moved > 0 {
        run!(
            db,
            "INSERT INTO concept_history(claim,previous,current_id,actor,reason)
            VALUES($1,$2,$3,'symbia',$4)",
            target,
            old,
            keep,
            s(output, "reason")
        );
    }
    Ok(moved > 0)
}

pub(super) async fn publish(
    db: &mut Db,
    sources: &[V],
    output: &V,
    fingerprint: &str,
    debit: &str,
) -> Result<String> {
    let mut kind = s(output, "kind");
    check(
        int(output, "left") == 1
            && int(output, "right") == 2
            && matches!(
                kind,
                "none" | "supports" | "conflicts" | "transfer" | "related" | "equivalent"
            ),
        502,
        "Invalid relationship",
    )?;
    let left = s(&sources[0], "claim");
    let right = s(&sources[1], "claim");
    if sources
        .iter()
        .any(|x| x["kind"] == "question" || matches!(s(x, "point_kind"), "question" | "plan"))
    {
        // A legacy request must not even produce a related edge or merge.
        kind = "none";
    }
    if kind != "none" {
        let grounded = exact(s(output, "leftQuote"), s(&sources[0], "excerpt"))
            && exact(s(output, "rightQuote"), s(&sources[1], "excerpt"))
            && valid(s(output, "reason"), 800)
            && valid(s(output, "uncertainty"), 500)
            && valid(s(output, "conditions"), 500);
        // Decline unsupported suggestions. Repeatedly asking the same model
        // until it supplies a positive connection biases the reading guide.
        if sources[0]["strategy"] == 2 && !grounded {
            kind = "none";
        } else {
            check(grounded, 502, "Relationship lacks valid evidence")?;
        }
    }
    if kind != "none" {
        if kind == "equivalent" && !merge(db, left, right, output).await? {
            kind = "related";
        }
        let items: Vec<_> = sources.iter().filter_map(|x| x["item"].as_str()).collect();
        // Concept aliases do not imply that two assertions have the same truth conditions.
        let same = kind == "supports"
            && output["sameProposition"] == true
            && sources.iter().all(|v| {
                s(v, "correction").is_empty()
                    && valid(s(v, "proposition"), 240)
                    && matches!(s(v, "point_kind"), "method" | "report" | "observation")
            });
        run!(db,"INSERT INTO relations(left_claim,right_claim,kind,reason,conditions,uncertainty,same_proposition,inference_debit,disputed)
           VALUES($1,$2,$3,$4,$5,$6,$8,$9,$3='conflicts' OR EXISTS(
               SELECT 1 FROM evidence WHERE item=ANY($7::text[]) AND outcome IN ('failure','challenge')
                  AND (claim_id IS NULL OR claim_id IN ($1,$2))) OR EXISTS(
               SELECT 1 FROM practice_links p JOIN practices pr ON pr.id=p.practice
               WHERE p.item=ANY($7::text[]) AND NOT pr.withdrawn AND pr.entry->>'outcome'='failure'
                  AND (p.claim_id IS NULL OR p.claim_id IN ($1,$2))))
           ON CONFLICT DO NOTHING",left,right,kind,s(output,"reason"),s(output,"conditions"),s(output,"uncertainty"),items,same,debit);
    }
    run!(db,"INSERT INTO evaluation_cache(fingerprint,left_claim,right_claim,outcome,expires_at,debit)
        VALUES($1,$2,$3,$4,now()+CASE WHEN $4='none' THEN interval '7 days' ELSE interval '90 days' END,$5)
        ON CONFLICT(fingerprint) DO UPDATE SET outcome=excluded.outcome,expires_at=excluded.expires_at,debit=excluded.debit",
        fingerprint,left,right,kind,debit);
    Ok(kind.to_owned())
}
