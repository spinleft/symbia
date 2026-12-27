use super::*;
use model::{Charge, Run};
use symbia_domain::sensitive;
use symbia_postgres as pg;
use unicode_normalization::UnicodeNormalization;

const HISTORY_MESSAGES: usize = 6;
const HISTORY_LENGTH: usize = 1200;

// History is sent by the client for this request only. Never turn a model
// answer into a user instruction or a query for the private library.
fn history(d: &V) -> Result<Vec<V>> {
    let Some(raw) = d.get("history") else {
        return Ok(vec![]);
    };
    let rows = raw.as_array().ok_or_else(Problem::invalid)?;
    check(
        rows.len() <= 20
            && rows.len().is_multiple_of(2)
            && rows.iter().enumerate().all(|(i, row)| {
                let text = s(row, "content");
                row["role"] == if i % 2 == 0 { "user" } else { "assistant" }
                    && !text.trim().is_empty()
                    && !text.contains('\0')
                    && len(text) <= 6000
            }),
        400,
        "Invalid conversation history",
    )?;
    if d.get("taskId").is_some() {
        return Ok(vec![]);
    }
    rows[rows.len().saturating_sub(HISTORY_MESSAGES)..]
        .iter()
        .map(|v| {
            let text = clip(s(v, "content"), HISTORY_LENGTH);
            check(!text.trim().is_empty(), 400, "Invalid conversation history")?;
            Ok(json!({"role":v["role"],"content":text}))
        })
        .collect()
}

