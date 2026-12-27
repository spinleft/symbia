use super::*;
use std::collections::BTreeSet;
mod quality;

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
    let start = int(job, "body_start") as usize;
    // Existing jobs may resume inside the old title or conditions section.
    let offset = offset.clamp(start, start + body.len());
    let text = body
        .get(offset - start..)
        .ok_or_else(Problem::unavailable)?;
    let conditions = compact(s(job, "source_conditions"), 2000);
    let payload = |piece: &str| {
        json!({"index":1,"offset":offset,"text":piece,
        "title":job["title"],"sourceConditions":conditions,
        "kind":job["kind"],"version":job["version"],"authorCorrection":job["correction"]})
    };
    let bounds: Vec<_> = text.char_indices().map(|(i, _)| i).take(13000).collect();
    // Allow for the extra summary schema, escaping and
    // provider options within the same input and billing ceiling.
    let fits_piece = |piece: &str| {
        let data = payload(piece);
        if job["strategy"] == 2 {
            meter::fits_post("extract", &data) && meter::fits_post("review", &data)
        } else {
            fits("extract", &data)
        }
    };
    let mut low = 0;
    let mut high = bounds.len();
    while low < high {
        let mid = (low + high) / 2;
        if fits_piece(&text[..bounds[mid]]) {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    if low == bounds.len() && text.len() <= 13000 && fits_piece(text) {
        return Ok((payload(text), None));
    }
    check(low > 1, 422, "Correction exceeds extraction window")?;
    let end = bounds[low - 1];
    let next = bounds[low.saturating_sub(41).max(1)];
    Ok((payload(&text[..end]), Some((offset + next) as i32)))
}

// Preserve punctuation for verbatim excerpts and do not split decimal numbers.
fn sentences(text: &str) -> impl Iterator<Item = &str> {
    text.match_indices(['\n', '。', '.', '？', '?', '！', '!'])
        .map(|(i, mark)| (i + mark.len(), mark))
        .filter(|(end, mark)| *mark != "." || text[*end..].starts_with(char::is_whitespace))
        .map(|(end, _)| end)
        .chain(std::iter::once(text.len()))
        .scan(0, |start, end| {
            let part = text[*start..end].trim();
            *start = end;
            Some(part)
        })
        .filter(|part| !part.is_empty())
}

mod offline;
pub(super) use offline::demo;

// Missing or unusable propositions never invalidate an otherwise good source.
// The graph can retain an observation without promoting it to a knowledge card.
fn proposition<'a>(kind: &str, point: &'a V) -> Option<&'a str> {
    let text = s(point, "proposition").trim();
    (matches!(kind, "method" | "observation" | "report")
        && valid(text, 240)
        && !text.contains(['\n', '\r']))
    .then_some(text)
}

#[test]
fn only_declarative_public_points_can_supply_propositions() {
    let mut point = json!({"proposition":"同一配方也能烤出颜色不同的面包。"});
    assert!(proposition("observation", &point).is_some());
    for kind in ["question", "hypothesis", "plan"] {
        assert!(proposition(kind, &point).is_none());
    }
    for value in ["", "   ", "a\nb"] {
        point["proposition"] = json!(value);
        assert!(proposition("method", &point).is_none());
    }
}

// ICU sometimes splits the same Chinese verb or noun differently in two
// sentences. These bounded overlapping pairs supplement (not replace) words.
fn phrase_keys(text: &str) -> BTreeSet<String> {
    let mut keys = BTreeSet::new();
    let useful = |c: char| ('\u{3400}'..='\u{9fff}').contains(&c);
    for (a, b) in text.chars().zip(text.chars().skip(1)) {
        if useful(a) && useful(b) {
            keys.insert(String::from_iter([a, b]));
            if keys.len() == 32 {
                break;
            }
        }
    }
    keys
}

#[test]
fn different_word_boundaries_can_retrieve_the_same_decision() {
    let left = phrase_keys("我删掉了很多只写着“也谈到这件事”的链接。");
    let right = phrase_keys("试过删掉说不清理由的链接。");
    assert!(left.intersection(&right).any(|s| s == "删掉"));
    assert!(left.intersection(&right).any(|s| s == "链接"));
    assert!(!phrase_keys("链，接").contains("链接"));
}

