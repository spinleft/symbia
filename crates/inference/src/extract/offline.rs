//! Fixtures for the explicitly offline demo provider only.
//! Neither real extraction nor review classifies source text with these rules.
use super::*;

pub(crate) fn demo(input: &V) -> V {
    if input["kind"] == "question" {
        return json!({"points":[]});
    }
    let text = s(input, "text").trim();
    let practice = (input["kind"] == "practice")
        .then(|| serde_json::from_str::<V>(text).ok())
        .flatten();
    let text = if let Some(entry) = &practice {
        s(entry, "summary")
    } else if input["kind"] == "evidence" {
        text.split_once('\n').map_or(text, |(_, body)| body)
    } else {
        text
    };
    // The offline demo has no semantic model. Use explicit signals rather
    // than turning every sentence and every search token into a graph node.
    static SIGNAL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?ix)\d|读数|测得|实测|测量|检出|漏检|漏掉|采样|失败|升高|降低|减少|增加|",
            r"假设|可能|推测|方法|步骤|是指|定义为|试验|结果|",
            r"\b(?:\w+ed|use|apply|repeat|change|rose|fell|means|hypothesis|might|method|procedure)\b"
        )).unwrap()
    });
    let mut points = Vec::new();
    for line in sentences(text)
        .filter(|x| !x.contains(['?', '？']) && SIGNAL.is_match(x) && s(input, "text").contains(x))
        .take(4)
    {
        let excerpt = line.trim().chars().take(180).collect::<String>();
        let lower = excerpt.to_lowercase();
        let kind = if ["假设", "可能", "推测", "hypothesis", "might "]
            .iter()
            .any(|w| lower.contains(w))
        {
            "hypothesis"
        } else if ["方法", "步骤", "method", "procedure"]
            .iter()
            .any(|w| lower.contains(w))
        {
            "method"
        } else if input["kind"] == "practice" || input["kind"] == "evidence" {
            "report"
        } else {
            "observation"
        };
        let limited = ["有限", "次数", "limited", "few trials"]
            .iter()
            .any(|x| excerpt.contains(x));
        let sequential = ["逐次", "下一次", "下一组", "sequential", "adaptive"]
            .iter()
            .any(|x| excerpt.contains(x));
        let concepts = ["是指", "定义为", " means "]
            .iter()
            .find_map(|sep| {
                let (label, description) = excerpt.split_once(sep)?;
                Some(json!([{"label":label.trim(), "description":description.trim()}]))
            })
            .unwrap_or_else(|| json!([]));
        points.push(
            json!({"excerpt":excerpt,"body":excerpt,"kind":kind,"conditions":"",
            "concepts":concepts,"method":if sequential{"adaptive sequential design"}else{""},
            "constraint":if limited{"limited trials"}else{""},"goal":"","outcome":""}),
        );
    }
    json!({"points":points})
}
