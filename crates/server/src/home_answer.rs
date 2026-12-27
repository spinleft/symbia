//! Anonymous search uses only current public posts. No question, answer,
//! session or personal knowledge is saved by this route.
use super::*;
use crate::content::{array, raw};

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Search {
    q: String,
}

#[derive(Default, PartialEq)]
struct Evidence {
    items: Vec<Value>,
    sources: Vec<Value>,
}

// Search the full text, so a hit late in a long post can support the answer.
// Overlapping windows keep phrases that span a boundary intact. Prefer the
// earliest passage on ties, including matches on the title alone.
fn passage(post: &Value, terms: &[String]) -> String {
    const LENGTH: usize = 350;
    let body = content::body_text(post, usize::MAX);
    let text: Vec<char> = body.trim().chars().collect();
    let mut best = String::new();
    let mut score = 0;
    for start in (0..text.len()).step_by(LENGTH - 100) {
        let end = (start + LENGTH).min(text.len());
        let candidate: String = text[start..end].iter().collect();
        let lower = candidate.to_lowercase();
        let hits = terms.iter().filter(|t| lower.contains(t.as_str())).count();
        if start == 0 || hits > score {
            best = candidate;
            score = hits;
        }
        if end == text.len() || score == terms.len() {
            break;
        }
    }
    best.trim().to_owned()
}

fn advisory(hit: &Value) -> Option<&'static str> {
    if array(hit, "claims")
        .iter()
        .any(|c| c["hasConflict"] == true || c["status"] == "disputed")
    {
        Some("相关观点存在争议")
    } else if !array(hit, "counterexamples").is_empty() || !array(hit, "failedPractices").is_empty()
    {
        Some("有反例或失败记录")
    } else {
        None
    }
}

fn collect(hits: &[Value], posts: &[Value], terms: &[String]) -> Evidence {
    let mut result = Evidence::default();
    let mut related = vec![];
    for hit in hits {
        let Some(post) = posts.iter().find(|p| {
            p["id"] == hit["id"] && p["version"] == hit["version"] && p["status"] == "published"
        }) else {
            continue;
        };
        let excerpt = passage(post, terms);
        let mut item = json!({"id":post["id"],"title":post["title"],"excerpt":excerpt});
        let warning = advisory(hit);
        if let Some(warning) = warning {
            item["advisory"] = json!(warning);
        }
        // Only supporting posts get source numbers. Keep questions visible
        // after them without treating a question itself as evidence.
        let only_question =
            excerpt.ends_with(['?', '？']) && !excerpt.contains(['。', '！', '!', '.']);
        if excerpt.is_empty() || only_question {
            if excerpt.is_empty()
                && let Some(q) = array(post, "questions").first()
            {
                item["excerpt"] = json!(raw(q, "body").chars().take(150).collect::<String>());
            }
            related.push(item);
            continue;
        }
        result.sources.push(json!({
            "id":post["id"],"version":post["version"],"excerpt":excerpt,
            "title":raw(post,"title").chars().take(90).collect::<String>(),
            "conditions":raw(post,"conditions").chars().take(100).collect::<String>(),
            "disputed":warning.is_some()
        }));
        result.items.push(item);
    }
    result.items.extend(related);
    result
}

async fn lookup(pool: &PgPool, question: &str) -> Result<Evidence> {
    let params = HashMap::from([
        ("q".into(), question.into()),
        ("view".into(), "agent".into()),
    ]);
    let found = symbia_postgres::query(pool, "/search", &params).await?;
    let hits = array(&found, "items");
    let ids: Vec<_> = hits.iter().map(|item| raw(item, "id").to_owned()).collect();
    let posts = symbia_postgres::items(&mut *pool.acquire().await?, Some(&ids)).await?;
    Ok(collect(hits, &posts, &symbia_postgres::terms(question)))
}

impl Evidence {
    fn without_answer(self, status: &str) -> Json<Value> {
        Json(json!({"status":status,"items":self.items,"blocks":[]}))
    }

    fn failed(self, error: Problem) -> Json<Value> {
        match (error.status, error.message.as_str()) {
            (429, message) => {
                let reason = if message == symbia_inference::ANSWERS_EXHAUSTED {
                    "budget"
                } else {
                    "rate"
                };
                Json(
                    json!({"status":"limited","limitReason":reason,"items":self.items,"blocks":[]}),
                )
            }
            (503, symbia_inference::ANSWERS_DISABLED) => self.without_answer("disabled"),
            (422, _) => self.without_answer("insufficient"),
            _ => self.without_answer("unavailable"),
        }
    }
}

