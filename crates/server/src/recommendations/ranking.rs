//! Pure ranking shared with the isolated, database-free preview.
use crate::content::{array, raw};
use serde_json::Value;
use std::collections::HashSet;
use symbia_domain::terms;

struct Document {
    title: HashSet<String>,
    words: HashSet<String>,
}

impl Document {
    fn new(title: &str, body: &str) -> Self {
        let title = terms(title);
        let mut words = terms(body);
        words.extend(title.iter().cloned());
        Self { title, words }
    }

    fn similarity(&self, note: &Self) -> f64 {
        // Require more than one incidental Han bigram. A specific Latin
        // term such as a product name may be sufficient on its own.
        let mut shared = 0;
        let mut weight = 0;
        let mut specific = false;
        for term in self.words.intersection(&note.words) {
            shared += 1;
            let in_title = self.title.contains(term);
            specific |= in_title && term.is_ascii() && term.len() >= 4;
            weight += 1 + usize::from(in_title) + usize::from(note.title.contains(term));
        }
        if shared < 2 && !specific {
            return 0.;
        }
        let norm = (self.words.len() * note.words.len()) as f64;
        weight as f64 / norm.sqrt()
    }
}

pub fn related(posts: &[Value], notes: &[(String, String)]) -> Vec<String> {
    if notes.is_empty() {
        return vec![];
    }
    let notes: Vec<_> = notes
        .iter()
        .map(|(title, summary)| Document::new(title, summary))
        .collect();
    let mut ranked = Vec::new();
    for p in posts {
        if matches!(raw(p, "status"), "withdrawn" | "draft")
            || matches!(raw(p, "author").trim(), "" | "symbia")
            || !p["agent"].is_null()
        {
            continue;
        }
        let body: String = raw(p, "body").chars().take(800).collect();
        let questions: String = array(p, "questions")
            .iter()
            .flat_map(|q| raw(q, "body").chars().chain([' ']))
            .take(400)
            .collect();
        let doc = Document::new(raw(p, "title"), &format!("{body} {questions}"));
        // Take the best matching note, so duplicate notes cannot inflate a score.
        let best = notes
            .iter()
            .map(|note| doc.similarity(note))
            .fold(0., f64::max);
        if best >= 0.08 {
            ranked.push((best, raw(p, "id")));
        }
    }
    ranked.sort_by(|a, b| b.0.total_cmp(&a.0));
    ranked
        .into_iter()
        .take(30)
        .map(|(_, id)| id.to_owned())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn matches_titles_questions_and_bodies_without_tags_or_private_ids() {
        let posts = json!([
            {"author":"a","id":"unrelated","title":"我的周末","tags":["面包配方"]},
            {"author":"b","id":"body","body":"周末试做的面包配方和烘烤记录"},
            {"author":"b","id":"question","questions":[{"body":"录音降噪"}]},
            {"author":"b","id":"title","title":"面包配方"},
            {"author":"b","id":"weak","title":"买面包"},
            {"author":"b","id":"agent","agent":"a","title":"面包配方"},
            {"author":"b","id":"hidden","title":"面包配方","status":"withdrawn"},
            {"author":"b","id":"draft","title":"面包配方","status":"draft"}
        ]);
        let posts = posts.as_array().unwrap();
        let bread: (String, String) = ("面包配方".into(), String::new());
        let sound = (String::new(), "录音降噪".into());
        assert_eq!(related(posts, &[bread.clone(), bread]), ["title", "body"]);
        assert_eq!(related(posts, &[sound]), ["question"]);
        assert!(related(posts, &[]).is_empty());
    }

    #[test]
    fn normalizes_english_and_caps_the_public_result() {
        let posts: Vec<_> = (0..40)
            .map(|i| json!({"author":"a","id":i.to_string(),"title":"PostgreSQL"}))
            .collect();
        let result = related(&posts, &[("postgresql".into(), String::new())]);
        assert_eq!(result.len(), 30);
        assert_eq!(result[0], "0");
    }
}
