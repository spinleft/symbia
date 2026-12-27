use super::*;
use std::collections::BTreeSet;

async fn reuse(db: &mut Db, t: &str) -> Result<V> {
    let answer = one!(db, "SELECT * FROM visible_answers WHERE id=$1", t);
    check(!answer.is_null(), 409, "Answer in progress or unavailable")?;
    Ok(json!({"answer":answer,"reused":true}))
}

// Use the same sliding window for the UI and the locked dispatch check.
// A new request has already inserted its own row by dispatch time.
pub(super) async fn answer_window(
    db: &mut Db,
    actor: &str,
    claim: Option<&str>,
) -> Result<(chrono::DateTime<chrono::Utc>, bool)> {
    Ok(sqlx::query_as(
        "SELECT clock_timestamp(), count(*) < 10 FROM public_answers
         WHERE requester=$1 AND id IS DISTINCT FROM $2::text
           AND created_at>=now()-interval '1 minute'",
    )
    .bind(actor)
    .bind(claim)
    .fetch_one(&mut *db)
    .await?)
}

/// Serialize the retry key and the claim, but never hold a connection for an
/// external request. Only the transaction that inserted the claim can dispatch.
pub async fn answer(
    pool: &PgPool,
    budget: &Budget,
    u: &str,
    d: &V,
    key: Option<&str>,
) -> Result<V> {
    check(
        d["confirmed"] == true
            && valid(s(d, "questionId"), 100)
            && int(d, "version") > 0
            && d.get("supplementId")
                .is_none_or(|_| valid(s(d, "supplementId"), 100))
            && d.as_object().is_some_and(|fields| {
                fields.keys().all(|k| {
                    matches!(
                        k.as_str(),
                        "questionId" | "version" | "supplementId" | "confirmed"
                    )
                })
            }),
        400,
        "Expected a confirmed public question",
    )?;
    let mut db = pool.begin().await?;
    check(
        run!(db, "SELECT id FROM users WHERE id=$1 AND NOT banned", u) == 1,
        403,
        "Suspended",
    )?;
    let key = key.filter(|k| !k.is_empty());
    if let Some(k) = key {
        check(k.encode_utf16().count() <= 180, 400, "Invalid request")?;
        let signature = digest(&json!(["public", d]));
        run!(
            db,
            "INSERT INTO requests(owner,key,signature) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
            u,
            k,
            &signature
        );
        let prev = one!(
            db,
            "SELECT signature,response FROM requests WHERE owner=$1 AND key=$2 FOR UPDATE",
            u,
            k
        );
        check(
            prev["signature"] == signature,
            409,
            "Idempotency key reused",
        )?;
        if let Some(raw) = prev["response"].as_str() {
            let cached: V = serde_json::from_str(raw).map_err(|_| Problem::unavailable())?;
            return reuse(&mut db, s(&cached, "id")).await;
        }
    }
    let inputs = context(&mut db, d).await?;
    let q = s(d, "questionId");
    let refs = V::Array(
        inputs
            .iter()
            .map(|x| {
                json!({"sourceRef":x["id"],"id":x["source_id"],
        "type":x["kind"],"generation":x["generation"],"version":x["version"],
        "claim":x["claim"],"claimVersion":x["claim_version"]})
            })
            .collect(),
    );
    // Rank scores and unrelated changes to the graph must not cause a second
    // paid call for the same question and the same submitted evidence.
    let payload = answer_input(&inputs);
    let hash = digest(&json!(["blocks-v2", budget.identity(), q, refs, payload]));
    check(run!(db,"SELECT a.id FROM public_answers a JOIN usage_ledger l ON l.event=a.id
        WHERE a.fingerprint=$1 AND a.status='failed' AND l.status IN ('reserved','uncertain') LIMIT 1",&hash)==0,
        409,"Previous request pending settlement")?;
    let mut claim = id();
    let created = run!(
        db,
        "INSERT INTO public_answers(id,question,version,requester,fingerprint,sources,status) VALUES($1,$2,$3,$4,$5,$6,'running') ON CONFLICT DO NOTHING",
        &claim,
        q,
        int(d, "version"),
        u,
        &hash,
        refs
    ) > 0;
    if !created {
        claim = sqlx::query_scalar(
            "SELECT id FROM public_answers WHERE fingerprint=$1 AND status='published'",
        )
        .bind(&hash)
        .fetch_optional(&mut *db)
        .await?
        .ok_or_else(|| Problem::new(409, "Answer in progress. Refresh the question."))?;
    }
    if let Some(k) = key {
        run!(
            db,
            "UPDATE requests SET response=$3 WHERE owner=$1 AND key=$2",
            u,
            k,
            json!({"id":claim}).to_string()
        );
    }
    if !created {
        let value = reuse(&mut db, &claim).await?;
        db.commit().await?;
        return Ok(value);
    }
    run!(db, "SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE", u);
    if !budget.demo() {
        let (_, available) = answer_window(&mut db, u, Some(&claim)).await?;
        check(available, 429, ANSWERS_LIMITED)?;
    }
    verify(&mut db, "reviewer", Some(u), &inputs).await?;
    review_failures(&mut db, &inputs).await?;
    let debit = budget.claim_answer(&mut db, &claim, u).await?;
    // A paid expansion must originate in an explicit, non-reused public question.
    run!(
        db,
        "INSERT INTO graph_jobs(source_ref,generation,stage,claim,strategy)
        SELECT c.source_ref,c.generation,'extra',c.id,coalesce(f.strategy,1) FROM live_claims c
        LEFT JOIN search_fragments f ON f.claim=c.id
        WHERE c.source_ref=$1 AND c.kind NOT IN ('question','plan')
        ORDER BY c.id LIMIT 10 ON CONFLICT DO NOTHING",
        s(&inputs[0], "id")
    );
    db.commit().await?;
    let call = budget
        .call("answer", &payload, || demo_reply(&inputs))
        .await;
    settle(pool, &debit, &call).await?;
    let result: Result<V> = async {
        check(call.failure != Some("rate_limited"), 429, ANSWERS_LIMITED)?;
        let output = call
            .result
            .as_ref()
            .ok_or_else(|| Problem::new(502, "Public answer unavailable"))?;
        let blocks = validate_blocks(output, &inputs)?;
        let mut db = pool.begin().await?;
        verify(&mut db, "reviewer", Some(u), &inputs).await?;
        review_failures(&mut db, &inputs).await?;
        let mut bodies = vec![];
        for (position, (body, citations)) in blocks.into_iter().enumerate() {
            let block = id();
            run!(
                db,
                "INSERT INTO answer_blocks(id,answer,position,body) VALUES($1,$2,$3,$4)",
                &block,
                &claim,
                position as i32 + 1,
                &body
            );
            for reference in citations {
                let src = &inputs[reference];
                run!(
                    db,
                    "INSERT INTO block_inputs(block,source_ref,generation,claim,claim_version)
                    VALUES($1,$2,$3,$4,$5)",
                    &block,
                    s(src, "id"),
                    int(src, "generation"),
                    src["claim"].as_str(),
                    src["claim_version"].as_i64().map(|x| x as i32)
                );
            }
            bodies.push(body);
        }
        check(
            run!(
                db,
                "UPDATE public_answers SET status='published',body=$2
            WHERE id=$1 AND status='running'",
                &claim,
                bodies.join("\n\n")
            ) == 1,
            409,
            "Answer cancelled",
        )?;
        let answer = one!(db, "SELECT * FROM visible_answers WHERE id=$1", &claim);
        check(!answer.is_null(), 409, "Answer sources changed")?;
        run!(
            db,
            "INSERT INTO notices(id,owner,item,question_id,message)
             SELECT gen_random_uuid()::text,d.author,q.item,q.id,'社区 AI 已解答 · Community AI answered'
             FROM demands d JOIN questions q ON q.id=d.question WHERE q.id=$1 AND d.author<>$2",
            q,
            u
        );
        finish(&mut db, &debit, "succeeded", None).await?;
        db.commit().await?;
        Ok(json!({"answer":answer,"reused":false}))
    }
    .await;
    if let Err(ref e) = result {
        let mut db = pool.begin().await?;
        run!(
            db,
            "UPDATE public_answers SET status='failed',body=NULL WHERE id=$1 AND status='running'",
            &claim
        );
        let _ = finish(
            &mut db,
            &debit,
            if matches!(e.status, 403 | 409) {
                "discarded"
            } else {
                "failed"
            },
            call.failure.or(Some("output_rejected")),
        )
        .await;
        db.commit().await?;
    }
    result
}

fn demo_reply(inputs: &[V]) -> V {
    let chinese = zh(s(&inputs[0], "question"));
    let citations: Vec<_> = inputs
        .iter()
        .enumerate()
        .map(|(i, v)| {
            json!({
                "index":i+1,"quote":s(v,"excerpt").chars().take(48).collect::<String>()
            })
        })
        .collect();
    let body = if chinese {
        "公开记录不足以作出确定结论。建议先记录可复现的对照。"
    } else {
        "The public record is inconclusive. Record a reproducible control first."
    };
    let conditions = if chinese {
        "应比较成功和失败时的操作条件。"
    } else {
        "Compare conditions in successful and failed trials."
    };
    let uncertainty = if chinese {
        "在同样条件下能否复现仍待验证。"
    } else {
        "Reproducibility under matching conditions is unknown."
    };
    json!({"blocks":[{"body":body,"conditions":conditions,"uncertainty":uncertainty,"citations":citations}]})
}

fn validate_blocks(output: &V, inputs: &[V]) -> Result<Vec<(String, BTreeSet<usize>)>> {
    // The parent article is part of every published answer's provenance.
    cited_blocks(output, inputs, true)
}

// Invalid citations suppress only the corresponding independent conclusion.
pub(super) fn cited_blocks(
    output: &V,
    inputs: &[V],
    include_parent: bool,
) -> Result<Vec<(String, BTreeSet<usize>)>> {
    static INLINE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\[s?\d+\]|https?://").unwrap());
    let mut blocks = vec![];
    'blocks: for block in array(&output["blocks"]).iter().take(4) {
        let mut refs = BTreeSet::new();
        for citation in array(&block["citations"]) {
            let index = int(citation, "index");
            if index < 1 || index as usize > inputs.len() {
                continue 'blocks;
            }
            let i = index as usize - 1;
            if inputs[i]["point_kind"] == "question"
                || inputs[i]["kind"] == "question"
                || !exact(s(citation, "quote"), s(&inputs[i], "excerpt"))
            {
                continue 'blocks;
            }
            refs.insert(i);
        }
        if refs.is_empty() {
            continue;
        }
        if include_parent {
            refs.insert(0);
        }
        let disputed: BTreeSet<_> = inputs
            .iter()
            .enumerate()
            .filter(|(i, v)| {
                v["counterexample"] == true
                    && (refs.contains(i)
                        || refs
                            .iter()
                            .any(|j| array(&v["targets"]).contains(dependency(&inputs[*j]))))
            })
            .map(|(i, _)| i)
            .collect();
        if !disputed.is_subset(&refs) {
            continue;
        }
        let (body, conditions, uncertainty) = (
            s(block, "body"),
            s(block, "conditions"),
            s(block, "uncertainty"),
        );
        let contested = refs
            .iter()
            .any(|i| inputs[*i]["point_status"] == "disputed");
        if !valid(body, 1000)
            || ((contested || !disputed.is_empty())
                && (!valid(conditions, 350) || !valid(uncertainty, 350)))
        {
            continue;
        }
        let text = [body, conditions, uncertainty]
            .into_iter()
            .filter(|v| !v.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        if !valid(&text, 1500) || INLINE.is_match(&text) {
            continue;
        }
        blocks.push((text, refs));
    }
    check(!blocks.is_empty(), 502, "No verifiable answer blocks")?;
    Ok(blocks)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn question_is_not_evidence_and_disputed_claims_need_qualifications() {
        let mut sources = vec![
            json!({"question":"Explain","excerpt":"Context"}),
            json!({"point_kind":"question","excerpt":"A second prompt"}),
        ];
        let mut answer = demo_reply(&sources);
        assert!(validate_blocks(&answer, &sources).is_err());
        sources[1]["point_kind"] = json!("observation");
        sources[1]["point_status"] = json!("disputed");
        assert!(validate_blocks(&answer, &sources).is_ok());
        answer["blocks"][0]["uncertainty"] = json!("");
        assert!(validate_blocks(&answer, &sources).is_err());
    }
    #[test]
    fn blocks_fail_independently_and_must_cite_conflicts() {
        let mut sources = vec![
            json!({"excerpt":"Question"}),
            json!({"excerpt":"Did not work"}),
        ];
        let mut answer = demo_reply(&sources);
        let mut invented = answer["blocks"][0].clone();
        invented["citations"][1]["quote"] = json!("Success");
        answer["blocks"].as_array_mut().unwrap().push(invented);
        assert_eq!(validate_blocks(&answer, &sources).unwrap().len(), 1);
        sources[1]["counterexample"] = json!(true);
        answer["blocks"][0]["conditions"] = json!("");
        assert!(validate_blocks(&answer, &sources).is_err());
        assert!(validate_blocks(&demo_reply(&sources), &sources).is_ok());
    }
}
