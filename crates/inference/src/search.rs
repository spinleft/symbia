//! Ephemeral answers grounded in server-selected public posts.
use super::*;

// Keep source numbering stable by dropping only a suffix. Validate quotes
// against exactly the excerpts sent, not the full posts or their titles.
fn prepare(question: &str, sources: &[V]) -> Result<(V, Vec<V>)> {
    check(valid(question, 240), 400, "Invalid search question")?;
    let mut inputs = Vec::new();
    for source in sources.iter().take(6) {
        let excerpt = s(source, "excerpt");
        if !valid(excerpt, 350) {
            break;
        }
        inputs.push(json!({
            "kind": "item",
            "version": source["version"],
            "question": question,
            "excerpt": excerpt,
            "point_status": if source["disputed"] == true { "disputed" } else { "current" },
        }));
    }
    while !inputs.is_empty() {
        let mut payload = answer_input(&inputs);
        for (i, source) in sources.iter().take(inputs.len()).enumerate() {
            payload["sources"][i]["title"] = json!(compact(s(source, "title"), 90));
            payload["sources"][i]["conditions"] = json!(compact(s(source, "conditions"), 100));
        }
        if meter::fits("search", &payload) {
            return Ok((payload, inputs));
        }
        inputs.pop();
    }
    Err(Problem::new(422, "No usable public sources"))
}

fn demo_reply(inputs: &[V]) -> V {
    let chinese = zh(s(&inputs[0], "question"));
    let label = if chinese {
        "示例摘录"
    } else {
        "Demo excerpt"
    };
    let blocks: Vec<_> = inputs
        .iter()
        .take(2)
        .enumerate()
        .map(|(i, source)| {
            let quote: String = s(source, "excerpt").chars().take(160).collect();
            let disputed = source["point_status"] == "disputed";
            json!({
                "body": format!("{label}\n{quote}"),
                "conditions": match (disputed, chinese) {
                    (true, true) => "请核对原帖中的适用条件。",
                    (true, false) => "Check the conditions in the original post.",
                    _ => "",
                },
                "uncertainty": match (disputed, chinese) {
                    (true, true) => "社区中存在不同反馈，结论仍待验证。",
                    (true, false) => "The community has reported conflicting results.",
                    _ => "",
                },
                "citations": [{"index": i+1, "quote": quote}]
            })
        })
        .collect();
    json!({"blocks": blocks})
}

fn response(output: &V, inputs: &[V], demo: bool) -> Result<V> {
    if output["blocks"].as_array().is_some_and(Vec::is_empty) {
        return Err(Problem::new(422, "Insufficient public evidence"));
    }
    let blocks: Vec<_> = official::cited_blocks(output, inputs, false)?
        .into_iter()
        .map(|(body, refs)| {
            let citations: Vec<_> = refs.into_iter().map(|i| i + 1).collect();
            json!({"body":body,"citations":citations})
        })
        .collect();
    Ok(json!({"blocks":blocks,"demo":demo}))
}

/// Only the shared usage ledger records this call. The caller supplies public
/// sources and must recheck their visibility and versions before displaying.
pub async fn search_answer(
    pool: &PgPool,
    budget: &Budget,
    question: &str,
    sources: &[V],
) -> Result<V> {
    let (payload, inputs) = prepare(question, sources)?;
    let mut db = pool.begin().await?;
    let debit = budget.claim_answer(&mut db, &id(), "home-search").await?;
    db.commit().await?;

    let call = budget
        .call("search", &payload, || demo_reply(&inputs))
        .await;
    settle(pool, &debit, &call).await?;
    let result = call
        .result
        .as_ref()
        .ok_or_else(|| {
            if call.failure == Some("rate_limited") {
                Problem::new(429, ANSWERS_LIMITED)
            } else {
                Problem::new(502, "Search answer unavailable")
            }
        })
        .and_then(|output| response(output, &inputs, budget.demo()));
    let (status, failure) = if result.is_ok() {
        ("succeeded", None)
    } else {
        ("failed", call.failure.or(Some("output_rejected")))
    };
    finish(&mut *pool.acquire().await?, &debit, status, failure).await?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cites_only_verified_public_excerpts_in_the_supplied_order() {
        let sources = [
            json!({"id":"a", "excerpt":"First record"}),
            json!({"id":"b", "title":"An observation", "excerpt":"Second record"}),
        ];
        let (_, inputs) = prepare("What happened?", &sources).unwrap();
        let answer = |index, quote: &str| {
            json!({"blocks":[
                {"body":"Observed.", "citations":[{"index":index,"quote":quote}]}
            ]})
        };
        let good = response(&answer(2, "Second record"), &inputs, false).unwrap();
        assert_eq!(
            response(&json!({"blocks":[]}), &inputs, false)
                .unwrap_err()
                .status,
            422
        );
        assert_eq!(
            good,
            json!({"blocks":[{"body":"Observed.","citations":[2]}],"demo":false})
        );
        for (i, quote) in [
            (2, "First record"),
            (2, "An observation"),
            (3, "Second record"),
            (0, ""),
        ] {
            assert!(response(&answer(i, quote), &inputs, false).is_err());
        }
    }

    #[test]
    fn respects_prompt_limit_and_never_cites_clipped_sources() {
        let sources = vec![
            json!({"id":"never-forward","excerpt":"📚".repeat(350),
            "title":"字".repeat(90),"conditions":"书".repeat(100),"private":"never-forward"});
            6
        ];
        let (payload, inputs) = prepare("How?", &sources).unwrap();
        assert!(inputs.len() < 6 && !inputs.is_empty());
        assert!(meter::fits("search", &payload));
        assert!(!payload.to_string().contains("never-forward"));
        assert_eq!(array(&payload["sources"]).len(), inputs.len());
        let clipped = json!({"blocks":[{"body":"Missing reference",
            "citations":[{"index":inputs.len()+1,"quote":"📚"}]}]});
        assert!(response(&clipped, &inputs, false).is_err());
        assert!(prepare("Why?", &[]).is_err());
        assert!(prepare("", &sources).is_err());
    }

    #[tokio::test]
    async fn disputed_demo_requires_conditions_and_names_its_source() {
        let budget = Budget::from_settings(true, |_| String::new()).unwrap();
        let (payload, inputs) = prepare(
            "为什么？",
            &[json!({"excerpt":"降低环境噪声。","disputed":true})],
        )
        .unwrap();
        let call = budget
            .call("search", &payload, || demo_reply(&inputs))
            .await;
        assert_eq!(call.total, Some(0));
        let mut demo = call.result.unwrap();
        let result = response(&demo, &inputs, budget.demo()).unwrap();
        assert_eq!(result["demo"], true);
        assert_eq!(result["blocks"][0]["citations"], json!([1]));
        assert!(s(&result["blocks"][0], "body").contains("示例摘录\n降低环境噪声。"));
        demo["blocks"][0]["uncertainty"] = json!("");
        assert!(response(&demo, &inputs, true).is_err());
    }
}
