use super::*;
use std::collections::BTreeSet;

// part is a UTF-8 byte offset in the immutable public revision. Measure the
// actual nested JSON envelope (including escaping and schema), not characters.
pub(super) fn fragment(job: &V) -> Result<(V, Option<i32>)> {
    let offset = int(job, "part") as usize;
    if job["edit"].is_object() {
        let edit = &job["edit"];
        return Ok((
            json!({"index":1,"offset":offset,"text":edit["excerpt"],
             "kind":job["kind"],"version":job["version"],"authorCorrection":edit["body"]}),
            None,
        ));
    }
    let body = s(job, "body");
    let text = body.get(offset..).ok_or_else(Problem::unavailable)?;
    let payload = |piece: &str| {
        json!({"index":1,"offset":offset,"text":piece,
        "kind":job["kind"],"version":job["version"],"authorCorrection":job["correction"]})
    };
    let bounds: Vec<_> = text.char_indices().map(|(i, _)| i).take(13000).collect();
    let mut low = 0;
    let mut high = bounds.len();
    while low < high {
        let mid = (low + high) / 2;
        if fits("extract", &payload(&text[..bounds[mid]])) {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    if low == bounds.len() && text.len() <= 13000 && fits("extract", &payload(text)) {
        return Ok((payload(text), None));
    }
    check(low > 1, 422, "Correction exceeds extraction window")?;
    let end = bounds[low - 1];
    let next = bounds[low.saturating_sub(41).max(1)];
    Ok((payload(&text[..end]), Some((offset + next) as i32)))
}

pub(super) fn demo(input: &V) -> V {
    let text = s(input, "text").trim();
    let mut points = Vec::new();
    for line in text
        .split_inclusive(['\n', '。', '？', '?', '！', '!'])
        .filter(|x| !x.trim().is_empty())
        .take(4)
    {
        let excerpt = line.trim().chars().take(180).collect::<String>();
        let terms = symbia_postgres::terms(&excerpt);
        let concepts: Vec<_> = terms
            .iter()
            .filter(|v| excerpt.contains(*v))
            .take(3)
            .collect();
        let lower = excerpt.to_lowercase();
        let kind = if input["kind"] == "question" || excerpt.contains(['?', '？']) {
            "question"
        } else if ["假设", "可能", "推测", "hypothesis", "might "]
            .iter()
            .any(|w| lower.contains(w))
        {
            "hypothesis"
        } else if ["方法", "步骤", "method", "procedure"]
            .iter()
            .any(|w| lower.contains(w))
        {
            "method"
        } else if ["计划", "准备", "plan to"]
            .iter()
            .any(|w| lower.contains(w))
        {
            "plan"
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
        points.push(
            json!({"excerpt":excerpt,"body":excerpt,"kind":kind,"conditions":"",
            "concepts":concepts,"method":if sequential{"adaptive sequential design"}else{""},
            "constraint":if limited{"limited trials"}else{""},"goal":"","outcome":""}),
        );
    }
    json!({"points":points})
}

fn keys(point: &V) -> BTreeSet<(String, String)> {
    let mut keys = BTreeSet::new();
    for term in symbia_postgres::terms(s(point, "excerpt")) {
        keys.insert(("word".into(), term));
    }
    for mention in array(&point["concepts"]) {
        if let Some(label) = mention.as_str() {
            keys.insert(("concept".into(), label.trim().to_lowercase()));
        }
    }
    for key in ["method", "goal", "constraint", "outcome", "conditions"] {
        let phrase = compact(s(point, key), 140).to_lowercase();
        if !phrase.is_empty() {
            keys.insert((key.to_owned(), phrase.clone()));
            for term in symbia_postgres::terms(&phrase).into_iter().take(5) {
                keys.insert((key.to_owned(), term));
            }
        }
    }
    keys.retain(|(_, term)| valid(term, 140));
    keys
}

pub(super) async fn publish(
    db: &mut Db,
    job: &V,
    payload: &V,
    output: &V,
    next: Option<i32>,
) -> Result<()> {
    check(
        output["points"].is_array() && array(&output["points"]).len() <= 4,
        502,
        "Invalid points",
    )?;
    let mut summaries = vec![];
    let mut questions = vec![];
    let mut reassessed = vec![];
    let points = if job["edit"].is_object() {
        // Exactly one replacement for this correction. The model may add
        // search features, but the author's interpretation remains binding.
        let mut point = output["points"][0].clone();
        if point.is_null() {
            point = json!({"kind":job["edit"]["kind"],"concepts":[]});
        }
        check(point.is_object(), 502, "Invalid reassessment")?;
        point["excerpt"] = job["edit"]["excerpt"].clone();
        point["body"] = job["edit"]["body"].clone();
        reassessed.push(point);
        &reassessed[..]
    } else {
        array(&output["points"])
    };
    for point in points {
        let quote = s(point, "excerpt");
        let kind = if job["kind"] == "question" {
            "question"
        } else {
            s(point, "kind")
        };
        check(
            exact(quote, s(payload, "text"))
                && valid(
                    s(point, "body"),
                    if job["edit"].is_object() { 6000 } else { 700 },
                )
                && matches!(
                    kind,
                    "observation" | "plan" | "question" | "hypothesis" | "method" | "report"
                )
                && s(point, "conditions").chars().count() <= 400
                && array(&point["concepts"]).len() <= 8
                && !point.to_string().contains("\\u0000"),
            502,
            "Invalid public point",
        )?;
        let position = int(job, "part") + s(payload, "text").find(quote).unwrap() as i32;
        let source = s(job, "source_ref");
        let gen_id = int(job, "generation");
        if run!(
            db,
            "SELECT claim FROM search_fragments WHERE source_ref=$1 AND generation=$2 AND position=$3 AND strategy=$4",
            source,
            gen_id,
            position,
            int(job, "strategy")
        ) != 0
        {
            continue;
        }
        let claim = id();
        // A correction applies to the original span, even when the model
        // changes the excerpt or a new claim id is assigned on re-extraction.
        let body = s(point, "body");
        run!(
            db,
            "INSERT INTO claims(id,source_ref,generation,body,excerpt,kind,conditions)
            VALUES($1,$2,$3,$4,$5,$6,$7)",
            &claim,
            source,
            gen_id,
            body,
            quote,
            kind,
            s(point, "conditions")
        );
        run!(
            db,
            "INSERT INTO search_fragments(claim,source_ref,generation,position,strategy,features)
            VALUES($1,$2,$3,$4,$5,$6::jsonb||jsonb_build_object('correction',$7::text))",
            &claim,
            source,
            gen_id,
            position,
            int(job, "strategy"),
            point,
            s(&job["edit"], "body")
        );
        let mut labels = BTreeSet::new();
        for mention in array(&point["concepts"]) {
            let label = mention.as_str().unwrap_or("").trim();
            check(
                valid(label, 90) && quote.contains(label),
                502,
                "Unquoted concept",
            )?;
            if !labels.insert(label.to_lowercase()) {
                continue;
            }
            if run!(db,"INSERT INTO mentions(claim,concept,label,locked)
                SELECT $1,m.concept,m.label,true FROM mentions m JOIN search_fragments f ON f.claim=m.claim
                WHERE f.source_ref=$2 AND f.generation<$3 AND m.label=$4 AND m.locked
                ORDER BY f.generation DESC LIMIT 1 ON CONFLICT DO NOTHING",
                &claim,source,gen_id,label)>0{continue;}
            let concept = id();
            run!(
                db,
                "INSERT INTO concepts(id,name,description) VALUES($1,$2,$3)",
                &concept,
                label,
                body
            );
            run!(
                db,
                "INSERT INTO mentions(claim,concept,label) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
                &claim,
                &concept,
                label
            );
        }
        let (channels, terms): (Vec<_>, Vec<_>) = keys(point).into_iter().unzip();
        run!(
            db,
            "INSERT INTO fragment_features(claim,channel,feature)
            SELECT $1,* FROM unnest($2::text[],$3::text[])",
            &claim,
            channels,
            terms
        );
        run!(
            db,
            "INSERT INTO graph_jobs(source_ref,generation,stage,claim,strategy)
            VALUES($1,$2,'first',$3,$4) ON CONFLICT DO NOTHING",
            source,
            gen_id,
            &claim,
            int(job, "strategy")
        );
        if matches!(s(job, "kind"), "item" | "question") {
            // A question may have been answered before extraction completed.
            run!(
                db,
                "INSERT INTO graph_jobs(source_ref,generation,stage,claim,strategy)
                SELECT $1,$2,'extra',$3,$4 WHERE EXISTS(SELECT 1 FROM public_answers a
                JOIN questions q ON q.id=a.question JOIN items i ON i.id=q.item AND i.version=a.version
                WHERE i.id=$5 AND i.status='published' AND ($6='item' OR q.id=$7)
                AND a.status IN ('running','published'))
                ON CONFLICT DO NOTHING",
                source,
                gen_id,
                &claim,
                int(job, "strategy"),
                s(job,"item"),s(job,"kind"),s(job, "source_id")
            );
        }
        // A later match wakes a bounded window of old, unpaired claims, even
        // when the original author has not returned to request a new answer.
        run!(
            db,
            "WITH matches AS (
            SELECT x.claim FROM fragment_features f CROSS JOIN LATERAL (
                SELECT z.channel,z.feature,z.claim FROM fragment_features z
                WHERE (z.channel,z.feature)>=(f.channel,f.feature)
                ORDER BY z.channel,z.feature,z.indexed_at DESC,z.claim LIMIT 50
            ) x WHERE f.claim=$1 AND (x.channel,x.feature)=(f.channel,f.feature)
        ), wake AS (
            SELECT j.id FROM graph_jobs j WHERE j.claim IN (SELECT claim FROM matches)
            AND j.source_ref<>$2 AND j.status='no_candidate'
            ORDER BY j.first_at LIMIT 10 FOR UPDATE SKIP LOCKED
        ) UPDATE graph_jobs SET status='pending',run_at=now() WHERE id IN (SELECT id FROM wake)",
            &claim,
            source
        );
        if kind == "question" {
            questions.push(compact(body, 160));
        } else {
            summaries.push(compact(body, 160));
        }
    }
    if let Some(offset) = next {
        run!(db,"INSERT INTO graph_jobs(source_ref,generation,stage,part,strategy,input_key,first_at)
                 SELECT source_ref,generation,stage,$2,strategy,input_key,first_at FROM graph_jobs WHERE id=$1
                 ON CONFLICT DO NOTHING",s(job,"id"),offset);
    }
    if let Some(item) = job["item"]
        .as_str()
        .filter(|_| !summaries.is_empty() || !questions.is_empty())
    {
        run!(
            db,
            "SELECT pg_advisory_xact_lock(hashtext('symbia.progress'),hashtext($1))",
            item
        );
        let sources = json!([{"sourceRef":job["source_ref"],"generation":job["generation"],"id":job["source_id"],
            "version":job["version"],"kind":job["kind"],"excerpt":compact(s(payload,"text"),200)}]);
        run!(db,"INSERT INTO progress_revisions(item,version,item_version,event,summary,conditions,question,sources)
            SELECT i.id,coalesce((SELECT max(version) FROM progress_revisions WHERE item=i.id),0)+1,
                i.version,$2,$3,'',$5,$4 FROM items i WHERE i.id=$1
                AND i.status='published' ON CONFLICT DO NOTHING",
            item,s(job,"id"),summaries.join(" · "),sources,questions.join(" · "));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_single_entry_can_contain_multiple_kinds() {
        let points = demo(
            &json!({"kind":"item","text":"一次读数为零。假设采样间隔过长。方法是重复采样。多久测一次？"}),
        );
        let kinds: Vec<_> = array(&points["points"])
            .iter()
            .map(|p| s(p, "kind"))
            .collect();
        assert_eq!(kinds, ["observation", "hypothesis", "method", "question"]);
        let explicit = demo(&json!({"kind":"question","text":"Explain the second measurement"}));
        assert_eq!(explicit["points"][0]["kind"], "question");
    }
    #[test]
    fn utf8_tail_and_escaped_payload() {
        let body = format!("{}最后一段", "中文\\\"\n".repeat(4300));
        let mut job = json!({"body":body,"part":0});
        let mut parts = 0;
        loop {
            let (payload, next) = fragment(&job).unwrap();
            assert!(fits("extract", &payload));
            parts += 1;
            if let Some(offset) = next {
                assert!(offset > int(&job, "part"));
                job["part"] = json!(offset);
            } else {
                assert!(s(&payload, "text").ends_with("最后一段"));
                break;
            }
        }
        assert!(parts > 1);
    }
}
