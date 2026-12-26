use crate::public::{PRACTICES, items, normalize, projection, snapshot};
use icu_segmenter::WordSegmenter;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool};
use symbia_contracts::{Problem, Result};

const IGNORED: &[&str] = &[
    "怎么",
    "为什么",
    "出现",
    "什么",
    "一个",
    "这个",
    "可以",
    "如何",
    "时候",
    "问题",
    "怎么办",
    "the",
    "how",
    "what",
    "are",
    "and",
    "for",
    "with",
    "when",
    "this",
    "does",
    "can",
    "was",
    "that",
    "from",
];

fn append(output: &mut Vec<String>, word: &str) {
    if !output.iter().any(|s| s == word) {
        output.push(word.to_owned());
    }
}

/// Keep Intl.Segmenter-like word boundaries and JavaScript UTF-16 lengths.
/// The order matters to both ranking and the 12-term deduplication bound.
pub fn terms(text: &str) -> Vec<String> {
    let lower = text.to_lowercase();
    let segmenter = WordSegmenter::new_auto(Default::default());
    let mut words = Vec::new();
    let mut start = 0;
    for (end, kind) in segmenter.segment_str(&lower).iter_with_word_type() {
        let word = &lower[start..end];
        start = end;
        if kind.is_word_like() && word.encode_utf16().count() > 1 && !IGNORED.contains(&word) {
            append(&mut words, word);
            if words.len() == 12 {
                break;
            }
        }
    }
    if words.is_empty() && !lower.trim().is_empty() {
        words.push(lower.trim().to_owned());
    }
    words
}

pub fn expanded(text: &str, alternatives: &[String]) -> Vec<String> {
    let inputs: Vec<_> = std::iter::once(text)
        .chain(alternatives.iter().map(String::as_str))
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let mut words = Vec::new();
    for input in &inputs {
        append(&mut words, input);
        for term in terms(input).into_iter().take(8) {
            append(&mut words, &term);
        }
    }
    words.truncate(48);
    words
}

// Each substring hit must contain the first two characters of at least
// one query term. Preserve one-character and unfiltered searches by skipping
// this optimization when a term cannot yield a pair. Never rank by a pair.
fn pairs(words: &[String]) -> Option<Vec<String>> {
    if words.is_empty() {
        return None;
    }
    let mut prefixes = Vec::new();
    for word in words {
        let mut chars = word.chars();
        let pair = String::from_iter([chars.next()?, chars.next()?]);
        append(&mut prefixes, &pair);
    }
    Some(prefixes)
}

const RANK: &str = r#", scored AS (
    SELECT id,created_at,
      (SELECT COALESCE(sum(CASE WHEN strpos(lower(title),word)>0 THEN 4
        WHEN strpos(lower(document),word)>0 THEN 1 ELSE 0 END),0) FROM unnest($1::text[]) word) AS score,
      (SELECT count(*) FROM unnest($2::text[]) word WHERE strpos(lower(conditions),word)>0) AS env
    FROM candidates
  ) SELECT id FROM scored WHERE (score>0 OR cardinality($1::text[])=0)
    AND (score>0 OR env>0 OR cardinality($2::text[])=0)
    ORDER BY env DESC,score DESC,created_at DESC,id DESC"#;

pub(crate) async fn search(conn: &mut PgConnection, query: &str, compact: bool) -> Result<Value> {
    if query.encode_utf16().count() > 240 || query.contains('\0') {
        return Err(Problem::invalid());
    }
    let query = query.trim();
    if query.is_empty() {
        return Ok(json!({"items":[]}));
    }
    let words = expanded(query, &[]);
    let keys = pairs(&words);
    let filter = if keys.is_some() {
        "AND search_pairs(item_search_text(title,body,tags,conditions,invite)) && $3::text[]"
    } else {
        ""
    };
    let sql = format!(
        "WITH candidates AS (
        SELECT id,created_at,title,conditions,
          body || ' ' || array_to_string(tags,' ') || ' ' || conditions || ' ' || invite AS document
        FROM items WHERE status NOT IN ('withdrawn','draft') {filter}
    ) {RANK} LIMIT 40"
    );
    let mut ranked = sqlx::query_scalar(&sql)
        .bind(words)
        .bind(Vec::<String>::new());
    if let Some(keys) = keys {
        ranked = ranked.bind(keys);
    }
    let mut ids: Vec<String> = ranked.fetch_all(&mut *conn).await?;
    // Name lookup is allowed only for an unambiguous concept with current
    // public mentions. Never expand an old or disputed spelling by proximity.
    let related: Vec<String> = sqlx::query_scalar(include_str!("../queries/concept_items.sql"))
        .bind(query)
        .fetch_all(&mut *conn)
        .await?;
    // A substring without a newline must occur in some individual block.
    // This filter narrows candidates only. Always verify the visible answer,
    // since other blocks may have lost their last source while stored.
    let block_filter = if query.chars().nth(1).is_some() && !query.contains('\n') {
        "AND id IN (SELECT answer FROM answer_blocks WHERE search_pairs(body) @> search_pairs($1))"
    } else {
        ""
    };
    let answers: Vec<String> = sqlx::query_scalar(&format!(
        r#"SELECT DISTINCT "itemId" FROM visible_answers
           WHERE strpos(lower(answer),lower($1))>0 {block_filter} ORDER BY "itemId" LIMIT 20"#
    ))
    .bind(query)
    .fetch_all(&mut *conn)
    .await?;
    let question_filter = if query.chars().nth(1).is_some() {
        "AND search_pairs(body) @> search_pairs($1)"
    } else {
        ""
    };
    let questions: Vec<String> = sqlx::query_scalar(&format!(
        r#"SELECT DISTINCT "itemId" FROM public_questions
        WHERE strpos(lower(body),lower($1))>0 {question_filter} ORDER BY "itemId" LIMIT 20"#
    ))
    .bind(query)
    .fetch_all(&mut *conn)
    .await?;
    for id in questions.into_iter().chain(related).chain(answers) {
        append(&mut ids, &id);
    }
    if compact {
        let rows: Vec<Value> = sqlx::query_scalar(include_str!("../queries/agent_knowledge.sql"))
            .bind(&ids[..ids.len().min(6)])
            .bind(terms(query))
            .fetch_all(conn)
            .await?;
        return Ok(json!({"items":rows}));
    }
    Ok(json!({"items":items(conn,Some(&ids)).await?}))
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct PracticeSearch {
    query: String,
    conditions: String,
    offset: u32,
    alternatives: Vec<String>,
    author: Option<String>,
}