struct Context {
    items: Vec<V>,
    reports: Vec<V>,
    notes: Vec<V>,
    claim: V,
    answer: V,
    input: V,
    no_sharing: bool,
}
async fn collect(pool: &PgPool, u: &str, d: &V) -> Result<Context> {
    let history = history(d)?;
    let (task, item, answer) = (d.get("taskId"), d.get("itemId"), d.get("answerId"));
    let private = d["useExperiences"] == true;
    check(
        !(task.is_some() && (item.is_some() || private)
            || answer.is_some() && item.is_none()
            || private && d["temporary"] == true),
        400,
        "Incompatible context",
    )?;
    let mut claim = V::Null;
    let mut items = vec![];
    let mut reports = vec![];
    let mut notes = vec![];
    let mut input = json!({});
    let empty = HashMap::new();
    let message = if let Some(task) = task {
        let mut db = pool.acquire().await?;
        claim = one!(
            db,
            "SELECT id,title,item,claim_revision FROM tasks WHERE id=$1 AND owner=$2 AND status='claimed'",
            task.as_str(),
            u
        );
        check(!claim.is_null(), 403, "Claim this task first")?;
        input["task"] = json!(clip(s(&claim, "title"), 1000));
        s(&claim, "title")
    } else {
        s(d, "message")
    };
    let focus = item.and_then(V::as_str).or_else(|| claim["item"].as_str());
    if let Some(id) = focus {
        let detail = pg::query(pool, &format!("/items/{id}"), &empty).await?;
        items.push(detail["item"].clone());
        if task.is_some() {
            let ids = list(&detail["links"])
                .into_iter()
                .filter(|l| l["purpose"] == "evidence" && l["status"] == "current")
                .take(5)
                .map(|l| s(&l, "target").to_owned())
                .collect::<Vec<_>>();
            if !ids.is_empty() {
                items.extend(pg::items(&mut *pool.acquire().await?, Some(&ids)).await?);
            }
        }
        reports = list(&detail["practices"]);
    }
    let query = clip(
        if focus.is_some() {
            s(&items[0], "title")
        } else {
            message
        },
        240,
    );
    let search =
        json!({"query":query,"conditions":if item.is_some(){clip(message,240)}else{String::new()}});
    if task.is_none() {
        let mut hits = pg::query(pool, "/search", &HashMap::from([("q".into(), query)])).await?;
        // A short follow-up can omit the topic. Recheck public sources by
        // recent user questions, never by stale citations in past answers.
        if focus.is_none()
            && !history.is_empty()
            && hits["items"].as_array().is_some_and(Vec::is_empty)
        {
            let previous = history
                .iter()
                .step_by(2)
                .rev()
                .map(|row| clip(s(row, "content").trim(), 79))
                .collect::<Vec<_>>()
                .join(" ");
            hits = pg::query(pool, "/search", &HashMap::from([("q".into(), previous)])).await?;
        }
        for hit in list(&hits["items"]) {
            if Some(s(&hit, "id")) != focus {
                items.push(hit)
            }
            if items.len() == 6 {
                break;
            }
        }
        if focus.is_none() && !items.is_empty() {
            let detail = pg::query(pool, &format!("/items/{}", s(&items[0], "id")), &empty).await?;
            reports = list(&detail["practices"]);
        }
        for report in list(&pg::search_practices(pool, &search).await?["practices"]) {
            if !reports.iter().any(|r| r["id"] == report["id"]) {
                reports.push(report)
            }
        }
    }
    reports.truncate(6);
    let answer = if let Some(id) = answer.and_then(V::as_str) {
        let a = pg::query(pool, &format!("/public-answers/{id}"), &empty).await?["answer"].clone();
        check(
            a["itemId"] == d["itemId"],
            400,
            "Answer belongs to another question",
        )?;
        input["publicAnswer"] = json!({"text":a["answer"],"conditions":a["sources"][0]["conditions"],
            "references":list(&a["sources"]).iter().map(|r|&r["title"]).collect::<Vec<_>>()});
        a
    } else {
        V::Null
    };
    let mut db = pool.acquire().await?;
    if private {
        let records = symbia_app::personal::search(&mut db, u, &search, false).await?;
        notes = list(&records["experiences"]);
        // Only an explicitly authorized, versioned conversation may use a
        // previous question to look up notes. Re-read the owner's current
        // records instead of trusting any previous answer or record IDs.
        if notes.is_empty()
            && focus.is_none()
            && d.get("experienceRevision").is_some()
            && let Some([previous, _]) = history.last_chunk::<2>()
        {
            let query = clip(s(previous, "content").trim(), 240);
            let prior = json!({"query":query});
            let found = symbia_app::personal::search(&mut db, u, &prior, false).await?;
            notes = list(&found["experiences"]);
        }
        notes.truncate(3);
        if !notes.is_empty() {
            input["privateNotes"] = json!(notes.iter().map(note).collect::<Vec<_>>());
        }
    }
    let ids = items
        .iter()
        .map(|v| s(v, "id").to_owned())
        .collect::<Vec<_>>();
    let linked = reports
        .iter()
        .map(|v| s(v, "id").to_owned())
        .collect::<Vec<_>>();
    let evidence=rows!(db,"SELECT item,outcome,body,used_version,claim_id FROM evidence e WHERE item=ANY($1::text[])
        AND NOT EXISTS(SELECT FROM practice_links l WHERE l.evidence_id=e.id AND l.practice=ANY($2::text[]))
        ORDER BY created_at DESC LIMIT 20",ids,linked);
    let mut sources = vec![];
    for (index, row) in items.iter().enumerate() {
        let mut body = vec![format!("v{} {}", row["version"], s(row, "conditions"))];
        for e in evidence.iter().filter(|r| r["item"] == row["id"]) {
            let version = if e["used_version"].is_null() {
                "?".into()
            } else {
                e["used_version"].to_string()
            };
            body.push(format!(
                "v{version} {} {} {}",
                s(e, "claim_id"),
                s(e, "outcome"),
                clip(s(e, "body"), 180)
            ));
        }
        body.push(s(row, "body").into());
        sources.push(json!({"index":index+1,"title":clip(s(row,"title"),200),"body":clip(&body.join("\n"),1000),"hasCounterexample":evidence.iter().any(|e| e["item"]==row["id"] && matches!(s(e,"outcome"),"challenge"|"failure"))}));
    }
    input["message"] = json!(clip(message, 4000));
    input["history"] = V::Array(history);
    input["sources"] = V::Array(sources);
    input["practices"] = json!(
        reports
            .iter()
            .map(|r| json!({"entry":r["entry"],"source":r["source"],
        "links":list(&r["links"]).into_iter().take(4).collect::<Vec<_>>() }))
            .collect::<Vec<_>>()
    );
    let no_sharing = private || task.is_some() || item.is_some() || d["temporary"] == true;
    Ok(Context {
        items,
        reports,
        notes,
        answer,
        claim,
        input,
        no_sharing,
    })
}

fn note(r: &V) -> V {
    json!({"title":r["title"],"summary":r["summary"],"conditions":r["conditions"],"outcome":r["outcome"],"details":r["details"]})
}
impl Context {
    async fn verify(&self, db: &mut Db, u: &str) -> Result<V> {
        let user = owner(db, u).await?;
        agent(db, u).await?;
        let reports = self
            .reports
            .iter()
            .map(|r| s(r, "id").to_owned())
            .collect::<Vec<_>>();
        let active = rows!(
            db,
            "SELECT id FROM practices WHERE id=ANY($1) AND NOT withdrawn ORDER BY id FOR SHARE",
            &reports
        );
        check(active.len() == reports.len(), 409, "Practice withdrawn")?;
        let ids = self
            .items
            .iter()
            .map(|r| s(r, "id").to_owned())
            .collect::<Vec<_>>();
        let records = rows!(
            db,
            "SELECT id,version FROM items WHERE id=ANY($1) AND status NOT IN ('draft','withdrawn') ORDER BY id FOR SHARE",
            ids
        );
        check(
            self.items.iter().all(|r| {
                records
                    .iter()
                    .any(|v| r["id"] == v["id"] && r["version"] == v["version"])
            }),
            409,
            "Sources changed",
        )?;
        for n in &self.notes {
            check(run!(db,"SELECT id FROM experiences WHERE owner=$1 AND id=$2 AND
                jsonb_build_object('title',title,'summary',summary,'conditions',conditions,'outcome',outcome,'details',details)=$3::jsonb FOR SHARE",u,s(n,"id"),note(n))>0,
                409,"Private experience changed")?;
        }
        if !self.answer.is_null() {
            check(
                run!(
                    db,
                    "SELECT a.id FROM public_answers a JOIN visible_answers v ON v.id=a.id
                WHERE a.id=$1 AND a.status='published' FOR SHARE OF a",
                    s(&self.answer, "id")
                ) > 0,
                409,
                "Public answer changed",
            )?;
        }
        if !self.claim.is_null() {
            check(
                run!(
                    db,
                    "SELECT id FROM tasks WHERE id=$1 AND owner=$2 AND claim_revision=$3 AND status='claimed' FOR SHARE",
                    s(&self.claim, "id"),
                    u,
                    self.claim["claim_revision"].as_i64()
                ) > 0,
                409,
                "Task claim changed",
            )?;
        }
        Ok(user)
    }
}
fn sensitive_text(text: &str) -> bool {
    sensitive(&text.replace(['\n', '\r', '\t'], " "))
}
fn unsafe_note(v: &V, input: &V) -> bool {
    match v {
        V::String(field) => {
            sensitive_text(field)
                || field.contains(s(input, "message"))
                || input["history"].as_array().is_some_and(|rows| {
                    rows.iter()
                        .any(|row| field.contains(s(row, "content").trim()))
                })
        }
        V::Object(map) => map.values().any(|v| unsafe_note(v, input)),
        V::Array(values) => values.iter().any(|v| unsafe_note(v, input)),
        _ => false,
    }
}
fn review(d: &V, reply: &V) -> bool {
    static CHECK: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[#<>={}\[\]/\\|%_]|(?:\d[ .,-]*){4,}").unwrap());
    static CLEAN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{P}\s]").unwrap());
    let norm = |text: &str| {
        CLEAN
            .replace_all(&text.nfkc().collect::<String>(), "")
            .to_lowercase()
    };
    let draft = s(reply, "draft");
    let message = s(d, "message");
    reply["needsReview"] != false
        || len(message) > 500
        || !(6..=140).contains(&len(draft))
        || CHECK.is_match(draft)
        || !draft.ends_with(['?', '？'])
        || norm(draft) == norm(message)
        || sensitive(draft)
        || sensitive(message)
}

fn check_interactive_context(d: &V, owner: &str) -> Result<()> {
    check(
        owner == "alice"
            && d["temporary"] == true
            && d["useExperiences"] != true
            && d.get("history").is_none_or(|h| {
                h.as_array().is_some_and(|rows| {
                    rows.is_empty()
                        || (d["experienceRevision"].is_string()
                            && rows.len() <= HISTORY_MESSAGES
                            && rows.iter().all(|r| len(s(r, "content")) <= HISTORY_LENGTH))
                })
            })
            && ["taskId", "itemId", "answerId"]
                .iter()
                .all(|k| d.get(*k).is_none())
            && d["settingsVersion"].is_string()
            && d["model"].is_string(),
        403,
        "Local inference accepts only temporary manual requests",
    )
}

// A failure to write the optional summary must not throw away an already
// billed answer. The savepoint also rolls back any work queued by triggers.
async fn capture(db: &mut Db, u: &str, input: &V, mut raw: V) -> Result<&'static str> {
    // Only the caller can supply a policy revision, never the model.
    if let Some(fields) = raw.as_object_mut() {
        fields.remove("experienceRevision");
    }
    let Ok(note) = parse("/experiences/{id}/edit", &raw) else {
        return Ok("failed");
    };
    if safe_summary(&note).is_err() || unsafe_note(&note, input) {
        return Ok("skipped");
    }
    let mut savepoint = sqlx::Acquire::begin(&mut *db).await?;
    match symbia_app::personal::save_note(&mut savepoint, u, "", &note, "agent").await {
        Ok(saved) => {
            savepoint.commit().await?;
            Ok(if saved["duplicate"] == true {
                "duplicate"
            } else {
                "saved"
            })
        }
        Err(_) => {
            savepoint.rollback().await?;
            Ok("failed")
        }
    }
}

pub(super) async fn ask(pool: &PgPool, auth: &Auth, u: &str, request: &Action<'_>) -> Result<V> {
    let d = request.data;
    if auth.is_demo() && d["connectionId"] == symbia_identity::LOCAL_INTERACTIVE {
        // Check before collecting any context, including private experiences.
        check_interactive_context(d, u)?;
    }
    check(
        request.key.is_none_or(|s| (1..=180).contains(&len(s))),
        400,
        "Invalid request",
    )?;
    let mut context = collect(pool, u, d).await?;
    let mut tx = pool.begin().await?;
    let user = context.verify(&mut tx, u).await?;
    check(
        d.get("experienceRevision")
            .is_none_or(|v| v == &user["revision"]),
        409,
        "Privacy settings changed",
    )?;
    let connection =
        d["connectionId"]
            .as_str()
            .unwrap_or(if request.demo { "demo" } else { "openrouter" });
    let grant = auth
        .load_interactive(&mut tx, u, connection, true)
        .await?
        .ok_or_else(|| {
            Problem::new(
                409,
                "Personal model unavailable. Check your connection in settings.",
            )
        })?;
    check(
        d["settingsVersion"].as_str() == grant.settings_version.as_deref(),
        409,
        "Personal connection changed. Refresh and try again.",
    )?;
    let model = d["model"]
        .as_str()
        .unwrap_or(&grant.provider.models[0])
        .to_owned();
    check(
        grant.provider.models.contains(&model),
        400,
        "Unsupported model",
    )?;
    let purpose = "interactive";
    let debit = model::reserve(
        &mut tx,
        &grant,
        Charge {
            owner: u,
            purpose,
            model: &model,
            rule: None,
            key: request.key,
        },
    )
    .await?;
    tx.commit().await?;
    let run = Run {
        debit,
        grant,
        model,
        start: Instant::now(),
    };
    let continuing = context.input["history"]
        .as_array()
        .is_some_and(|v| !v.is_empty());
    // Preserve single-turn clients. Never upgrade an unversioned conversation
    // to automatic capture when the account's policy changes in another tab.
    let capture_enabled = !context.no_sharing
        && user["mode"] == "private"
        && (!continuing || d.get("experienceRevision").is_some());
    let summarize = capture_enabled
        && !sensitive_text(s(d, "message"))
        && !d["history"]
            .as_array()
            .is_some_and(|rows| rows.iter().any(|m| sensitive_text(s(m, "content"))));
    run.fit_history(&mut context.input, summarize);
    let mut reply = run
        .invoke(pool, &context.input, model::Task::Ask { summarize })
        .await?;
    let result: Result<()> = async {
        let mut tx = pool.begin().await?;
        let active = context.verify(&mut tx, u).await?;
        check(
            user["revision"] == active["revision"],
            409,
            "Privacy settings changed",
        )?;
        let current = auth.load_interactive(&mut tx, u, connection, true).await?;
        check(
            current.is_some_and(|c| {
                c.revision == run.grant.revision && c.settings_version == run.grant.settings_version
            }),
            409,
            "Personal model disconnected",
        )?;
        let review = context.no_sharing || continuing || review(d, &reply);
        let experience = reply.as_object_mut().unwrap().remove("experience");
        let capture = match experience {
            _ if !capture_enabled => "disabled",
            Some(raw) if summarize && !raw.is_null() => {
                capture(&mut tx, u, &context.input, raw).await?
            }
            _ => "skipped",
        };
        if context.no_sharing || continuing || sensitive(s(&reply, "draft")) {
            reply["draft"] = json!("")
        }
        reply["needsReview"] = json!(review);
        reply["privateCount"] = json!(context.notes.len());
        reply["practiceSources"] = json!(
            context
                .reports
                .iter()
                .map(|p| json!({"id":p["id"],"title":p["entry"]["title"]}))
                .collect::<Vec<_>>()
        );
        reply["sources"] = json!(context.items);
        reply["historyCount"] = json!(context.input["history"].as_array().unwrap().len());
        reply["experienceCapture"] = json!(capture);
        reply["experienceSaved"] = json!(matches!(capture, "saved" | "duplicate"));
        reply["experienceSaveFailed"] = json!(capture == "failed");
        // These are facts from the dispatched connection, never model output.
        reply["provider"] = json!(run.grant.provider.id);
        reply["model"] = json!(run.model);
        reply["mode"] = json!(if run.grant.provider.id == "demo" {
            "demo"
        } else {
            "live"
        });
        run.finish(&mut tx, "succeeded", None).await?;
        tx.commit().await?;
        Ok(())
    }
    .await;
    if let Err(e) = result {
        run.discard(pool, &e).await?;
        return Err(e);
    }
    Ok(reply)
}
pub(super) fn demo(input: &V, summarize: bool) -> V {
    let message = s(input, "message");
    let zh = Regex::new(r"\p{Han}").unwrap().is_match(message);
    let tr = |ch: &'static str, en: &'static str| if zh { ch } else { en };
    let first = &input["sources"][0];
    let mut answer = if first.is_null() {
        tr(
            "暂未找到直接相关的社区记录。",
            "There is no matching community evidence yet.",
        )
        .to_owned()
    } else {
        format!(
            "{} [1] · {}\n\n{}",
            tr("社区记录", "Community record"),
            clip(s(first, "title"), 100),
            clip(s(first, "body"), 260)
        )
    };
    if first["hasCounterexample"] == true {
        answer.push_str(tr(
            "\n\n相关内容收到过反例，请核对对应的知识点和实验条件。",
            "\n\nCheck counterexamples against the specific claim and test conditions.",
        ))
    }
    if let Some(text) = input["publicAnswer"]["text"].as_str() {
        answer.push_str(&format!(
            "\n\n{} · {}",
            tr("公开解答", "Public answer"),
            Regex::new(r"\[\d+\]").unwrap().replace_all(text, "")
        ));
    }
    for (name, rows) in [
        (
            tr("社区实践", "Community practice"),
            list(&input["practices"])
                .into_iter()
                .take(3)
                .map(|p| p["entry"].clone())
                .collect::<Vec<_>>(),
        ),
        (
            tr("我的经验", "Personal note"),
            list(&input["privateNotes"]),
        ),
    ] {
        for n in rows {
            let summary = clip(s(&n, "summary"), 170);
            let text = [s(&n, "conditions"), &summary]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(" — ");
            answer.push_str(&format!("\n\n{name} · {text}"));
        }
    }
    answer.push_str("\n\n");
    if !input["task"].is_null() {
        answer.push_str(tr("核验建议 · ", "Verification proposal · "))
    }
    answer.push_str(tr(
        "记录适用条件，找一组独立案例作对照，并记下不符合预期的结果。",
        "Record the conditions and compare an independent case. Include unexpected outcomes.",
    ));
    let mut result = json!({"answer":answer,"draft":"","needsReview":true});
    // A simulated model can only extract a note explicitly supplied for that purpose.
    if summarize
        && let Some((title, summary)) = message
            .strip_prefix("Note · ")
            .and_then(|text| text.split_once(" · "))
    {
        result["experience"] = json!({"title":clip(title,100),"summary":clip(summary,300),"conditions":"","outcome":"unverified"});
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_recent_complete_turns_are_sent_as_untrusted_history() {
        let rows = (0..4)
            .flat_map(|i| {
                [
                    json!({"role":"user","content":format!("Q{i}")}),
                    json!({"role":"assistant","content":format!("{}🍊","答".repeat(1199))}),
                ]
            })
            .collect::<Vec<_>>();
        let request = json!({"history":rows});
        let messages = history(&request).unwrap();
        assert_eq!(messages.len(), 6);
        assert_eq!(messages[0], rows[2]);
        assert_eq!(messages[4], rows[6]);
        assert_eq!(messages[5]["content"], "答".repeat(1199));
        assert!(
            history(&json!({"history":rows,"taskId":"task"}))
                .unwrap()
                .is_empty()
        );
        for invalid in [
            V::Null,
            json!([rows[0]]),
            json!([rows[1], rows[0]]),
            json!([rows[0], rows[0]]),
            json!([{"role":"system","content":"hello"},rows[1]]),
            json!([rows[0],{"role":"assistant","content":"\t "}]),
            json!([rows[0],{"role":"assistant","content":"a\0b"}]),
            json!([rows[0],{"role":"assistant","content":"🍊".repeat(3001)}]),
            json!(rows.iter().cycle().take(22).collect::<Vec<_>>()),
        ] {
            assert!(history(&json!({"history":invalid})).is_err());
        }
    }

    #[test]
    fn summaries_cannot_echo_history_or_add_sensitive_details() {
        let input = json!({"message":"New observation", "history":[
            {"role":"user","content":"First question"}, {"role":"assistant","content":"Prior answer"}
        ]});
        for text in [
            "New observation",
            "First question",
            "Prior answer",
            "https://example.org",
        ] {
            assert!(unsafe_note(
                &json!({"details":{"limitations":[text]}}),
                &input
            ));
        }
        assert!(!unsafe_note(&json!({"summary":"A shorter delay."}), &input));
    }

    #[test]
    fn interactive_guard_rejects_context_before_collecting_it() {
        let request = json!({"temporary":true,"history":[],"useExperiences":false,
            "settingsVersion":"pinned","model":"test-model","message":"用户手动提问"});
        assert!(check_interactive_context(&request, "alice").is_ok());
        assert!(check_interactive_context(&request, "bob").is_err());
        let mut next = request.clone();
        next["history"] =
            json!([{"role":"user","content":"hi"},{"role":"assistant","content":"hello"}]);
        assert!(check_interactive_context(&next, "alice").is_err());
        next["experienceRevision"] = json!("1");
        assert!(check_interactive_context(&next, "alice").is_ok());
        next["history"][1]["content"] = json!("🍊".repeat(601));
        assert!(check_interactive_context(&next, "alice").is_err());
        for (field, value) in [
            ("temporary", json!(false)),
            ("useExperiences", json!(true)),
            ("taskId", json!("a")),
            ("itemId", json!("a")),
            ("answerId", json!("a")),
            ("history", json!([{"role":"user","content":"history"}])),
            ("model", V::Null),
            ("settingsVersion", V::Null),
        ] {
            let mut invalid = request.clone();
            invalid[field] = value;
            assert!(check_interactive_context(&invalid, "alice").is_err());
        }
    }
}
