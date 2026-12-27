//! A single leased job under the owner's explicit automation grant. The caller
//! owns source selection, source revision checks and private result storage.
use super::*;
use model::{Charge, Run, Task};
use std::collections::HashSet;
#[cfg(test)]
mod gateway;
mod offline;
pub(super) use offline::synthesize as demo;

const MAX_SOURCES: usize = 24;
const MAX_GROUPS: usize = 12;
const MAX_EVIDENCE: usize = 12;
// Includes the second JSON encoding in the chat request. Allow room for the
// trusted instructions and schema within the managed model's 33,480 bytes.
const INPUT_BYTES: usize = 28_000;

fn project(sources: &[V]) -> Option<V> {
    if !(1..=MAX_SOURCES).contains(&sources.len()) {
        return None;
    }
    let mut indices = HashSet::new();
    let mut rows = Vec::with_capacity(sources.len());
    for (position, row) in sources.iter().enumerate() {
        let index = row["index"].as_u64()?;
        let text = row["text"].as_str()?;
        if !(1..=9_007_199_254_740_991).contains(&index)
            || !indices.insert(index)
            || text.trim().is_empty()
        {
            return None;
        }
        // Never forward account, object or author IDs alongside the passages.
        let mut source = json!({"index":index,"title":s(row,"title"),"text":text,
            "conditions":s(row,"conditions"),"fresh":row["fresh"]==true});
        if row["truncated"] == true {
            source["truncated"] = V::Bool(true);
        }
        if let Some(p) = field(row, "proposition", 1, 240) {
            source["proposition"] = json!(p);
        }
        // The optional catalogue contains statements only. No supporting text
        // or identifiers from unrelated passages may ride along with it.
        if position == 0
            && let Some(entries) = row["catalog"].as_array()
        {
            if entries.len() > MAX_GROUPS {
                return None;
            }
            let mut catalog = Vec::new();
            for entry in entries {
                let (Some(statement), Some(conditions)) = (
                    field(entry, "statement", 1, 240),
                    field(entry, "conditions", 0, 300),
                ) else {
                    continue;
                };
                catalog.push(json!({"statement":statement,"conditions":conditions}));
            }
            source["catalog"] = json!(catalog);
        }
        if let Some(entries) = row["existing"].as_array() {
            let mut hints = Vec::new();
            for entry in entries {
                let (Some(statement), Some(conditions), Some(stance @ ("support" | "refute"))) = (
                    field(entry, "statement", 1, 240),
                    field(entry, "conditions", 0, 300),
                    entry["stance"].as_str(),
                ) else {
                    continue;
                };
                hints.push(json!({"statement":statement,"conditions":conditions,"stance":stance}));
            }
            source["existing"] = json!(hints);
        }
        rows.push(source);
    }
    let input = json!({"sources":rows});
    (json!(input.to_string()).to_string().len() <= INPUT_BYTES).then_some(input)
}

/// Test the exact same wire budget as synthesis. Inputs are never truncated.
pub fn knowledge_fits(sources: &[V]) -> bool {
    project(sources).is_some()
}

fn field<'a>(v: &'a V, key: &str, min: usize, max: usize) -> Option<&'a str> {
    let value = v[key].as_str()?.trim();
    ((min..=max).contains(&len(value)) && !value.contains('\0')).then_some(value)
}

