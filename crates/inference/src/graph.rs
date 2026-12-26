use super::*;

pub async fn next_pending_seconds(pool: &PgPool) -> Result<Option<f64>> {
    Ok(sqlx::query_scalar(
        "SELECT extract(epoch FROM min(t)-now())::float8 FROM
        (SELECT greatest(j.run_at,p.served) t FROM
        (VALUES('extract'),('reassess'),('first'),('extra'),('backfill')) v(stage)
        CROSS JOIN LATERAL (
            SELECT run_at FROM graph_jobs WHERE status='pending' AND stage=v.stage
            ORDER BY run_at LIMIT 1
        ) j
        LEFT JOIN graph_turns p ON p.scope='blocked-stage' AND p.target=v.stage
        UNION ALL SELECT min(lease_until) FROM graph_jobs WHERE status='running') due",
    )
    .fetch_one(pool)
    .await?)
}

pub async fn cleanup(pool: &PgPool) -> Result<()> {
    let mut db = pool.begin().await?;
    // A lost lease does not prove that the provider failed to bill the call.
    run!(db,"UPDATE usage_ledger SET status=CASE WHEN status='reserved' THEN 'uncertain' ELSE status END,
        run_status='failed',failure_code='interrupted',finished_at=clock_timestamp()
        WHERE payer='official' AND run_status='running' AND created_at<now()-interval '3 minutes'");
    run!(db,"UPDATE graph_jobs j SET status=CASE WHEN l.status='charged' THEN 'failed' ELSE 'uncertain' END
        FROM usage_ledger l WHERE l.id=j.debit AND j.status='running' AND j.lease_until<now()");
    run!(
        db,
        "UPDATE public_answers SET status='failed'
        WHERE status='running' AND created_at<now()-interval '3 minutes'"
    );
    run!(
        db,
        "DELETE FROM evaluation_cache WHERE fingerprint IN
        (SELECT fingerprint FROM evaluation_cache WHERE expires_at<now() LIMIT 256)"
    );
    db.commit().await?;
    Ok(())
}

struct Request {
    job: V,
    inputs: Vec<V>,
    payload: V,
    next: Option<i32>,
    fingerprint: String,
    role: &'static str,
    debit: String,
}

async fn claim(db: &mut Db, budget: &Budget, job: V) -> Result<Option<Request>> {
    let stage = s(&job, "stage");
    let link = matches!(stage, "first" | "extra");
    let role = if link { "connector" } else { "curator" };
    let jid = s(&job, "id");
    let mut left = job.clone();
    left["id"] = job["source_ref"].clone();
    let mut inputs = vec![left];
    let mut fingerprint = String::new();
    let (payload, next) = if link {
        if job["claim_version"].is_null() {
            run!(
                db,
                "UPDATE graph_jobs SET status='obsolete' WHERE id=$1",
                jid
            );
            return Ok(None);
        }
        let candidates = candidates(db, s(&job, "source_ref"), s(&job, "claim"), &[], None).await?;
        let mut selected = None;
        for candidate in candidates.into_iter().take(3) {
            let key = digest(&json!([
                job["claim"],
                job["claim_version"],
                job["point_status"],
                job["generation"],
                candidate["claim"],
                candidate["claim_version"],
                candidate["point_status"],
                candidate["generation"],
                job["strategy"],
                budget.identity(),
                meter::MODEL["prompts"]["link"]
            ]));
            let cached = one!(
                db,
                "SELECT outcome FROM evaluation_cache WHERE fingerprint=$1 AND expires_at>now()",
                &key
            );
            if !cached.is_null() {
                if stage == "first" {
                    run!(
                        db,
                        "UPDATE graph_jobs SET status='checked',result=$2 WHERE id=$1",
                        jid,
                        s(&cached, "outcome")
                    );
                    return Ok(None);
                }
                continue;
            }
            selected = Some((candidate, key));
            break;
        }
        let Some((right, key)) = selected else {
            run!(
                db,
                "UPDATE graph_jobs SET status='no_candidate' WHERE id=$1",
                jid
            );
            return Ok(None);
        };
        fingerprint = key;
        inputs.push(right);
        (relation::payload(&inputs), None)
    } else {
        match extract::fragment(&job) {
            Ok(value) => value,
            Err(_) => {
                run!(
                    db,
                    "UPDATE graph_jobs SET status='failed',result='input_too_large' WHERE id=$1",
                    jid
                );
                return Ok(None);
            }
        }
    };
    if !fits(if link { "link" } else { "extract" }, &payload) {
        run!(
            db,
            "UPDATE graph_jobs SET status='failed',result='input_too_large' WHERE id=$1",
            jid
        );
        return Ok(None);
    }
    if let Err(e) = verify(db, role, None, &inputs).await {
        if !matches!(e.status, 403 | 409) {
            return Err(e);
        }
        run!(
            db,
            "UPDATE graph_jobs SET run_at=now()+interval '1 minute' WHERE id=$1",
            jid
        );
        return Ok(None);
    }
    let Some(debit) = budget.claim(db, jid, stage, s(&job, "author")).await? else {
        // Defer dispatch without incrementing attempts or resetting priority.
        run!(
            db,
            "UPDATE graph_jobs SET run_at=now()+interval '1 minute' WHERE id=$1",
            jid
        );
        return Ok(None);
    };
    run!(
        db,
        "UPDATE graph_jobs SET status='running',debit=$2,attempts=attempts+1,
        lease_until=clock_timestamp()+interval '3 minutes' WHERE id=$1",
        jid,
        &debit
    );
    run!(db,"INSERT INTO graph_turns(scope,target,served) VALUES
        ('author',$1,clock_timestamp()),('source',$2,clock_timestamp()),('stage',$3,clock_timestamp())
        ON CONFLICT(scope,target) DO UPDATE SET served=excluded.served",
        s(&job,"author"),s(&job,"source_ref"),stage);
    Ok(Some(Request {
        job,
        inputs,
        payload,
        next,
        fingerprint,
        role,
        debit,
    }))
}

async fn publish(pool: &PgPool, req: &Request, call: &Completion) -> Result<()> {
    let output = call
        .result
        .as_ref()
        .ok_or_else(|| Problem::new(502, "Inference unavailable"))?;
    let mut db = pool.begin().await?;
    verify(&mut db, req.role, None, &req.inputs).await?;
    let jid = s(&req.job, "id");
    check(
        run!(
            db,
            "SELECT id FROM graph_jobs WHERE id=$1 AND status='running' AND debit=$2
        AND lease_until>clock_timestamp() FOR UPDATE",
            jid,
            &req.debit
        ) == 1,
        409,
        "Job superseded",
    )?;
    let (status, decision) = if req.inputs.len() == 2 {
        let outcome =
            relation::publish(&mut db, &req.inputs, output, &req.fingerprint, &req.debit).await?;
        if req.job["stage"] == "extra" && int(&req.job, "part") == 0 {
            run!(db,"INSERT INTO graph_jobs(source_ref,generation,stage,part,claim,strategy,input_key,first_at)
                SELECT source_ref,generation,stage,1,claim,strategy,input_key,first_at FROM graph_jobs WHERE id=$1
                ON CONFLICT DO NOTHING",jid);
        }
        ("checked", Some(outcome))
    } else {
        extract::publish(&mut db, &req.job, &req.payload, output, req.next).await?;
        ("done", None)
    };
    run!(
        db,
        "UPDATE graph_jobs SET status=$2,result=$3 WHERE id=$1",
        jid,
        status,
        decision
    );
    finish(&mut db, &req.debit, "succeeded", None).await?;
    db.commit().await?;
    Ok(())
}

pub async fn step(pool: &PgPool, budget: &Budget) -> Result<bool> {
    if !budget.ready() {
        return Ok(false);
    }
    let mut db = pool.begin().await?;
    let mut job = V::Null;
    // Reserve regular service for extraction and first checks. Only explicit
    // demand creates extra jobs. Never run them ahead of an unserved first pass.
    let stages:Vec<String>=sqlx::query_scalar("SELECT v.stage FROM (VALUES
        ('reassess',0),('extract',1),('first',1),('extra',2),('backfill',3)) v(stage,priority)
        LEFT JOIN graph_turns t ON t.target=v.stage AND t.scope='stage'
        WHERE EXISTS (SELECT 1 FROM graph_jobs j WHERE j.status='pending' AND j.stage=v.stage AND j.run_at<=now())
        AND NOT EXISTS (SELECT 1 FROM graph_turns p WHERE p.scope='blocked-stage' AND p.target=v.stage AND p.served>now())
        ORDER BY priority,t.served NULLS FIRST,v.stage").fetch_all(&mut *db).await?;
    for stage in stages {
        job = one!(db, include_str!("../sql/claim.sql"), stage);
        if !job.is_null() {
            break;
        }
    }
    if job.is_null() {
        return Ok(false);
    }
    let request = claim(&mut db, budget, job).await?;
    db.commit().await?;
    let Some(req) = request else {
        return Ok(true);
    };
    let call = budget
        .call(s(&req.job, "stage"), &req.payload, || {
            if req.inputs.len() == 2 {
                relation::demo(&req.payload)
            } else {
                extract::demo(&req.payload)
            }
        })
        .await;
    settle(pool, &req.debit, &call).await?;
    if let Err(e) = publish(pool, &req, &call).await {
        let mut db = pool.begin().await?;
        let discarded = matches!(e.status, 403 | 409);
        run!(db,"UPDATE graph_jobs SET status=CASE WHEN $3 THEN 'uncertain'
            WHEN attempts>=3 THEN 'failed' ELSE 'pending' END,run_at=now()+interval '1 minute'*attempts
            WHERE id=$1 AND debit=$2 AND status='running'",s(&req.job,"id"),&req.debit,budget.unknown(&call));
        let _ = finish(
            &mut db,
            &req.debit,
            if discarded { "discarded" } else { "failed" },
            call.failure.or(Some("output_rejected")),
        )
        .await;
        db.commit().await?;
        if e.status == 500 {
            return Err(e);
        }
    }
    Ok(true)
}
