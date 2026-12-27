//! Public comment snapshots and the corresponding model contract. The worker
//! checks the live thread before dispatch and publication. Here we additionally
//! require citations to occur in the exact portion the model could see.
use super::*;
use std::collections::BTreeSet;

fn largest(mut low: usize, mut high: usize, fits: impl Fn(usize) -> bool) -> usize {
    while low < high {
        let mid = (low + high).div_ceil(2);
        if fits(mid) {
            low = mid;
        } else {
            high = mid - 1;
        }
    }
    low
}

/// Rows arrive newest first. Give a reply and its direct parent the same
/// priority, then keep their original order. Reserve an excerpt for each row
/// before using spare capacity to extend long comments on equal terms.
pub(super) fn input(title: &str, comments: &[V]) -> V {
    let title = compact(title, 200);
    let comments = &comments[..comments.len().min(64)];
    let mut ranks = vec![usize::MAX; comments.len()];
    let mut groups = 0;
    for (i, comment) in comments.iter().enumerate() {
        if ranks[i] != usize::MAX {
            continue;
        }
        groups += 1;
        ranks[i] = groups;
        if let Some(parent) = comment["parent"].as_str()
            && let Some(p) = comments.iter().position(|row| row["id"] == parent)
        {
            ranks[p] = ranks[p].min(groups);
        }
    }
    let snapshot = |count: usize, limit: usize| {
        let selected: Vec<_> = comments
            .iter()
            .zip(&ranks)
            .filter(|(_, rank)| **rank <= count)
            .map(|(row, _)| {
                let original = s(row, "body");
                let body: String = original.chars().take(limit).collect();
                json!({"id":row["id"], "parent":row["parent"],
                       "truncated":body.len() < original.len(), "body":body})
            })
            .collect();
        json!({"title":title, "comments":selected})
    };
    const MIN_EXCERPT: usize = 160;
    let count = largest(1, groups, |n| {
        meter::fits_discussion(&snapshot(n, MIN_EXCERPT))
    });
    let longest = comments
        .iter()
        .map(|row| s(row, "body").len())
        .max()
        .unwrap_or_default();
    let limit = largest(MIN_EXCERPT, longest.min(13000), |n| {
        meter::fits_discussion(&snapshot(count, n))
    });
    snapshot(count, limit)
}

/// Expose only local, one-based indices. Zero distinguishes an unselected
/// parent from a top-level comment. Never forward database or author IDs.
pub(super) fn prompt(input: &V) -> V {
    let rows = array(&input["comments"]);
    let comments: Vec<_> = rows
        .iter()
        .enumerate()
        .map(|(i, row)| {
            let parent = row["parent"].as_str().map(|id| {
                rows.iter()
                    .position(|c| c["id"] == id)
                    .map_or(0, |index| index + 1)
            });
            json!({"index":i+1, "parent":parent, "body":row["body"],
                   "truncated":row["truncated"]})
        })
        .collect();
    json!({"title":input["title"],"comments":comments})
}

fn fields(value: &V, names: &[&str]) -> bool {
    value.as_object().is_some_and(|object| {
        object.len() == names.len() && names.iter().all(|key| object.contains_key(*key))
    })
}