fn verified(reply: &V, input: &V) -> Result<V> {
    let invalid = || Problem::new(502, "Invalid knowledge synthesis");
    let sources: HashMap<_, _> = input["sources"]
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .filter_map(|row| Some((row["index"].as_u64()?, row)))
        .collect();
    let groups = reply["groups"].as_array().ok_or_else(invalid)?;
    // The storage key is the statement plus its conditions. A repeated
    // group must not overwrite the first group's sources or counterexamples.
    let mut combined = HashMap::<_, Vec<V>>::new();
    let mut ambiguous = HashSet::new();
    let mut order = Vec::new();
    let mut declined_groups = 0;
    for group in groups {
        let (Some(statement), Some(conditions), Some(rows)) = (
            field(group, "statement", 1, 240),
            field(group, "conditions", 0, 300),
            group["evidence"].as_array(),
        ) else {
            continue;
        };
        if !(1..=MAX_EVIDENCE).contains(&rows.len()) || statement.contains(['\n', '\r']) {
            continue;
        }
        let mut declined_rows = 0;
        let key = (statement, conditions);
        let evidence = combined.entry(key).or_insert_with(|| {
            order.push(key);
            Vec::new()
        });
        for row in rows {
            let (Some(index), Some(stance @ ("support" | "refute")), Some(excerpt), Some(reason)) = (
                row["index"].as_u64(),
                row["stance"].as_str(),
                field(row, "excerpt", 1, 240),
                field(row, "reason", 1, 240),
            ) else {
                continue;
            };
            let Some(source) = sources.get(&index) else {
                continue;
            };
            // The model reviews its proposed stance in the same completion.
            // Enforce only the verdict contract and exact quotation chain
            // before either history or fresh evidence can enter a group.
            let Some(result) = field(row, "resultQuote", 0, 240) else {
                continue;
            };
            if !excerpt.contains(result) || !s(source, "text").contains(excerpt) {
                continue;
            }
            match (stance, row["verdict"].as_str()) {
                (_, Some("insufficient")) => {
                    declined_rows += 1;
                    continue;
                }
                ("support", Some("supported")) | ("refute", Some("refuted"))
                    if len(result) >= 2 => {}
                _ => continue,
            }
            // A previous counterexample cannot silently become support for
            // the exact same claim and conditions (or vice versa).
            if source["existing"].as_array().is_some_and(|rows| {
                rows.iter().any(|e| {
                    e["statement"] == statement
                        && e["conditions"] == conditions
                        && e["stance"] != stance
                })
            }) {
                continue;
            }
            let citation = json!({"index":index,"stance":stance,"excerpt":excerpt,
                "resultQuote":result,"reason":reason});
            if safe_summary(&citation).is_err() {
                continue;
            }
            // Conflicting classifications of the same passage cannot be
            // resolved by trusting whichever group happened to arrive first.
            if let Some(prior) = evidence
                .iter()
                .find(|r| r["index"] == index && r["excerpt"] == excerpt)
            {
                if prior["stance"] != stance {
                    ambiguous.insert(key);
                }
                continue;
            }
            evidence.push(citation);
        }
        if declined_rows == rows.len() {
            declined_groups += 1;
        }
    }
    let mut output = Vec::new();
    for (statement, conditions) in order {
        if ambiguous.contains(&(statement, conditions)) {
            continue;
        }
        let mut evidence = combined.remove(&(statement, conditions)).unwrap();
        let is_fresh = |row: &V| sources[&row["index"].as_u64().unwrap()]["fresh"] == true;
        if !evidence.iter().any(is_fresh) {
            continue;
        }
        // A new counterexample to a known statement can arrive without any
        // older passages in the request. The persistence transaction must
        // still recover live support for this exact key before accepting it.
        if !evidence.iter().any(|row| row["stance"] == "support") {
            if !input["sources"][0]["catalog"]
                .as_array()
                .is_some_and(|catalog| {
                    catalog
                        .iter()
                        .any(|g| g["statement"] == statement && g["conditions"] == conditions)
                })
            {
                continue;
            }
            evidence.retain(is_fresh);
        }
        if evidence.len() > MAX_EVIDENCE {
            // Keep at least one fresh citation, support and (where supplied)
            // counterexample even after merging duplicate model groups.
            let mut fresh = false;
            let mut support = false;
            let mut refute = false;
            let mut first = Vec::new();
            let mut rest = Vec::new();
            for row in evidence {
                let (new, yes) = (is_fresh(&row), row["stance"] == "support");
                if (new && !fresh) || (yes && !support) || (!yes && !refute) {
                    fresh |= new;
                    support |= yes;
                    refute |= !yes;
                    first.push(row);
                } else {
                    rest.push(row);
                }
            }
            first.extend(rest.into_iter().take(MAX_EVIDENCE - first.len()));
            evidence = first;
        }
        let clean = json!({"statement":statement,"conditions":conditions,"evidence":evidence});
        if safe_summary(&clean).is_ok() {
            output.push(clean);
        }
        if output.len() == MAX_GROUPS {
            break;
        }
    }
    // A negative review is a successful no-op. Don't treat missing verdicts,
    // invented citations or unsupported positive groups as a valid empty run.
    if output.is_empty() && declined_groups != groups.len() {
        return Err(invalid());
    }
    Ok(json!({"groups":output}))
}

/// A settings or credential change invalidates this opt-in, even if it keeps
/// the same connection ID. No raw key or endpoint is stored in the rule.
pub fn knowledge_grant_version(c: &Connection) -> String {
    digest(&json!([
        grant_version(c),
        c.settings_version,
        c.monthly_limit
    ]))
}

fn monthly_budget(c: &Connection) -> Result<MonthlyLimit> {
    // The local interactive connection can share an accounting ID with a
    // managed model. Check both identities at authorization and dispatch.
    check(
        c.id != symbia_identity::LOCAL_INTERACTIVE
            && c.provider.id != symbia_identity::LOCAL_INTERACTIVE,
        403,
        "An interactive model cannot run knowledge automation",
    )?;
    if c.provider.id == "demo" {
        return Ok(MonthlyLimit::Limited(Decimal::ZERO));
    }
    match c.monthly_limit {
        MonthlyLimit::Unlimited => Ok(c.monthly_limit),
        MonthlyLimit::Limited(n) if n > Decimal::ZERO && n >= budget(c).1 => Ok(c.monthly_limit),
        _ => Err(Problem::new(
            409,
            "Set a monthly budget covering at least one model request",
        )),
    }
}

