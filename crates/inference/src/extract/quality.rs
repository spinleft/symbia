//! The model reviews meaning. This layer checks the response contract,
//! deduplicates text and binds evidence to the source verbatim.
use super::*;

pub(super) fn concepts(point: &V) -> V {
    let quote = s(point, "excerpt");
    let normalize = |text: &str| {
        text.trim()
            .trim_end_matches(['.', '。', '!', '！'])
            .to_lowercase()
    };
    let mut seen = BTreeSet::new();
    let mut accepted = vec![];
    for mention in array(&point["concepts"]) {
        let label = s(mention, "label").trim();
        let description = s(mention, "description").trim();
        let normalized = normalize(description);
        if valid(label, 90)
            && label.chars().count() >= 2
            && !label.contains(['\n', '。', '！', '!', '，', ',', '；', ';'])
            && quote.contains(label)
            && valid(description, 240)
            && ![label, quote, s(point, "body")]
                .iter()
                .any(|text| normalize(text) == normalized)
            && seen.insert(label.to_lowercase())
        {
            accepted.push(json!({"label":label,"description":description}));
            if accepted.len() == 3 {
                break;
            }
        }
    }
    V::Array(accepted)
}

// Resolve the term's context on the server. A glossary entry can explain a
// word in a question or failed attempt without creating an assertion about it.
pub(super) fn glossary(text: &str, output: &V) -> Vec<V> {
    let mut terms = Vec::new();
    let mut labels = BTreeSet::new();
    let mut descriptions = BTreeSet::new();
    for entry in array(&output["terms"]).iter().take(12) {
        let label = s(entry, "label").trim();
        let description = s(entry, "description").trim();
        if !valid(label, 48)
            || !valid(description, 200)
            || text.contains(description)
            || output["summary"] == description
            || array(&output["points"])
                .iter()
                .any(|p| p["body"] == description || p["proposition"] == description)
        {
            continue;
        }
        let Some(sentence) = sentences(text).find(|sentence| sentence.contains(label)) else {
            continue;
        };
        let index = sentence.find(label).unwrap();
        let start = sentence[..index]
            .char_indices()
            .rev()
            .nth(60)
            .map_or(0, |(i, _)| i);
        let excerpt = sentence[start..].chars().take(180).collect::<String>();
        let mention = json!({"excerpt":excerpt, "concepts":[entry]});
        if !array(&concepts(&mention)).is_empty()
            && !labels.contains(&label.to_lowercase())
            && descriptions.insert(description.to_lowercase())
        {
            labels.insert(label.to_lowercase());
            terms.push(json!({"label":label, "description":description, "excerpt":excerpt}));
            if terms.len() == 4 {
                break;
            }
        }
    }
    terms
}

pub(super) fn finding(point: &V) -> bool {
    let result = s(point, "resultQuote").trim();
    proposition(s(point, "kind"), point).is_some() && exact(result, s(point, "excerpt"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn independent_glossary_validates_labels_and_definitions_even_without_points() {
        let text = "怎样验证相对路径？明天我会尝试一次。";
        let entry =
            json!({"label":"相对路径","description":"以指定目录为起点表示文件位置的写法。"});
        let result = glossary(
            text,
            &json!({"points":[], "terms":[entry, entry,
            {"label":"绝对路径","description":"不在原文中。"},
            {"label":"明天","description":"明天我会尝试一次。"}]}),
        );
        assert_eq!(result.len(), 1);
        assert_eq!(result[0]["excerpt"], "怎样验证相对路径？");
        assert_eq!(result[0]["label"], "相对路径");
    }

    #[test]
    fn a_verified_result_is_distinct_from_the_act_of_testing() {
        let mut point = json!({"kind":"report","excerpt":"本次换线后，三次读数仍为零。",
            "proposition":"本次换线后三次读数仍为零。","resultQuote":"三次读数仍为零"});
        assert!(finding(&point));
        point["resultQuote"] = json!("三次读数升高");
        assert!(!finding(&point));
        point["resultQuote"] = json!("");
        assert!(!finding(&point));
        // The service should not reject valid domain language just
        // because the same word also occurs in plans or questions.
        point["proposition"] = json!("这次计划内停机使产量减少了 2%。");
        point["excerpt"] = json!("这次计划内停机使产量减少了 2%。");
        point["resultQuote"] = json!("产量减少了 2%");
        assert!(finding(&point));
    }
}