fn keys(point: &V) -> BTreeSet<(String, String)> {
    let mut keys = BTreeSet::new();
    // Binary sparse vector over normalized, model-supplied concepts.
    // Keep dimensions bounded and independent of the evidence's polarity.
    let facets = array(&point["facets"])
        .iter()
        .take(6)
        .filter_map(V::as_str)
        .filter(|phrase| valid(phrase, 60))
        .flat_map(|phrase| phrase.split(|c: char| !c.is_ascii_alphabetic()))
        .filter(|word| (3..=32).contains(&word.len()))
        .map(str::to_ascii_lowercase)
        .collect::<BTreeSet<_>>();
    for facet in facets.into_iter().take(12) {
        keys.insert(("semantic".into(), facet));
    }
    for term in symbia_postgres::terms(s(point, "excerpt")) {
        keys.insert(("word".into(), term));
    }
    for term in phrase_keys(s(point, "excerpt")) {
        keys.insert(("zh_pair".into(), term));
    }
    for mention in array(&point["concepts"]) {
        keys.insert(("concept".into(), s(mention, "label").to_lowercase()));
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
    let post_analysis = job["strategy"] == 2 && job["kind"] == "item" && !job["edit"].is_object();
    if post_analysis {
        check(
            valid(s(output, "summary"), 800),
            502,
            "Invalid post summary",
        )?;
    }
    let terms = if post_analysis {
        quality::glossary(s(payload, "text"), output)
    } else {
        Vec::new()
    };
    let mut points = array(&output["points"]).to_vec();
    if job["edit"].is_object() {
        // Only the author's text may replace a corrected interpretation.
        points.truncate(1);
        if points.is_empty() || points[0].is_null() {
            points.clear();
            points.push(json!({"kind":job["edit"]["kind"],"concepts":[]}));
        }
        let point = &mut points[0];
        check(point.is_object(), 502, "Invalid reassessment")?;
        point["excerpt"] = job["edit"]["excerpt"].clone();
        point["body"] = job["edit"]["body"].clone();
    }
    let mut labels = BTreeSet::new();
    let mut definitions = BTreeSet::new();
    let mut statements = BTreeSet::new();
    for mut candidate in points {
        // Semantic omissions are successful, including for a provider that
        // returns the former question/plan types despite the new schema.
        let point = &candidate;
        if job["kind"] == "question" || matches!(s(point, "kind"), "question" | "plan") {
            continue;
        }
        if post_analysis && point["verdict"] != "supported" {
            continue;
        }
        let quote = s(point, "excerpt");
        let body = s(point, "body");
        check(
            exact(quote, s(payload, "text"))
                && valid(body, if job["edit"].is_object() { 6000 } else { 700 })
                && matches!(
                    s(point, "kind"),
                    "observation" | "hypothesis" | "method" | "report"
                )
                && s(point, "conditions").chars().count() <= 400
                && array(&point["concepts"]).len() <= 8
                && !point.to_string().contains("\\u0000"),
            502,
            "Invalid public point",
        )?;
        let index = s(payload, "text")
            .find(quote)
            .ok_or_else(Problem::unavailable)?;
        if post_analysis {
            if !quality::finding(point)
                || !statements.insert(s(point, "proposition").trim().to_lowercase())
            {
                continue;
            }
            // A graph mention must occur in this claim's own evidence.
            // All other terms remain available to the reader independently.
            candidate["concepts"] = V::Array(
                terms
                    .iter()
                    .filter(|term| quote.contains(s(term, "label")))
                    .cloned()
                    .collect(),
            );
        }
        candidate["concepts"] = quality::concepts(&candidate);
        if let Some(concepts) = candidate["concepts"].as_array_mut() {
            concepts.retain(|mention| {
                let label = s(mention, "label").to_lowercase();
                let description = s(mention, "description").to_lowercase();
                labels.len() < 3
                    && !labels.contains(&label)
                    && definitions.insert(description)
                    && labels.insert(label)
            });
        }
        candidate["proposition"] =
            if job["edit"].is_object() || (!post_analysis && !quality::finding(&candidate)) {
                V::Null
            } else {
                json!(proposition(s(&candidate, "kind"), &candidate))
            };
        let point = &candidate;
        let position = int(payload, "offset") + index as i32;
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
            "INSERT INTO claims(id,source_ref,generation,body,excerpt,kind,conditions,inference_debit)
            VALUES($1,$2,$3,$4,$5,$6,$7,(SELECT debit FROM graph_jobs WHERE id=$8))",
            &claim,
            source,
            gen_id,
            body,
            s(point, "excerpt"),
            s(point, "kind"),
            s(point, "conditions"),
            s(job, "id")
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
        for mention in array(&point["concepts"]) {
            let label = s(mention, "label");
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
                s(mention, "description")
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
        if job["kind"] == "item" {
            // A question may have been answered before extraction completed.
            run!(
                db,
                "INSERT INTO graph_jobs(source_ref,generation,stage,claim,strategy)
                SELECT $1,$2,'extra',$3,$4 WHERE EXISTS(SELECT 1 FROM public_answers a
                JOIN questions q ON q.id=a.question JOIN items i ON i.id=q.item AND i.version=a.version
                WHERE i.id=$5 AND i.status='published'
                AND a.status IN ('running','published'))
                ON CONFLICT DO NOTHING",
                source,
                gen_id,
                &claim,
                int(job, "strategy"),
                s(job,"item")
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
        summaries.push(compact(body, 160));
    }
    if let Some(offset) = next {
        run!(db,"INSERT INTO graph_jobs(source_ref,generation,stage,part,strategy,input_key,first_at)
                 SELECT source_ref,generation,stage,$2,strategy,input_key,first_at FROM graph_jobs WHERE id=$1
                 ON CONFLICT DO NOTHING",s(job,"id"),offset);
    }
    if let Some(item) = job["item"]
        .as_str()
        .filter(|_| post_analysis || !summaries.is_empty())
    {
        run!(
            db,
            "SELECT pg_advisory_xact_lock(hashtext('symbia.progress'),hashtext($1))",
            item
        );
        let mut sources = json!([{"sourceRef":job["source_ref"],"generation":job["generation"],"id":job["source_id"],
            "version":job["version"],"kind":job["kind"],"excerpt":compact(s(payload,"text"),200)}]);
        if post_analysis {
            sources[0]["terms"] = V::Array(terms);
        }
        run!(db,"INSERT INTO progress_revisions(item,version,item_version,event,summary,conditions,question,sources)
            SELECT i.id,coalesce((SELECT max(version) FROM progress_revisions WHERE item=i.id),0)+1,
                i.version,$2,$3,'','',$4 FROM items i WHERE i.id=$1
                AND i.status='published' ON CONFLICT DO NOTHING",
            item,s(job,"id"),if post_analysis {s(output,"summary").trim().to_owned()} else {summaries.join(" · ")},sources);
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
        assert_eq!(kinds, ["observation", "hypothesis", "method"]);
        let explicit = demo(&json!({"kind":"question","text":"Explain the second measurement"}));
        assert_eq!(explicit["points"], json!([]));
        assert_eq!(
            demo(
                &json!({"kind":"item","text":"你好！欢迎你。今天温度多高？怎么测量？我计划明天再测。降温后电阻降低。"})
            )["points"][0]["body"],
            "降温后电阻降低。"
        );
    }

    #[test]
    fn only_the_revision_body_is_quotable() {
        let title = "怎样测量？";
        let body = "传感器读数为零。";
        let start = title.len() + 1;
        let job = json!({"part":0,"title":title, "body":body,"body_start":start,"source_conditions":"同一设备"});
        let (payload, next) = fragment(&job).unwrap();
        assert_eq!(payload["text"], body);
        assert_eq!(payload["offset"], start);
        assert_eq!(payload["title"], title);
        assert_eq!(payload["sourceConditions"], "同一设备");
        assert_eq!(next, None);
    }

    #[test]
    fn demo_extracts_measurements_and_explicit_definitions() {
        let mixed = demo(
            &json!({"kind":"item","text":"Pressure rose by 2.5 Pa. Why? 采样间隔是指相邻读数的时间差。"}),
        );
        assert_eq!(array(&mixed["points"]).len(), 2);
        assert_eq!(mixed["points"][0]["excerpt"], "Pressure rose by 2.5 Pa.");
        assert_eq!(
            quality::concepts(&mixed["points"][1]),
            json!([{"label":"采样间隔","description":"相邻读数的时间差。"}])
        );
    }

    #[test]
    fn only_contextual_concepts_survive_including_in_retrieval_features() {
        let mention = |label: &str| json!({"label":label,"description":"改变相邻读数间的等待时间，用来比较短峰检出率。"});
        let mut point = json!({"excerpt":"我们最近在测试采样间隔对短峰检出率的影响。","body":"比较不同采样间隔下的检出率。",
            "concepts":[mention("时间"),mention("采样间隔"),
            mention("采样间隔"),{"label":"短峰","description":"短峰"},{"label":"检出率","description":""}]});
        point["concepts"] = quality::concepts(&point);
        assert_eq!(point["concepts"], json!([mention("采样间隔")]));
        let concepts: Vec<_> = keys(&point)
            .into_iter()
            .filter(|(kind, _)| kind == "concept")
            .collect();
        assert_eq!(concepts, [("concept".into(), "采样间隔".into())]);
        assert_eq!(
            meter::MODEL["extract"]["properties"]["points"]["items"]["properties"]["kind"]["enum"],
            json!(["observation", "hypothesis", "method", "report"])
        );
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