async fn eligible(db: &mut Db, u: &str) -> Result<V> {
    check(
        matches!(mode().as_str(), "wake" | "resident"),
        403,
        "Personal automation disabled",
    )?;
    let user = owner(db, u).await?;
    check(
        matches!(s(&user, "mode"), "private" | "manual"),
        403,
        "Experience saving disabled",
    )?;
    agent(db, u).await?;
    Ok(user["revision"].clone())
}

// The owner lock acquired by eligible() also serializes ordinary writes.
// A rollback must leave neither a first-run marker nor orphaned jobs.
// The marker survives disconnection, whereas jobs belong to this grant only.
async fn enqueue_history(db: &mut Db, owner: &str) -> Result<()> {
    let first = run!(
        db,
        "INSERT INTO knowledge_initializations(owner,first_revision)
        SELECT owner,revision FROM knowledge_rules WHERE owner=$1
        ON CONFLICT(owner) DO NOTHING",
        owner
    );
    if first == 1 {
        run!(
            db,
            "WITH imported AS (
            INSERT INTO knowledge_jobs(owner,rule_revision,kind,target,version,is_history)
            SELECT h.owner,h.first_revision,s.kind,s.target,s.version,true
              FROM knowledge_initializations h CROSS JOIN knowledge_history_sources($1) s
             WHERE h.owner=$1
             ORDER BY s.created_at,s.kind,s.target
            ON CONFLICT(owner,rule_revision,kind,target,version) DO NOTHING
            RETURNING 1
        )
        UPDATE knowledge_initializations SET total=(SELECT count(*) FROM imported)
        WHERE owner=$1",
            owner
        );
    }
    Ok(())
}

/// Called only by the authenticated opt-in endpoint. Replacing the rule
/// invalidates the old rule's queued and in-flight jobs in the same transaction.
pub async fn authorize_knowledge(
    pool: &PgPool,
    auth: &Auth,
    member: &Identity,
    connection: &V,
    model: &str,
) -> Result<()> {
    check(
        member.scopes.is_none()
            && member.token_id.is_none()
            && !member.user.banned
            && member.space == "personal",
        403,
        "Browser session required",
    )?;
    let u = &member.user.id;
    let id = connection["id"].as_str().ok_or_else(Problem::invalid)?;
    check(
        id != symbia_identity::LOCAL_INTERACTIVE && connection["interactiveOnly"] != true,
        403,
        "An interactive model cannot run knowledge automation",
    )?;
    let mut tx = pool.begin().await?;
    let revision = eligible(&mut tx, u).await?;
    check(
        connection["experienceRevision"].is_null() || connection["experienceRevision"] == revision,
        409,
        "Privacy settings changed",
    )?;
    let grant = auth
        .load(&mut tx, u, id, true)
        .await?
        .ok_or_else(|| Problem::new(409, "Personal model unavailable"))?;
    check(
        connection["settingsVersion"].as_str() == grant.settings_version.as_deref(),
        409,
        "Personal connection changed",
    )?;
    check(
        grant.provider.models.iter().any(|m| m == model),
        400,
        "Unsupported model",
    )?;
    monthly_budget(&grant)?;
    let version = knowledge_grant_version(&grant);
    // An HTTP retry or concurrent confirmation must not cancel a running
    // import, invalidate its lease or reserve the same request a second time.
    if sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT FROM knowledge_rules r JOIN users u ON u.id=r.owner
         WHERE r.owner=$1 AND r.connection_id=$2 AND r.model=$3 AND r.grant_version=$4
           AND r.policy_revision=u.model_policy_revision)",
    )
    .bind(u)
    .bind(id)
    .bind(model)
    .bind(&version)
    .fetch_one(&mut *tx)
    .await?
    {
        tx.commit().await?;
        return Ok(());
    }
    // Recheck the consent screen under the same owner lock as enrollment.
    // Repeated confirmation of an identical active rule is handled above.
    if let Some(expected) = connection["ruleRevision"].as_str() {
        let active: Option<String> =
            sqlx::query_scalar("SELECT revision FROM knowledge_rules WHERE owner=$1")
                .bind(u)
                .fetch_optional(&mut *tx)
                .await?;
        check(
            active.as_deref().unwrap_or("") == expected,
            409,
            "Knowledge grant changed",
        )?;
    }
    if let Some(first) = connection["firstRun"].as_bool() {
        let initialized: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM knowledge_initializations WHERE owner=$1)",
        )
        .bind(u)
        .fetch_one(&mut *tx)
        .await?;
        check(first != initialized, 409, "History consent changed")?;
    }
    model::check_budget(&mut tx, u, &grant, None, budget(&grant).1).await?;
    run!(tx, "DELETE FROM knowledge_rules WHERE owner=$1", u);
    run!(
        tx,
        "INSERT INTO knowledge_rules(owner,connection_id,model,grant_version,policy_revision)
        SELECT id,$2,$3,$4,model_policy_revision FROM users WHERE id=$1",
        u,
        id,
        model,
        version
    );
    enqueue_history(&mut tx, u).await?;
    if connection["firstRun"] == true {
        let total: i64 =
            sqlx::query_scalar("SELECT total FROM knowledge_initializations WHERE owner=$1")
                .bind(u)
                .fetch_one(&mut *tx)
                .await?;
        check(
            connection["historyCount"].as_i64() == Some(total),
            409,
            "History count changed",
        )?;
    }
    tx.commit().await?;
    Ok(())
}

