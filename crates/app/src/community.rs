use super::*;
use symbia_domain::source_key;

pub async fn item(db: &mut Db, target: &str) -> Result<V> {
    symbia_postgres::items(db, Some(&[target.to_owned()]))
        .await?
        .pop()
        .ok_or_else(|| Problem::new(404, "Content unavailable"))
}
pub async fn lock(db: &mut Db, t: &str) -> Result<V> {
    run!(db, "SELECT id FROM items WHERE id=$1 FOR UPDATE", t);
    item(db, t).await
}
pub async fn notify(
    db: &mut Db,
    t: &str,
    msg: &str,
    actor: Option<&str>,
    question: Option<&str>,
    comment: Option<&str>,
) -> Result<()> {
    run!(
        db,
        include_str!("../sql/notify.sql"),
        t,
        msg,
        actor,
        question,
        comment
    );
    Ok(())
}
async fn snapshot(db: &mut Db, t: &str, u: &str, reason: &str) -> Result<()> {
    run!(
        db,
        "INSERT INTO revisions(item,version,title,body,conditions,status,actor,reason) SELECT id,version,title,body,conditions,status,$2,$3 FROM items WHERE id=$1",
        t,
        u,
        reason
    );
    Ok(())
}

pub async fn create(db: &mut Db, u: &str, d: &V, agent: Option<&str>) -> Result<V> {
    let questions = list(&d["questions"]);
    check(
        !s(d, "body").is_empty() || !questions.is_empty(),
        400,
        "Write content or ask a question",
    )?;
    let t = &id();
    run!(
        db,
        "INSERT INTO items(id,title,body,author,agent,conditions,tags,invite)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        t,
        s(d, "title"),
        s(d, "body"),
        u,
        agent,
        s(d, "conditions"),
        unique(&d["tags"]),
        s(d, "invite")
    );
    for question in &questions {
        super::questions::add(db, u, t, question).await?;
    }
    let mut practices = unique(&d["practiceIds"]);
    practices.sort();
    for p in practices {
        let r = one!(
            db,
            "SELECT id FROM practices WHERE id=$1 AND NOT withdrawn FOR UPDATE",
            &p
        );
        check(!r.is_null(), 404, "Public experience unavailable")?;
        run!(
            db,
            "INSERT INTO practice_links(practice,item,version,cited) VALUES($1,$2,1,true)",
            &p,
            t
        );
    }
    if agent.is_none() {
        run!(
            db,
            "INSERT INTO notices(id,owner,item,message) SELECT gen_random_uuid()::text,owner,$1,'关注的作者发布了新帖 · New post from a creator you follow' FROM marks WHERE target=$2 AND kind='creator' AND owner<>$2",
            t,
            u
        );
    }
    let author = agent.unwrap_or(u);
    snapshot(db, t, author, "初次发布 / Published").await?;
    super::graph::link(db, t, 1, d).await?;
    audit(db, author, "create", t).await?;
    if d["links"]
        .as_array()
        .is_some_and(|links| links.iter().any(|l| l["purpose"] == "evidence"))
    {
        notify(
            db,
            t,
            "新增关联内容 · New related contribution",
            None,
            None,
            None,
        )
        .await?;
    }
    item(db, t).await
}

