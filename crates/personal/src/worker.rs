use super::*;
use automation::{enqueue, next, pause, rule_grant_version, valid, verify};
use model::{Charge, Run};

pub(super) fn demo(action: &str, rows: &[V]) -> V {
    let han = Regex::new(r"\p{Han}")
        .unwrap()
        .is_match(&json!(rows).to_string());
    let (label, follow) = match (action, han) {
        ("post", true) => ("实践记录", "在相近条件下，大家观察到了哪些不同的结果？"),
        ("merge", true) => (
            "合并建议",
            "合并前请核对各次尝试的条件，保留不同的观察结果。",
        ),
        ("weekly", true) => ("每周回顾", "下一步可以逐项确认哪些观察还需要复验。"),
        (_, true) => ("片段摘要", "没有记录实际结果的建议仍待验证。"),
        ("post", false) => (
            "Field notes",
            "Has anyone observed a different result under similar conditions?",
        ),
        ("merge", false) => (
            "Combined notes",
            "Compare the conditions before combining separate observations.",
        ),
        ("weekly", false) => (
            "Weekly review",
            "Next step · Check which observations still need a repeat trial.",
        ),
        (_, false) => (
            "Summary",
            "Treat any suggestion without an observed outcome as unverified.",
        ),
    };
    let title = excerpt(&format!("{label} · {}", s(&rows[0], "title")), 140);
    let size = (2000 - len(follow)) / rows.len() - 2;
    let mut notes = rows
        .iter()
        .enumerate()
        .map(|(i, r)| {
            excerpt(
                &format!("[{}] {}\n{}", i + 1, s(r, "title"), s(r, "body")),
                size,
            )
        })
        .collect::<Vec<_>>();
    notes.push(follow.into());
    json!({"title":title,"body":notes.join("\n\n")})
}