impl PracticeSearch {
    fn parse(body: &Value) -> Result<Self> {
        let invalid = || Problem::new(400, "Invalid search");
        if !body.is_object() || body.get("author").is_some_and(Value::is_null) {
            return Err(invalid());
        }
        let mut input: Self = serde_json::from_value(body.clone()).map_err(|_| invalid())?;
        let valid_id = |s: &str| {
            !s.trim().is_empty() && !s.contains('\0') && s.trim().encode_utf16().count() <= 100
        };
        if input.offset > 1_000_000
            || input.alternatives.len() > 3
            || input.alternatives.iter().any(|a| !valid_id(a))
            || input.author.as_ref().is_some_and(|s| !valid_id(s))
            || [&input.query, &input.conditions]
                .iter()
                .any(|s| s.contains('\0') || s.trim().encode_utf16().count() > 240)
        {
            return Err(invalid());
        }
        input.author = input.author.map(|a| a.trim().to_owned());
        Ok(input)
    }
}

/// POST /practices/search has no write side effects. In particular it never
/// looks up the private experience a published practice was derived from.
pub async fn search_practices(pool: &PgPool, body: &Value) -> Result<Value> {
    let input = PracticeSearch::parse(body)?;
    let words = expanded(&input.query, &input.alternatives);
    let conditions = expanded(&input.conditions, &[]);
    let keys = pairs(if words.is_empty() {
        &conditions
    } else {
        &words
    });
    let filter = if keys.is_some() {
        "AND search_pairs(practice_search_text(entry)) && $5::text[]"
    } else {
        ""
    };
    let sql = format!(
        "WITH candidates AS (
        SELECT id,created_at,entry->>'title' AS title,entry->>'conditions' AS conditions,
          entry::text AS document FROM practices
        WHERE NOT withdrawn AND ($3::text IS NULL OR author=$3) {filter}
    ) {RANK} LIMIT 21 OFFSET $4"
    );
    let mut tx = snapshot(pool).await?;
    let mut ranked = sqlx::query_scalar(&sql)
        .bind(words)
        .bind(conditions)
        .bind(input.author)
        .bind(i64::from(input.offset));
    if let Some(keys) = keys {
        ranked = ranked.bind(keys);
    }
    let mut ids: Vec<String> = ranked.fetch_all(&mut *tx).await?;
    let next = (ids.len() > 20).then_some(input.offset + 20);
    ids.truncate(20);
    let sql =
        format!("{PRACTICES} AND p.id=ANY($1::text[]) ORDER BY array_position($1::text[],p.id)");
    let rows = normalize(
        sqlx::query_scalar(&projection(&sql))
            .bind(ids)
            .fetch_all(&mut *tx)
            .await?,
    );
    tx.commit().await?;
    Ok(json!({"practices":rows,"nextOffset":next}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn expands_and_deduplicates_in_original_order() {
        assert_eq!(terms("How does THIS work? work!"), ["work"]);
        assert_eq!(terms("   "), Vec::<String>::new());
        assert_eq!(
            expanded("Delta", &["DELTA".to_owned(), "change".to_owned()]),
            ["delta", "change"]
        );
        assert_eq!(
            pairs(&["delta".to_owned(), "变化率".to_owned()]).unwrap(),
            ["de", "变化"]
        );
        assert!(pairs(&["a".to_owned()]).is_none());
    }
    #[test]
    fn practice_query_is_strict_and_counts_surrogate_pairs() {
        assert!(PracticeSearch::parse(&json!({"query":"😀".repeat(120)})).is_ok());
        for invalid in [
            json!({"query":"😀".repeat(121)}),
            json!({"author":null}),
            json!({"offset":-1}),
            json!({"author":" "}),
            json!({"alternatives":[""]}),
            json!({"unknown":1}),
            json!([]),
        ] {
            assert!(PracticeSearch::parse(&invalid).is_err());
        }
    }
}