struct Job {
    grant: Connection,
    model: String,
    rule: String,
    monthly: MonthlyLimit,
}

async fn active_job(
    db: &mut Db,
    auth: &Auth,
    u: &str,
    id: &str,
    debit: Option<&str>,
) -> Result<Job> {
    let policy = eligible(db, u).await?;
    let row = one!(db,
        "SELECT r.connection_id,r.grant_version,r.policy_revision::text AS policy,r.model,r.revision
         FROM knowledge_jobs j JOIN knowledge_rules r ON j.owner=r.owner AND j.rule_revision=r.revision
         WHERE j.id=$1 AND j.owner=$2 AND j.status='running' AND j.lease_until>clock_timestamp()
           AND j.debit IS NOT DISTINCT FROM $3::text FOR NO KEY UPDATE OF r,j",id,u,debit);
    check(
        !row.is_null(),
        409,
        "Knowledge job expired or already submitted",
    )?;
    check(row["policy"] == policy, 409, "Privacy settings changed")?;
    let grant = auth
        .load(db, u, s(&row, "connection_id"), true)
        .await?
        .filter(|c| {
            knowledge_grant_version(c) == row["grant_version"]
                && c.provider.models.iter().any(|m| row["model"] == *m)
        })
        .ok_or_else(|| Problem::new(409, "Personal connection changed"))?;
    Ok(Job {
        monthly: monthly_budget(&grant)?,
        grant,
        model: s(&row, "model").to_owned(),
        rule: s(&row, "revision").to_owned(),
    })
}

async fn prepare(pool: &PgPool, auth: &Auth, u: &str, id: &str) -> Result<Run> {
    let mut tx = pool.begin().await?;
    let job = active_job(&mut tx, auth, u, id, None).await?;
    // Namespace the event separately from the browser's request key space.
    let key = format!("knowledge:{id}");
    let debit = model::reserve(
        &mut tx,
        &job.grant,
        Charge {
            owner: u,
            purpose: "automation",
            model: &job.model,
            rule: Some((&job.rule, job.monthly)),
            key: Some(&key),
        },
    )
    .await?;
    check(
        run!(
            tx,
            "UPDATE knowledge_jobs SET debit=$3
        WHERE owner=$1 AND id=$2 AND status='running' AND debit IS NULL
        AND lease_until>clock_timestamp()",
            u,
            id,
            &debit
        ) == 1,
        409,
        "Knowledge job expired",
    )?;
    tx.commit().await?;
    Ok(Run {
        debit,
        grant: job.grant,
        model: job.model,
        start: Instant::now(),
    })
}

async fn finish(pool: &PgPool, auth: &Auth, u: &str, id: &str, run: &Run) -> Result<()> {
    let mut tx = pool.begin().await?;
    let job = active_job(&mut tx, auth, u, id, Some(&run.debit)).await?;
    check(
        job.grant.revision == run.grant.revision && job.model == run.model,
        409,
        "Personal connection changed",
    )?;
    model::check_budget(
        &mut tx,
        u,
        &job.grant,
        Some((&job.rule, job.monthly)),
        Decimal::ZERO,
    )
    .await?;
    run.finish(&mut tx, "succeeded", None).await?;
    tx.commit().await?;
    Ok(())
}

/// No transaction spans external I/O. Only the worker may persist the result,
/// after rechecking source visibility and still owning the live job lease.
pub async fn synthesize_knowledge(
    pool: &PgPool,
    auth: &Auth,
    owner_id: &str,
    job_id: &str,
    sources: &[V],
) -> Result<V> {
    check(
        sources.iter().any(|s| s["fresh"] == true),
        400,
        "Missing fresh knowledge source",
    )?;
    let input = project(sources)
        .ok_or_else(|| Problem::new(400, "Invalid or oversized knowledge sources"))?;
    safe_summary(&input)?;
    let run = prepare(pool, auth, owner_id, job_id).await?;
    let reply = run.invoke(pool, &input, Task::Knowledge).await?;
    let result: Result<V> = async {
        let groups = verified(&reply, &input)?;
        finish(pool, auth, owner_id, job_id, &run).await?;
        Ok(groups)
    }
    .await;
    if let Err(err) = &result {
        run.discard(pool, err).await?;
    }
    result
}

#[cfg(test)]
pub(super) async fn exercise_revocation(
    pool: &PgPool,
    auth: &Auth,
    member: &Identity,
    connection: &V,
    model: &str,
    rows: &[V],
) -> Result<()> {
    let u = &member.user.id;
    sqlx::query("UPDATE experiences SET revision=revision+1 WHERE id='measurement'")
        .execute(pool)
        .await?;
    let key = sqlx::query_scalar::<_, String>(
        "UPDATE knowledge_jobs SET status='running',lease_until=now()+interval '2 minutes'
        WHERE owner=$1 AND target='measurement' RETURNING id",
    )
    .bind(u)
    .fetch_one(pool)
    .await?;
    let run = prepare(pool, auth, u, &key).await?;
    // Retrying a confirmation preserves the lease. Revoking before granting
    // the same connection again must invalidate it and never replay history.
    authorize_knowledge(pool, auth, member, connection, model).await?;
    assert!(
        sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT FROM knowledge_jobs
        WHERE id=$1 AND debit=$2 AND status='running')"
        )
        .bind(&key)
        .bind(&run.debit)
        .fetch_one(pool)
        .await?
    );
    sqlx::query("DELETE FROM knowledge_rules WHERE owner=$1")
        .bind(u)
        .execute(pool)
        .await?;
    authorize_knowledge(pool, auth, member, connection, model).await?;
    let reply = run
        .invoke(pool, &project(rows).unwrap(), Task::Knowledge)
        .await?;
    assert!(!list(&reply["groups"]).is_empty());
    let revoked = finish(pool, auth, u, &key, &run).await.unwrap_err();
    assert_eq!(revoked.status, 409);
    run.discard(pool, &revoked).await?;
    assert!(
        sqlx::query_scalar::<_, bool>(
            "SELECT status='charged' AND run_status='discarded' FROM usage_ledger WHERE id=$1"
        )
        .bind(&run.debit)
        .fetch_one(pool)
        .await?
    );
    sqlx::query("DELETE FROM knowledge_rules WHERE owner=$1")
        .bind(u)
        .execute(pool)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sources() -> Vec<V> {
        vec![
            json!({"index":1,"fresh":true,"title":"测量","text":"试验时耗时减少了两秒。","conditions":"室内",
                "proposition":"室内试验耗时缩短。","item":"hidden-id","owner":"hidden-owner"}),
            json!({"index":4,"fresh":false,"title":"复测","text":"复测没有变化。","conditions":"室内",
                "existing":[{"statement":"室内试验耗时缩短。","conditions":"室内","stance":"refute","owner":"hidden-owner"}]}),
        ]
    }

    #[test]
    fn real_automation_requires_an_explicit_budget_bound_to_the_authorization() {
        let mut grant = Connection {
            id: "personal-deepseek".into(),
            provider: symbia_identity::Provider {
                id: "personal-deepseek".into(),
                name: "test".into(),
                models: vec!["fixture".into()],
                endpoint: String::new(),
                max_cost: Decimal::ZERO,
                personal_tokens: true,
            },
            key: None,
            monthly_limit: MonthlyLimit::Unspecified,
            revision: "v1".into(),
            credential_version: Some("credential".into()),
            settings_version: Some("version".into()),
        };
        assert!(monthly_budget(&grant).is_err());
        grant.monthly_limit = MonthlyLimit::Limited(36_863.into());
        assert!(monthly_budget(&grant).is_err());
        grant.monthly_limit = MonthlyLimit::Limited(36_864.into());
        assert_eq!(monthly_budget(&grant).unwrap(), grant.monthly_limit);
        let version = knowledge_grant_version(&grant);
        grant.settings_version = Some("other".into());
        assert_ne!(version, knowledge_grant_version(&grant));
        grant.settings_version = Some("version".into());
        grant.monthly_limit = MonthlyLimit::Limited(40_000.into());
        assert_ne!(version, knowledge_grant_version(&grant));
        grant.monthly_limit = MonthlyLimit::Unlimited;
        assert_eq!(monthly_budget(&grant).unwrap(), MonthlyLimit::Unlimited);
        assert_ne!(version, knowledge_grant_version(&grant));
        grant.monthly_limit = MonthlyLimit::Limited(36_864.into());
        grant.credential_version = Some("rotated".into());
        assert_ne!(version, knowledge_grant_version(&grant));
        grant.monthly_limit = MonthlyLimit::Unlimited;
        grant.provider.id = symbia_identity::LOCAL_INTERACTIVE.into();
        assert_eq!(monthly_budget(&grant).unwrap_err().status, 403);
        grant.provider.id = "fixture".into();
        grant.id = symbia_identity::LOCAL_INTERACTIVE.into();
        assert_eq!(monthly_budget(&grant).unwrap_err().status, 403);
    }

    #[test]
    fn only_visible_fields_fit_the_wire_budget() {
        let mut rows = sources();
        rows[0]["truncated"] = json!(true);
        let input = project(&rows).unwrap();
        assert!(!input.to_string().contains("hidden-"));
        assert_eq!(input["sources"][0]["truncated"], true);
        assert_eq!(input["sources"][1]["index"], 4);
        assert_eq!(input["sources"][1]["existing"][0]["stance"], "refute");
        assert!(input["sources"][1].get("proposition").is_none());
        assert!(!knowledge_fits(&[]));
        rows[1]["index"] = json!(1);
        assert!(!knowledge_fits(&rows));
        rows[1]["index"] = json!(0);
        assert!(!knowledge_fits(&rows));
        rows[1]["index"] = json!(2);
        rows[1]["text"] = json!("字".repeat(8000));
        assert!(knowledge_fits(&rows));
        rows[1]["text"] = json!("字".repeat(9400));
        assert!(!knowledge_fits(&rows));
        rows[1]["text"] = json!("\"".repeat(7500));
        assert!(!knowledge_fits(&rows));
    }

    // Tests that exercise a wholly quoted result only need to specify the
    // excerpt. Accepted evidence retains both strings but not the verdict.
    fn wire(stored: &V) -> V {
        let mut reply = stored.clone();
        for group in reply["groups"].as_array_mut().unwrap() {
            for citation in group["evidence"].as_array_mut().unwrap() {
                citation["resultQuote"] = citation["excerpt"].clone();
                citation["verdict"] = if citation["stance"] == "refute" {
                    json!("refuted")
                } else {
                    json!("supported")
                };
            }
        }
        reply
    }

    fn accepted(stored: &V) -> V {
        let mut reply = wire(stored);
        for group in reply["groups"].as_array_mut().unwrap() {
            for citation in group["evidence"].as_array_mut().unwrap() {
                citation.as_object_mut().unwrap().remove("verdict");
            }
        }
        reply
    }

    #[test]
    fn keeps_exact_citations_and_counterexamples_but_never_trusts_model_ids() {
        let input = project(&sources()).unwrap();
        let support = json!({"index":1,"stance":"support","excerpt":"耗时减少了两秒","reason":"首次记录有改善。"});
        let counter = json!({"index":4,"stance":"refute","excerpt":"复测没有变化。","reason":"复测未重现改善。"});
        let mut forged = support.clone();
        forged["id"] = json!("attacker-controlled");
        let reply = json!({"extra":1,"groups":[
            {"statement":"室内试验耗时缩短。","conditions":"室内","ignored":true,"evidence":[
                forged,support,
                {"index":1,"stance":"support","excerpt":"复测没有变化。","reason":"wrong source"},
                {"index":4,"stance":"support","excerpt":"复测…变化。","reason":"invented excerpt"},
                {"index":1,"stance":"support","excerpt":"室内试验耗时缩短。","reason":"proposition is not text"},
                {"index":8,"stance":"refute","excerpt":"耗时减少了两秒","reason":"unknown source"},
                {"index":1,"stance":"maybe","excerpt":"试验时","reason":"invalid stance"},
                {"index":1,"stance":"support","excerpt":"试验时","reason":" "},
                {"index":1,"stance":"support","excerpt":"试验时","reason":"💡".repeat(121)}
            ]},
            {"statement":"室内试验耗时缩短。","conditions":"室内","evidence":[support,
                {"index":4,"stance":"support","excerpt":"复测没有变化。","reason":"wrong stance"},counter]},
            {"statement":"历史内容","conditions":"室内","evidence":[
                {"index":4,"stance":"support","excerpt":"复测没有变化。","reason":"historical only"}]},
            {"statement":"仅有反例","conditions":"","evidence":[counter]},
            {"statement":"两行\n命题","conditions":"","evidence":[support]},
            {"statement":"a".repeat(241),"conditions":"","evidence":[support]},
            {"statement":"不适用","conditions":"a".repeat(301),"evidence":[support]}
        ]});
        assert_eq!(
            verified(&wire(&reply), &input).unwrap(),
            accepted(&json!({"groups":[
                {"statement":"室内试验耗时缩短。","conditions":"室内","evidence":[support,counter]}
            ]}))
        );
        let empty = json!({"groups":[]});
        assert_eq!(verified(&empty, &input).unwrap(), empty);
        assert!(
            verified(
                &json!({"groups":[{"statement":"无证据","conditions":"","evidence":[]}]}),
                &input
            )
            .is_err()
        );
    }

    #[test]
    fn reviewer_decides_meaning_even_with_questions_or_intent_words_in_a_title() {
        let mut rows = sources();
        let finding = "《为什么？》的“我计划”一章在这版删去了两张图。";
        rows[0]["text"] = json!(finding);
        rows[0]["proposition"] = json!("我担心新版本会删图。");
        let input = project(&rows).unwrap();
        assert_eq!(input["sources"][0]["proposition"], rows[0]["proposition"]);
        let mut reply = json!({"groups":[{"statement":finding,"conditions":"","evidence":[
            {"index":1,"stance":"support","excerpt":finding,"resultQuote":"删去了两张图",
             "reason":"这版删去两张图。","verdict":"supported"}
        ]}]});
        let accepted = verified(&reply, &input).unwrap();
        assert_eq!(accepted["groups"][0]["statement"], finding);
        let citation = &accepted["groups"][0]["evidence"][0];
        assert!(citation.get("verdict").is_none());
        assert_eq!(citation["resultQuote"], "删去了两张图");
        reply["groups"][0]["evidence"][0]["verdict"] = json!("insufficient");
        assert_eq!(verified(&reply, &input).unwrap(), json!({"groups":[]}));
        for verdict in [json!("refuted"), json!("ok"), json!(true), V::Null] {
            reply["groups"][0]["evidence"][0]["verdict"] = verdict;
            assert!(verified(&reply, &input).is_err());
        }
    }

    #[test]
    fn positive_review_cannot_replace_a_verbatim_quote_or_valid_source() {
        let mut rows = sources();
        rows[0]["text"] = json!("我试了两次，第二次耗时减少了两秒。读数未变。");
        let input = project(&rows).unwrap();
        let mut reply = json!({"groups":[{"statement":"本次复测耗时减少了两秒。","conditions":"室内","evidence":[
            {"index":1,"stance":"support","excerpt":"我试了两次，第二次耗时减少了两秒。","reason":"第二次的记录。","verdict":"supported"}
        ]}]});
        assert!(verified(&reply, &input).is_err());
        for invalid in ["读数未变", "耗时减少了五秒", ""] {
            reply["groups"][0]["evidence"][0]["resultQuote"] = json!(invalid);
            assert!(verified(&reply, &input).is_err(), "{invalid}");
        }
        reply["groups"][0]["evidence"][0]["resultQuote"] = json!("耗时减少了两秒");
        let clean = verified(&reply, &input).unwrap();
        assert_eq!(clean["groups"][0]["statement"], "本次复测耗时减少了两秒。");
        assert_eq!(
            clean["groups"][0]["evidence"][0]["resultQuote"],
            "耗时减少了两秒"
        );
        reply["groups"][0]["evidence"][0]["index"] = json!(4);
        assert!(verified(&reply, &input).is_err());
        reply["groups"][0]["evidence"][0]["verdict"] = json!("insufficient");
        assert!(verified(&reply, &input).is_err());
    }

    #[test]
    fn declined_fresh_evidence_cannot_admit_old_or_catalog_groups() {
        let mut rows = sources();
        rows[0]["fresh"] = json!(false);
        rows[0]["catalog"] = json!([{"statement":"室内试验耗时缩短。","conditions":"室内"}]);
        rows[1]["fresh"] = json!(true);
        rows[1]["text"] = json!("我担心复测没有变化。");
        let input = project(&rows).unwrap();
        let mut reply = json!({"groups":[
            {"statement":"室内试验耗时缩短。","conditions":"室内","evidence":[
                {"index":4,"stance":"refute","excerpt":"我担心复测没有变化。","resultQuote":"复测没有变化",
                 "reason":"只有担忧，未复测。","verdict":"insufficient"}
            ]}
        ]});
        assert_eq!(verified(&reply, &input).unwrap(), json!({"groups":[]}));
        reply["groups"].as_array_mut().unwrap().push(json!({
            "statement":"室内试验耗时缩短。","conditions":"室内","evidence":[
                {"index":1,"stance":"support","excerpt":"耗时减少了两秒","resultQuote":"耗时减少了两秒",
                 "reason":"首次测量。","verdict":"supported"}
            ]
        }));
        assert!(verified(&reply, &input).is_err());
    }

    #[test]
    fn demo_ignores_hints_without_measurements() {
        let rows = [
            json!({"index":1,"fresh":true,"text":"作者试了两次。","proposition":"该方法总能降低噪声。"}),
            json!({"index":2,"fresh":true,"text":"我担心用时增加了两秒。","proposition":"用时增加了两秒。"}),
        ];
        let input = project(&rows).unwrap();
        assert_eq!(demo(&input), json!({"groups":[]}));
    }

    #[test]
    fn demo_combines_identical_statements_and_preserves_counterexamples() {
        let mut rows = sources();
        rows[1]["existing"][0]["statement"] = rows[0]["text"].clone();
        let mut more = rows[0].clone();
        more["index"] = json!(2);
        rows.push(more.clone());
        more["index"] = json!(3);
        more["conditions"] = json!("室外");
        rows.push(more);
        let input = project(&rows).unwrap();
        let result = verified(&demo(&input), &input).unwrap();
        assert_eq!(list(&result["groups"]).len(), 2);
        assert_eq!(list(&result["groups"][0]["evidence"]).len(), 3);
        assert_eq!(result["groups"][0]["evidence"][1]["stance"], "refute");
        assert!(!result["groups"][1].to_string().contains("复测"));
    }

    #[test]
    fn demo_never_promotes_a_hint_even_for_one_observed_sentence() {
        let mut rows = sources();
        rows[0]["proposition"] = json!("未经验证的普遍结论。");
        let input = project(&rows).unwrap();
        let result = verified(&demo(&input), &input).unwrap();
        assert_eq!(result["groups"][0]["statement"], rows[0]["text"]);
        assert!(!result.to_string().contains("未经验证的普遍结论"));
    }

    #[test]
    fn contradictory_stances_on_one_excerpt_cannot_be_resolved_by_order() {
        let input = project(&sources()).unwrap();
        let support = json!({"statement":"同一项观察","conditions":"",
            "evidence":[{"index":1,"stance":"support","excerpt":"耗时减少了两秒","reason":"直接观察。"}]});
        let mut refute = support.clone();
        refute["evidence"][0]["stance"] = json!("refute");
        for groups in [json!([support, refute]), json!([refute, support])] {
            assert!(verified(&wire(&json!({"groups":groups})), &input).is_err());
        }
    }

    #[test]
    fn demo_copies_measurements_but_does_not_promote_plans_or_assumed_outcomes() {
        let observed = "室温下第二次测量用时减少了两秒。";
        let rows = [
            json!({"index":1,"fresh":true,"title":"测得两次结果。","text":"如何调整？计划将时间缩短了两秒。"}),
            json!({"index":2,"fresh":true,"proposition":"该方法肯定奏效。","text":format!("记录如下。{observed}"),"conditions":"outcome=unverified"}),
            json!({"index":3,"fresh":false,"text":"室外测量用时减少了四秒。"}),
        ];
        let input = project(&rows).unwrap();
        let result = verified(&demo(&input), &input).unwrap();
        assert_eq!(list(&result["groups"]).len(), 1);
        assert_eq!(result["groups"][0]["statement"], observed);
        assert_eq!(result["groups"][0]["conditions"], "outcome=unverified");
        assert_eq!(result["groups"][0]["evidence"][0]["excerpt"], observed);
    }

    #[test]
    fn new_counterexample_can_reuse_older_support() {
        let mut rows = sources();
        rows[0]["fresh"] = json!(false);
        rows[1]["fresh"] = json!(true);
        let input = project(&rows).unwrap();
        let reply = json!({"groups":[{"statement":"室内试验耗时缩短。","conditions":"室内","evidence":[
            {"index":1,"stance":"support","excerpt":"耗时减少了两秒","reason":"首次记录。"},
            {"index":4,"stance":"refute","excerpt":"复测没有变化。","reason":"复测结果相反。"}
        ]}]});
        assert_eq!(verified(&wire(&reply), &input).unwrap(), accepted(&reply));
    }

    #[test]
    fn catalog_only_permits_fresh_counterexamples_to_an_exact_known_key() {
        let mut rows = sources();
        rows[0]["fresh"] = json!(false);
        rows[1]["fresh"] = json!(true);
        let key = json!({"statement":"室内试验耗时缩短。","conditions":"室内"});
        let reply = json!({"groups":[{"statement":key["statement"],"conditions":key["conditions"],"evidence":[
            {"index":4,"stance":"refute","excerpt":"复测没有变化。","reason":"复测未重现。"}
        ]}]});
        rows[1]["catalog"] = json!([key]);
        assert!(verified(&wire(&reply), &project(&rows).unwrap()).is_err());
        rows[0]["catalog"] = json!([key]);
        rows[0]["catalog"][0]["evidence"] = json!([{"text":"hidden-evidence"}]);
        let input = project(&rows).unwrap();
        assert_eq!(input["sources"][0]["catalog"], json!([key]));
        assert!(input["sources"][1].get("catalog").is_none());
        assert_eq!(verified(&wire(&reply), &input).unwrap(), accepted(&reply));
        for (field, value) in [("conditions", "室外"), ("statement", "另一句")] {
            let mut changed = reply.clone();
            changed["groups"][0][field] = json!(value);
            assert!(verified(&wire(&changed), &input).is_err());
        }
        let mut invented = reply.clone();
        invented["groups"][0]["evidence"][0]["excerpt"] = key["statement"].clone();
        assert!(verified(&wire(&invented), &input).is_err());
        rows[1]["fresh"] = json!(false);
        assert!(verified(&wire(&reply), &project(&rows).unwrap()).is_err());
    }

    #[test]
    fn catalog_shares_source_wire_budget() {
        let mut rows = sources();
        let key = json!({"statement":"字".repeat(240),"conditions":"字".repeat(300)});
        rows[0]["catalog"] = json!(vec![key.clone(); 12]);
        assert!(knowledge_fits(&rows));
        rows[1]["text"] = json!("字".repeat(4000));
        assert!(!knowledge_fits(&rows));
        rows[1]["text"] = json!("短句");
        rows[0]["catalog"] = json!(vec![key; 13]);
        assert!(!knowledge_fits(&rows));
    }
}
