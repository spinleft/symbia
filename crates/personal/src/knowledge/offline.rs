//! Deterministic fixtures for the offline provider only. Live providers
//! use the extraction and review workflow in the knowledge prompt.
use super::*;

/// Demo mode can copy a completed observation, but cannot infer a cause
/// or invent a conclusion from a title or a proposed experiment.
fn observation(text: &str) -> Option<&str> {
    static MEASURED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(?i)(?:测得|测到|记录到|观察到|实测|增加了|下降了|缩短了|减少了|提高了|降低了|上升了|耗时为|用时为|读数为|\b(?:measured|recorded|decreased|increased|reduced|observed)\b).{0,28}[0-9零一二三四五六七八九十百千万两半]"
    ).unwrap()
    });
    static UNCERTAIN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(?i)计划|准备|打算|担心|希望|可能|预计|假设|如果|猜测|也许|应该|尚未|未验证|\b(?:may|might|plan|will|could|would|if|should|guess|expect)\b"
    ).unwrap()
    });
    text.split_inclusive(['。', '！', '？', '!', '?', '\n'])
        .map(str::trim)
        .find(|sentence| {
            (6..=240).contains(&len(sentence))
                && sentence.ends_with(['。', '.', '！', '!'])
                && !UNCERTAIN.is_match(sentence)
                && MEASURED.is_match(sentence)
        })
}

pub(crate) fn synthesize(input: &V) -> V {
    let sources = input["sources"].as_array().unwrap();
    let mut groups = Vec::new();
    for row in sources.iter().filter(|row| row["fresh"] == true) {
        let text = s(row, "text").trim();
        let conditions = s(row, "conditions");
        if len(conditions) > 300 {
            continue;
        }
        // An old proposition alone is never a measurement. Don't cite the
        // first 240 characters of a passage when the result is further down.
        let Some(excerpt) = observation(text) else {
            continue;
        };
        // Without a live model, an earlier proposition cannot be verified
        // even if its entire source is a single observed result.
        let statement = excerpt;
        let mut citations = vec![
            json!({"index":row["index"],"stance":"support","excerpt":excerpt,
                "resultQuote":excerpt,"verdict":"supported","reason":"演示整理仅摘录原文，未进行语义判断。"}),
        ];
        for prior in sources.iter().filter(|r| r["fresh"] != true) {
            let Some(hint) = prior["existing"].as_array().and_then(|hints| {
                hints
                    .iter()
                    .find(|h| h["statement"] == statement && h["conditions"] == conditions)
            }) else {
                continue;
            };
            let Some(quote) = field(prior, "text", 2, 240) else {
                continue;
            };
            citations.push(json!({"index":prior["index"],"stance":hint["stance"],
                "excerpt":quote,"resultQuote":quote,"verdict":if hint["stance"]=="support" {"supported"} else {"refuted"},"reason":"演示整理沿用这段原文对同一命题的已有判断。"}));
            if citations.len() == MAX_EVIDENCE {
                break;
            }
        }
        groups.push(json!({"statement":statement,"conditions":conditions,"evidence":citations}));
    }
    json!({"groups":groups})
}