pub async fn revise(db: &mut Db, u: &str, t: &str, d: &V) -> Result<()> {
    let status = s(d, "status");
    let withdrawn = status == "withdrawn";
    let next = sqlx::query_scalar::<_, i32>(
        "UPDATE items SET title=COALESCE($2,title),body=COALESCE($3,body),conditions=COALESCE($4,conditions),
            status=$5,version=version+1,updated_at=now()
         WHERE id=$1 AND status NOT IN ('withdrawn','draft') RETURNING version",
    )
    .bind(t)
    .bind(d["title"].as_str())
    .bind(d["body"].as_str())
    .bind(d["conditions"].as_str())
    .bind(status)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(|| Problem::new(404, "Content unavailable"))?;
    snapshot(db, t, u, s(d, "reason")).await?;
    audit(db, u, &format!("review:{status}"), t).await?;
    super::graph::carry_links(db, t, next, d).await?;
    notify(
        db,
        t,
        &format!("内容已修订 · Revision {next}"),
        None,
        None,
        None,
    )
    .await?;
    if withdrawn {
        run!(db, "DELETE FROM item_images WHERE item=$1", t);
        run!(
            db,
            "UPDATE tasks SET status='rejected' WHERE item=$1 AND status NOT IN ('accepted','rejected')",
            t
        );
    }
    Ok(())
}
async fn trial(db: &mut Db, i: &V, d: &V) -> Result<()> {
    check(
        i["version"] == d["expectedVersion"],
        409,
        "Content changed. Review the current revision.",
    )?;
    check(
        run!(
            db,
            "SELECT version FROM revisions WHERE item=$1 AND version=$2 AND status NOT IN ('draft','withdrawn')",
            s(i, "id"),
            int(d, "usedVersion")
        ) > 0,
        400,
        "Invalid trial revision",
    )
}
async fn task(db: &mut Db, t: &str, title: String) -> Result<()> {
    let task_id = id();
    run!(
        db,
        "INSERT INTO tasks(id,item,title) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
        &task_id,
        t,
        title
    );
    Ok(())
}
// Only explicit, current claim targets can change a point's review state.
// An unscoped failure still creates a task; it never rewrites the article.
async fn check_target(db: &mut Db, i: &V, d: &V) -> Result<()> {
    let Some(claim) = d["claimId"].as_str() else {
        return Ok(());
    };
    check(
        int(d, "usedVersion").is_none_or(|used| Some(used) == int(i, "version")),
        409,
        "Select a point on the tested version",
    )?;
    check(
        run!(
            db,
            "SELECT c.id FROM claims c JOIN source_refs s ON c.source_ref=s.id
        WHERE c.id=$1 AND s.item=$2 AND EXISTS(SELECT FROM live_claims WHERE id=c.id)
        FOR UPDATE OF c",
            claim,
            s(i, "id")
        ) == 1,
        409,
        "Point unavailable on this content",
    )
}
async fn review_outcome(db: &mut Db, i: &V, u: &str, outcome: &str, d: &V) -> Result<()> {
    let t = s(i, "id");
    if matches!(outcome, "challenge" | "failure") {
        let version = int(d, "usedVersion")
            .or(int(i, "version"))
            .ok_or_else(Problem::invalid)?;
        let target = if let Some(claim) = d["claimId"].as_str() {
            run!(
                db,
                "UPDATE claims SET status='disputed',version=version+1 WHERE id=$1 AND status<>'disputed'",
                claim
            );
            format!(" · {claim}")
        } else {
            String::new()
        };
        task(
            db,
            t,
            format!("复核反例并提出修订 · Reconcile counterevidence v{version}{target}"),
        )
        .await?;
    }
    notify(db, t, "收到新的使用反馈 · New outcome", Some(u), None, None).await
}
pub async fn feedback(db: &mut Db, u: &str, d: &V) -> Result<V> {
    let t = s(d, "itemId");
    let current = lock(db, t).await?;
    let used = int(d, "usedVersion");
    if used.is_some() {
        trial(db, &current, d).await?;
    }
    check_target(db, &current, d).await?;
    let source = source_key(d["source"].as_str(), u)?;
    let eid = id();
    let outcome = s(d, "outcome");
    if run!(
        db,
        "INSERT INTO evidence(id,item,author,source,outcome,body,used_version,linked_version,claim_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING",
        &eid,
        t,
        u,
        source,
        outcome,
        s(d, "body"),
        used,
        int(&current, "version"),
        d["claimId"].as_str()
    ) == 0
    {
        return Ok(json!({"ok":true,"duplicate":true}));
    }
    review_outcome(db, &current, u, outcome, d).await?;
    audit(db, u, &format!("outcome:{outcome}"), t).await?;
    Ok(json!({"ok":true,"id":eid}))
}

pub async fn practice(db: &mut Db, u: &str, d: &V) -> Result<V> {
    let entry = &d["entry"];
    let mut targets = unique(&d["itemIds"]);
    targets.sort();
    let mut versions = HashMap::new();
    for trial in d["versions"].as_array().into_iter().flatten() {
        let k = s(trial, "itemId");
        check(
            targets.iter().any(|t| t == k) && versions.insert(k, trial).is_none(),
            400,
            "Invalid trial targets",
        )?;
    }
    safe_summary(entry)?;
    safe_summary(&d["source"])?;
    let source = source_key(d["source"].as_str(), u)?;
    let record = id();
    run!(
        db,
        "INSERT INTO practices(id,author,entry,source) VALUES($1,$2,$3,$4)",
        &record,
        u,
        entry,
        source
    );
    for t in targets {
        let current = lock(db, &t).await?;
        let v = versions.get(t.as_str()).copied().unwrap_or(&V::Null);
        let used = int(v, "usedVersion");
        let evidence = v["evidenceId"].as_str();
        let outcome = s(entry, "outcome");
        if !v.is_null() {
            trial(db, &current, v).await?;
            check_target(db, &current, v).await?;
        }
        if let Some(e) = evidence {
            check(
                run!(
                    db,
                    "SELECT id FROM evidence WHERE id=$1 AND item=$2 AND author=$3 AND used_version=$4 AND outcome=$5 AND claim_id IS NOT DISTINCT FROM $6",
                    e,
                    &t,
                    u,
                    used,
                    outcome,
                    v["claimId"].as_str()
                ) > 0,
                400,
                "Feedback must match the author, item, trial revision and outcome",
            )?;
        }
        run!(
            db,
            "INSERT INTO practice_links(practice,item,version,used_version,evidence_id,claim_id) VALUES($1,$2,$3,$4,$5,$6)",
            &record,
            &t,
            int(&current, "version"),
            used,
            evidence,
            v["claimId"].as_str()
        );
        if evidence.is_none() {
            review_outcome(db, &current, u, outcome, v).await?;
        }
    }
    Ok(json!({"id":record}))
}
pub async fn withdraw(db: &mut Db, a: &Actor<'_>, t: &str) -> Result<V> {
    check(
        run!(
            db,
            "UPDATE practices SET withdrawn=true WHERE id=$1 AND (author=$2 OR $3) AND NOT withdrawn",
            t,
            a.owner,
            a.admin
        ) > 0,
        404,
        "Public experience unavailable",
    )?;
    for row in rows!(
        db,
        "SELECT i.id,i.version,l.cited FROM items i JOIN practice_links l ON i.id=l.item WHERE l.practice=$1 AND i.status NOT IN ('withdrawn','draft') ORDER BY i.id",
        t
    ) {
        let target = s(&row, "id");
        notify(
            db,
            target,
            "关联实践已撤回 · Linked experience withdrawn",
            Some(a.owner),
            None,
            None,
        )
        .await?;
        if row["cited"] == true {
            task(
                db,
                target,
                format!(
                    "复核撤回实践的影响 · Recheck withdrawn evidence v{}",
                    row["version"]
                ),
            )
            .await?;
        }
    }
    Ok(ok())
}