pub(super) async fn handle(State(site): State<Site>, req: Request) -> Result<Json<Value>> {
    check(!site.readonly, 403, "Read-only comparison")?;
    if site.local_search.is_some() {
        check(local_browser(req.headers()), 403, "Local browser required")?;
    }
    let body = axum::body::to_bytes(req.into_body(), 4096)
        .await
        .map_err(|_| Problem::invalid())?;
    let Search { q } = serde_json::from_slice(&body).map_err(|_| Problem::invalid())?;
    let q = q.trim().to_owned();
    check(
        !q.is_empty() && q.encode_utf16().count() <= 240 && !q.contains('\0'),
        400,
        "Invalid query",
    )?;
    let evidence = lookup(&site.pool, &q).await?;
    if evidence.items.is_empty() {
        return Ok(evidence.without_answer("empty"));
    }
    if evidence.sources.is_empty() {
        return Ok(evidence.without_answer("insufficient"));
    }
    let budget = site.local_search.as_ref().unwrap_or(&site.budget).clone();

    // A browser can abandon a search mid-flight. Finish settling any reserved
    // model usage even when the response is no longer being awaited.
    let pool = site.pool.clone();
    let question = q.clone();
    let sources = evidence.sources.clone();
    let reply = tokio::spawn(async move {
        symbia_inference::search_answer(&pool, &budget, &question, &sources).await
    })
    .await
    .map_err(|_| Problem::unavailable())?;

    let current = lookup(&site.pool, &q).await?;
    if current != evidence {
        return Ok(current.without_answer("changed"));
    }
    match reply {
        Ok(answer) => Ok(Json(json!({
            "status":if answer["demo"] == true { "demo" } else { "answered" },
            "items":current.items,"blocks":answer["blocks"]
        }))),
        Err(error) => Ok(current.failed(error)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowance_errors_keep_the_public_results_and_distinguish_rate_and_disabled() {
        for (code, message, status, reason) in [
            (
                429,
                symbia_inference::ANSWERS_EXHAUSTED,
                "limited",
                Some("budget"),
            ),
            (
                429,
                symbia_inference::ANSWERS_LIMITED,
                "limited",
                Some("rate"),
            ),
            (503, symbia_inference::ANSWERS_DISABLED, "disabled", None),
            (502, "Search answer unavailable", "unavailable", None),
        ] {
            let mut evidence = Evidence::default();
            evidence.items.push(json!({"id":"visible"}));
            let Json(result) = evidence.failed(Problem::new(code, message));
            assert_eq!(result["status"], status);
            assert_eq!(result["limitReason"].as_str(), reason);
            assert_eq!(result["items"][0]["id"], "visible");
            assert_eq!(result["blocks"], json!([]));
        }
    }

    #[test]
    fn keeps_source_numbers_aligned_and_excludes_unavailable_posts() {
        let hits = json!({"items":[
            {"id":"q","version":1}, {"id":"gone","version":1}, {"id":"old","version":1},
            {"id":"post","version":1,"failedPractices":[{}]}
        ]});
        let mut posts = json!({"items":[
            {"id":"q","title":"Question","questions":[{"body":"Why?"}],"version":1,"status":"published"},
            {"id":"gone","version":1,"status":"withdrawn","body":"withdrawn"},
            {"id":"old","version":2,"status":"published","body":"changed"},
            {"id":"post","version":1,"status":"published","body":format!("{}录音设备对照实验。","开头".repeat(270))}
        ]});
        let evidence = |posts: &Value| {
            collect(
                array(&hits, "items"),
                array(posts, "items"),
                &["录音".into()],
            )
        };
        let before = evidence(&posts);
        assert_eq!(before.sources.len(), 1);
        assert_eq!(before.items.len(), 2);
        assert_eq!(before.items[0]["id"], before.sources[0]["id"]);
        assert!(raw(&before.sources[0], "excerpt").contains("录音设备"));
        assert_eq!(before.sources[0]["disputed"], true);
        assert_eq!(before.items[1]["excerpt"], "Why?");
        posts["items"][3]["version"] = json!(2);
        assert!(before != evidence(&posts));
    }
}