pub(super) fn validate(input: &V, output: &V) -> Result<V> {
    static INLINE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\[s?\d+\]|https?://").unwrap());
    let invalid = || Problem::new(502, "Invalid discussion summary");
    let proposed = output["blocks"].as_array().ok_or_else(invalid)?;
    if !fields(output, &["blocks"]) || proposed.len() > 4 {
        return Err(invalid());
    }
    let comments = array(&input["comments"]);
    let mut blocks = vec![];
    for block in proposed {
        let body = s(block, "body").trim();
        let citations = array(&block["citations"]);
        if !fields(block, &["body", "citations"])
            || !valid(body, 300)
            || INLINE.is_match(body)
            || !(1..=4).contains(&citations.len())
        {
            return Err(invalid());
        }
        let mut seen = BTreeSet::new();
        let mut sources = Vec::new();
        for citation in citations {
            let index = citation["index"]
                .as_u64()
                .and_then(|n| usize::try_from(n).ok())
                .and_then(|n| n.checked_sub(1))
                .ok_or_else(invalid)?;
            let comment = comments.get(index).ok_or_else(invalid)?;
            let id = s(comment, "id");
            let quote = s(citation, "quote");
            if !fields(citation, &["index", "quote"])
                || id.is_empty()
                || !seen.insert(id)
                || !exact(quote, s(comment, "body"))
            {
                return Err(invalid());
            }
            sources.push(json!({"id":id,"excerpt":quote}));
        }
        blocks.push(json!({"body":body,"sources":sources}));
    }
    // Only a deliberate empty response means there was nothing to summarize.
    // Never turn a missing or fabricated citation into a weaker conclusion.
    Ok(V::Array(blocks))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dissenting_replies_keep_exact_evidence_from_both_comments() {
        let source = input(
            "复核",
            &[
                json!({"id":"new","parent":"initial","body":"复核记录\n夜间检查仍未通过。"}),
                json!({"id":"initial","parent":null,"body":"下午检查通过了。"}),
                json!({"id":"orphan","parent":"outside","body":"条件是什么？"}),
            ],
        );
        let shown = prompt(&source);
        assert_eq!(shown["comments"][0]["parent"], 2);
        assert!(shown["comments"][1]["parent"].is_null());
        assert_eq!(shown["comments"][2]["parent"], 0);
        let report = json!({"blocks":[{
            "body":"下午检查通过，夜间复核未通过。",
            "citations":[{"index":2,"quote":"下午检查通过了。"},
                         {"index":1,"quote":"复核记录\n夜间检查仍未通过。"}]
        }]});
        assert_eq!(
            validate(&source, &report).unwrap(),
            json!([{
                "body":"下午检查通过，夜间复核未通过。",
                "sources":[{"id":"initial","excerpt":"下午检查通过了。"},
                           {"id":"new","excerpt":"复核记录\n夜间检查仍未通过。"}]
            }])
        );
    }

    #[test]
    fn only_an_explicit_empty_report_is_a_success_without_citations() {
        let source = input(
            "标题不能作为依据",
            &[
                json!({"id":"a","body":"一行\n另一行"}),
                json!({"id":"b","body":"同意"}),
            ],
        );
        assert_eq!(validate(&source, &json!({"blocks":[]})).unwrap(), json!([]));
        for malformed in [
            json!({}),
            json!({"blocks":null}),
            json!({"blocks":[{"body":"无引文"}]}),
            json!({"blocks":[["无引文",[[1,"一行"]]]]}),
            json!({"blocks":[],"summary":"无引文"}),
        ] {
            assert!(validate(&source, &malformed).is_err());
        }
        let first = json!({"index":1,"quote":"一行"});
        for citations in [
            json!([]),
            json!([[1, "一行"]]),
            json!([first, first]),
            json!([{"index":0,"quote":"一行"}]),
            json!([{"index":-1,"quote":"一行"}]),
            json!([{"index":"1","quote":"一行"}]),
            json!([{"index":3,"quote":"一行"}]),
            json!([{"index":2,"quote":"一行"}]),
            json!([{"index":1,"quote":"\n"}]),
            json!([{"index":1,"quote":"标题不能作为依据"}]),
            json!([{"index":1,"quote":"一行 另一行"}]),
            json!([{"index":1,"quote":"一行","id":"b"}]),
            json!([first,{"index":2,"quote":"未出现"}]),
        ] {
            let report = json!({"blocks":[{"body":"记录","citations":citations}]});
            assert!(validate(&source, &report).is_err());
        }
        for body in ["", "[S1]", "https://example.org", &"证".repeat(301)] {
            assert!(
                validate(
                    &source,
                    &json!({"blocks":[{"body":body,"citations":[first]}]})
                )
                .is_err()
            );
        }
    }

    #[test]
    fn long_threads_keep_recent_replies_with_context_and_bound_the_actual_request() {
        let mut rows: Vec<V> = (0..64)
            .map(|i| json!({"id":format!("msg-{i}"),"body":"中\"\\\n😀".repeat(1800)+"尾注"}))
            .collect();
        rows[0]["parent"] = json!("msg-63");
        let source = input(&"\"".repeat(250), &rows);
        assert!(meter::fits_discussion(&source));
        let items = array(&source["comments"]);
        assert!((2..64).contains(&items.len()));
        assert_eq!(items[0]["id"], "msg-0");
        assert_eq!(items.last().unwrap()["id"], "msg-63");
        assert_eq!(items[0]["truncated"], true);
        assert!(s(&rows[0], "body").starts_with(s(&items[0], "body")));
        assert!(
            validate(
                &source,
                &json!({"blocks":[{
                    "body":"尾注","citations":[{"index":1,"quote":"尾注"}]
                }]})
            )
            .is_err()
        );
    }
}