pub(super) async fn sweep(pool: &PgPool, enabled: bool) -> Result<()> {
    let mut tx = pool.begin().await?;
    run!(tx,"DELETE FROM automation_sources WHERE expires_at<=now() AND owner IN (
        SELECT id FROM users WHERE id IN (SELECT owner FROM automation_sources WHERE expires_at<=now())
        ORDER BY id LIMIT 100 FOR NO KEY UPDATE SKIP LOCKED)");
    run!(
        tx,
        "DELETE FROM automation_previews WHERE expires_at<=now()"
    );
    run!(tx,"WITH lost AS (UPDATE automation_jobs SET status='uncertain',error='interrupted',lease_until=NULL
        WHERE status='running' AND lease_until<=clock_timestamp() RETURNING debit)
        UPDATE usage_ledger SET run_status='failed',failure_code='interrupted',
        status=CASE WHEN status='reserved' THEN 'uncertain' ELSE status END,finished_at=clock_timestamp()
        WHERE run_status='running' AND payer!='official' AND
            (id IN (SELECT debit FROM lost) OR created_at<now()-interval '3 minutes')");
    if enabled {
        let due=rows!(tx,"SELECT r.id,r.owner,r.project_id,r.time_zone FROM automation_rules r JOIN users u ON u.id=r.owner
            WHERE r.reason IS NULL AND r.next_run_at<=now() AND r.expires_at>now() AND NOT u.banned AND u.experience_mode!='off'
            ORDER BY r.next_run_at,r.id LIMIT 10 FOR NO KEY UPDATE OF u,r SKIP LOCKED");
        for r in due {
            enqueue(
                &mut tx,
                s(&r, "owner"),
                s(&r, "project_id"),
                "weekly",
                Some(s(&r, "id")),
            )
            .await?;
            let at = next(&mut tx, s(&r, "time_zone")).await?;
            run!(
                tx,
                "UPDATE automation_rules SET next_run_at=$2 WHERE id=$1",
                s(&r, "id"),
                at
            );
        }
    }
    tx.commit().await?;
    Ok(())
}

async fn authorize(db: &mut Db, auth: &Auth, job: &V) -> Result<(Connection, V, Vec<V>)> {
    let (u, key) = (s(job, "owner"), s(job, "id"));
    let user = owner(db, u).await?;
    check(user["mode"] != "off", 403, "Experience saving disabled")?;
    agent(db, u).await?;
    let grant = auth
        .load(db, u, s(job, "connection_id"), true)
        .await?
        .filter(|c| {
            rule_grant_version(c, job["monthly_unlimited"] == true) == job["grant_version"]
                && budget(c).0 == job["unit"]
                && c.provider.models.iter().any(|m| job["model"] == *m)
        })
        .ok_or_else(|| Problem::new(409, "Personal connection changed"))?;
    check(
        run!(
            db,
            "SELECT j.id FROM automation_jobs j JOIN automation_rules r ON r.id=j.rule_id
        WHERE j.id=$1 AND j.status='running' AND j.attempts=$2 AND j.lease_until>clock_timestamp()
        AND r.reason IS NULL AND r.expires_at>clock_timestamp() FOR NO KEY UPDATE OF r,j",
            key,
            job["attempts"].as_i64().unwrap() as i32
        ) > 0,
        409,
        "Automation expired",
    )?;
    let selected = verify(db, u, key).await?;
    valid(s(job, "action"), &selected)?;
    Ok((grant, user["revision"].clone(), selected))
}
async fn prepare(db: &mut Db, auth: &Auth, job: &V) -> Result<(Run, V, V)> {
    let (grant, revision, source) = authorize(db, auth, job).await?;
    let model = s(job, "model");
    let limit = if job["monthly_unlimited"] == true {
        MonthlyLimit::Unlimited
    } else {
        MonthlyLimit::Limited(decimal(&job["monthly_limit"])?)
    };
    let charge = Charge {
        owner: s(job, "owner"),
        model,
        purpose: "automation",
        rule: Some((s(job, "rule_id"), limit)),
        key: None,
    };
    let debit = model::reserve(db, &grant, charge).await?;
    run!(
        db,
        "UPDATE automation_jobs SET debit=$2 WHERE id=$1",
        s(job, "id"),
        &debit
    );
    let sources = source
        .iter()
        .map(|v| json!({"title":v["title"],"body":v["body"]}))
        .collect::<Vec<_>>();
    let run = Run {
        grant,
        model: model.into(),
        start: Instant::now(),
        debit,
    };
    Ok((run, revision, json!({"sources":sources})))
}
async fn deliver(
    pool: &PgPool,
    auth: &Auth,
    run: &Run,
    job: &V,
    revision: &V,
    data: &V,
) -> Result<()> {
    let mut tx = pool.begin().await?;
    let (grant, current, _) = authorize(&mut tx, auth, job).await?;
    check(
        grant.revision == run.grant.revision && current == *revision,
        409,
        "Personal connection changed",
    )?;
    check(
        run!(
            tx,
            "UPDATE automation_jobs SET status='done',lease_until=NULL WHERE id=$1 AND debit=$2
        AND status='running' AND lease_until>clock_timestamp()",
            s(job, "id"),
            &run.debit
        ) > 0,
        409,
        "Automation expired",
    )?;
    run!(tx,"INSERT INTO automation_drafts(id,owner,job_id,action,title,body,original_title,original_body)
        VALUES($1,$2,$3,$4,$5,$6,$5,$6)",id(),s(job,"owner"),s(job,"id"),s(job,"action"),s(data,"title"),s(data,"body"));
    run.finish(&mut tx, "succeeded", None).await?;
    tx.commit().await?;
    Ok(())
}

/// Sweep expired leases and run at most one waiting job. The owner's lock and
/// the reservation are released together before invoking the provider.
pub async fn step(pool: &PgPool, auth: &Auth, _demo: bool) -> Result<bool> {
    let enabled = matches!(mode().as_str(), "wake" | "resident");
    sweep(pool, enabled).await?;
    if !enabled {
        return Ok(false);
    }
    let mut tx = pool.begin().await?;
    let candidate = one!(
        tx,
        "SELECT j.id,j.owner FROM automation_jobs j JOIN automation_rules r ON r.id=j.rule_id
        WHERE j.status='queued' AND r.reason IS NULL ORDER BY j.created_at,j.id LIMIT 1"
    );
    if candidate.is_null() {
        return Ok(false);
    }
    let (key, u) = (s(&candidate, "id"), s(&candidate, "owner"));
    run!(tx, "SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE", u);
    let job=one!(tx,"SELECT j.id,j.owner,j.rule_id,j.attempts+1 AS attempts,r.action,r.connection_id,r.model,r.grant_version,
        r.monthly_limit,r.monthly_unlimited,r.unit FROM automation_jobs j JOIN automation_rules r ON r.id=j.rule_id
        WHERE j.id=$1 AND j.status='queued' AND r.reason IS NULL FOR NO KEY UPDATE OF j SKIP LOCKED",key);
    if job.is_null() {
        return Ok(true);
    }
    run!(
        tx,
        "UPDATE automation_jobs SET status='running',attempts=attempts+1,error=NULL,lease_until=clock_timestamp()+interval '3 minutes' WHERE id=$1",
        key
    );
    let (run, revision, input) = match prepare(&mut tx, auth, &job).await {
        Ok(p) => p,
        Err(err) if err.status < 500 => {
            let reason = [
                "budget",
                "connection",
                "expired",
                "saving",
                "source",
                "sensitive",
            ]
            .iter()
            .find(|s| err.message.to_lowercase().contains(**s))
            .copied()
            .unwrap_or("permission");
            let reason = match reason {
                "saving" => "privacy",
                "source" | "sensitive" => "sources",
                x => x,
            };
            run!(
                tx,
                "UPDATE automation_jobs SET status=$2,error=$3,lease_until=NULL,attempts=attempts-1 WHERE id=$1",
                key,
                if reason == "budget" {
                    "blocked"
                } else {
                    "cancelled"
                },
                reason
            );
            pause(&mut tx, u, s(&job, "rule_id"), reason).await?;
            tx.commit().await?;
            return Ok(true);
        }
        Err(err) => return Err(err),
    };
    tx.commit().await?;
    if let Ok(data) = run
        .invoke(pool, &input, model::Task::Draft(s(&job, "action")))
        .await
    {
        match deliver(pool, auth, &run, &job, &revision, &data).await {
            Ok(()) => return Ok(true),
            Err(err) => run.discard(pool, &err).await?,
        }
    }
    sqlx::query("UPDATE automation_jobs j SET lease_until=NULL,
        status=CASE WHEN l.run_status='discarded' THEN 'cancelled' WHEN l.status!='charged' THEN 'uncertain' ELSE 'failed' END,
        error=CASE WHEN l.run_status='discarded' THEN 'permission' WHEN l.status!='charged' THEN 'uncertain'
        WHEN l.failure_code='invalid_response' THEN 'invalid_output' WHEN l.failure_code IN ('unsent','invalid_output') THEN l.failure_code ELSE 'provider' END
        FROM usage_ledger l WHERE j.id=$1 AND j.debit=l.id AND l.id=$2 AND j.status='running'")
        .bind(key).bind(&run.debit).execute(pool).await?;
    Ok(true)
}

#[cfg(test)]
pub(super) async fn exercise_revocation(pool: &PgPool, auth: &Auth, rule: &str) -> Result<()> {
    // Split execution at the real dispatch boundary. A fast pause/resume
    // cannot reactivate the old job, even after its charge becomes known.
    let mut tx = pool.begin().await?;
    owner(&mut tx, "alice").await?;
    let job=one!(tx,"SELECT j.id,j.owner,j.rule_id,j.attempts+1 AS attempts,r.action,r.connection_id,r.model,
        r.grant_version,r.monthly_limit,r.monthly_unlimited,r.unit FROM automation_jobs j JOIN automation_rules r ON r.id=j.rule_id
        WHERE j.rule_id=$1 AND j.status='queued' FOR NO KEY UPDATE OF j",rule);
    assert!(!job.is_null());
    run!(tx,"UPDATE automation_jobs SET status='running',attempts=attempts+1,lease_until=clock_timestamp()+interval '3 minutes'
        WHERE id=$1",s(&job,"id"));
    let (run, revision, input) = prepare(&mut tx, auth, &job).await?;
    tx.commit().await?;
    let mut tx = pool.begin().await?;
    owner(&mut tx, "alice").await?;
    pause(&mut tx, "alice", rule, "paused").await?;
    run!(
        tx,
        "UPDATE automation_rules SET reason=NULL WHERE id=$1",
        rule
    );
    tx.commit().await?;
    let data = run
        .invoke(pool, &input, model::Task::Draft(s(&job, "action")))
        .await?;
    let rejected = deliver(pool, auth, &run, &job, &revision, &data)
        .await
        .unwrap_err();
    assert_eq!(rejected.status, 409);
    run.discard(pool, &rejected).await?;
    let mut db = pool.acquire().await?;
    let status = one!(
        db,
        "SELECT l.status,l.run_status,j.status AS job FROM usage_ledger l JOIN automation_jobs j ON j.debit=l.id WHERE l.id=$1",
        &run.debit
    );
    assert_eq!(
        status,
        json!({"status":"charged","run_status":"discarded","job":"cancelled"})
    );
    assert_eq!(
        run!(
            db,
            "SELECT id FROM automation_drafts WHERE job_id=$1",
            s(&job, "id")
        ),
        0
    );
    Ok(())
}
