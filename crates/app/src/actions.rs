use super::*;
use community::*;

async fn marks(db: &mut Db, u: &str, d: &V) -> Result<()> {
    let (k, t) = (s(d, "kind"), s(d, "target"));
    if d["enabled"] == true {
        match k {
            "creator" => {
                check(t != u, 400, "You cannot follow yourself")?;
                check(
                    run!(
                        db,
                        "SELECT id FROM users WHERE id=$1 AND NOT banned AND (EXISTS(SELECT FROM items WHERE author=$1 AND status NOT IN ('draft','withdrawn')) OR EXISTS(SELECT FROM comments c JOIN items i ON c.item=i.id WHERE c.author=$1 AND i.status NOT IN ('draft','withdrawn')) OR EXISTS(SELECT FROM practices WHERE author=$1 AND NOT withdrawn))",
                        t
                    ) > 0,
                    404,
                    "Creator unavailable",
                )?;
            }
            _ => {
                item(db, t).await?;
            }
        }
        run!(
            db,
            "INSERT INTO marks VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
            u,
            k,
            t
        );
    } else {
        run!(
            db,
            "DELETE FROM marks WHERE owner=$1 AND kind=$2 AND target=$3",
            u,
            k,
            t
        );
    }
    Ok(())
}
async fn admin(db: &mut Db, u: &str, d: &V) -> Result<()> {
    let (action, t) = (s(d, "action"), s(d, "target"));
    let n = match action {
        "resolve" => run!(db, "UPDATE reports SET status='resolved' WHERE id=$1", t),
        "promote" => run!(
            db,
            "UPDATE users SET role='admin' WHERE id=$1 AND NOT banned AND id!='symbia'",
            t
        ),
        "enable" | "disable" => {
            run!(
                db,
                "UPDATE agents SET enabled=$2 WHERE id=$1",
                t,
                action == "enable"
            )
        }
        _ => {
            check(t != u, 403, "Cannot ban yourself")?;
            run!(
                db,
                "UPDATE users SET banned=$2,model_policy_revision=model_policy_revision+1 WHERE id=$1 AND id!='symbia' AND role!='admin'",
                t,
                action == "ban"
            )
        }
    };
    check(n > 0, 404, "Target unavailable")?;
    audit(db, u, action, t).await
}
async fn tasks(db: &mut Db, a: &Actor<'_>, r: &Action<'_>) -> Result<()> {
    let (u, t, d) = (a.owner, r.target, r.data);
    let op = r.route.rsplit('/').next().unwrap_or("");
    let row = one!(db, "SELECT * FROM tasks WHERE id=$1 FOR UPDATE", t);
    let mut label = op;
    match op {
        "claim" => check(
            run!(
                db,
                "UPDATE tasks SET owner=$1,status='claimed' WHERE id=$2 AND (status='open' OR (status='claimed' AND owner=$1))",
                u,
                t
            ) > 0,
            409,
            "Task unavailable",
        )?,
        "release" => {
            check(!row.is_null(), 404, "Task unavailable")?;
            check(row["status"] == "claimed", 409, "Task not claimed")?;
            check(
                row["owner"] == u,
                403,
                "Only the claimant can release this task",
            )?;
            run!(
                db,
                "UPDATE tasks SET owner=NULL,status='open',claim_revision=claim_revision+1 WHERE id=$1",
                t
            );
        }
        "submit" => {
            check(row["owner"] == u, 403, "Claim this task first")?;
            if row["status"] == "submitted"
                && ["result", "challenge", "source"]
                    .iter()
                    .all(|&k| row[k] == d[k])
            {
                return Ok(());
            }
            check(row["status"] == "claimed", 409, "Task closed")?;
            run!(
                db,
                "UPDATE tasks SET result=$2,status='submitted',challenge=$3,source=$4 WHERE id=$1",
                t,
                s(d, "result"),
                d["challenge"] == true,
                d["source"].as_str()
            );
        }
        "review" => {
            check(a.admin, 403, "Moderator required")?;
            check(row["status"] == "submitted", 409, "Submission unavailable")?;
            check(row["owner"] != u, 403, "Independent reviewer required")?;

            let accepted = d["accept"] == true;
            if accepted {
                let owner = s(&row, "owner");
                let target = s(&row, "item");
                lock(db, target).await?;
                if row["challenge"] == true || !row["source"].is_null() {
                    let source = row["source"]
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| format!("item:{target}"));
                    feedback(db,owner,&json!({"itemId":target,"outcome":if row["challenge"]==true{"challenge"}else{"reference"},"body":row["result"],"source":source})).await?;
                }
                run!(
                    db,
                    "INSERT INTO comments(id,item,author,agent,body) VALUES($1,$2,$3,$4,$5)",
                    id(),
                    target,
                    owner,
                    Option::<&str>::None,
                    s(&row, "result")
                );
                notify(
                    db,
                    target,
                    "成员核验已收录 · Member review accepted",
                    None,
                    None,
                    None,
                )
                .await?;
            }
            run!(
                db,
                "UPDATE tasks SET status=$2 WHERE id=$1",
                t,
                if accepted { "accepted" } else { "rejected" }
            );
            label = if accepted { "accept" } else { "reject" };
        }
        _ => return Err(Problem::new(404, "Not found")),
    }
    audit(db, u, label, t).await
}

pub async fn apply(db: &mut Db, a: &Actor<'_>, r: &Action<'_>) -> Result<V> {
    let (u, t, d) = (a.owner, r.target, r.data);
    check(a.session, 403, "Confirm public actions in Symbia")?;
    if r.route == "/outcomes"
        && ["usedVersion", "expectedVersion", "confirmed"]
            .iter()
            .any(|&k| !d[k].is_null())
    {
        check(
            d["confirmed"] == true
                && d["usedVersion"].is_number()
                && d["expectedVersion"].is_number(),
            400,
            "Confirm the tried and current revisions",
        )?;
        safe_summary(d)?;
    }
    let key = r.key.filter(|k| !k.is_empty());
    if let Some(k) = key {
        check(k.encode_utf16().count() <= 180, 400, "Invalid request")?;
        let path = r.route.replace("{id}", ":id");
        let signature = digest(&json!([path, t, d]));
        run!(
            db,
            "INSERT INTO requests(owner,key,signature) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
            u,
            k,
            &signature
        );
        let prev = one!(
            db,
            "SELECT signature,response FROM requests WHERE owner=$1 AND key=$2 FOR UPDATE",
            u,
            k
        );
        check(
            prev["signature"] == signature,
            409,
            "Idempotency key reused",
        )?;
        if let Some(raw) = prev["response"].as_str() {
            let cached: V = serde_json::from_str(raw).map_err(|_| Problem::unavailable())?;
            if let Some(target) = cached["itemId"].as_str() {
                return Ok(json!({"item":item(db,target).await?}));
            }
            return Ok(cached);
        }
    }
    let mut result = ok();
    match r.route {
        "/items" => {
            let mut created = create(db, u, d, None).await?;
            if d["images"] != json!([]) {
                symbia_images::attach(db, &mut created, &d["images"]).await?;
            }
            result = json!({"item":created});
        }
        "/items/{id}/edit" => {
            let current = one!(
                db,
                "SELECT author,version FROM items WHERE id=$1 AND status='published' AND agent IS NULL FOR UPDATE",
                t
            );
            check(!current.is_null(), 404, "Content unavailable")?;
            check(current["author"] == u, 403, "Author required")?;
            check(
                current["version"] == d["expectedVersion"],
                409,
                "Content changed. Review the current revision.",
            )?;
            // The review path snapshots the revision, invalidates old claims,
            // carries or replaces links and notifies readers. Authors cannot set
            // moderation fields or change attribution through this endpoint.
            let revision = json!({
                "title":d["title"], "body":d["body"], "links":d["links"], "status":"published",
                "reason":"作者修改 / Edited by author"
            });
            revise(db, u, t, &revision).await?;
            let mut updated = item(db, t).await?;
            symbia_images::attach(db, &mut updated, &d["images"]).await?;
            result = json!({"item":updated});
        }
        "/items/{id}/questions" | "/questions/{id}/status" | "/questions/{id}/follow" => {
            result = super::questions::act(db, a, r).await?;
        }
        "/claims/{id}/review" => result = super::graph::review(db, a, t, d).await?,
        "/items/{id}/comments" => {
            lock(db, t).await?;
            let parent = d["parent"].as_str();
            let mut question = d["questionId"].as_str().map(str::to_owned);
            if let Some(p) = parent {
                let thread = one!(
                    db,
                    "SELECT question_id FROM comments WHERE id=$1 AND item=$2",
                    p,
                    t
                );
                check(!thread.is_null(), 400, "Reply must belong to this content")?;
                check(
                    question.is_none() || thread["question_id"] == d["questionId"],
                    400,
                    "Cannot switch questions in a thread",
                )?;
                question = thread["question_id"].as_str().map(str::to_owned);
            } else if let Some(q) = &question {
                check(
                    run!(db, "SELECT id FROM questions WHERE id=$1 AND item=$2", q, t) == 1,
                    400,
                    "Question belongs to another item",
                )?;
            }
            let cid = id();
            let body = s(d, "body");
            run!(
                db,
                "INSERT INTO comments(id,item,author,agent,body,parent,question_id) VALUES($1,$2,$3,$4,$5,$6,$7)",
                &cid,
                t,
                u,
                Option::<&str>::None,
                body,
                parent,
                &question
            );
            notify(
                db,
                t,
                if parent.is_some() {
                    "收到新回复 · New reply"
                } else if question.is_some() {
                    "问题收到回答 · New answer"
                } else {
                    "收到新讨论 · New comment"
                },
                Some(u),
                question.as_deref(),
                Some(&cid),
            )
            .await?;
            result = json!({"ok":true,"id":cid});
        }
        "/claims/{id}/corrections" => result = super::graph::correct(db, a, t, d).await?,
        "/concepts/{id}/split" => result = super::graph::split(db, a, t, d).await?,
        "/items/{id}/review" => {
            let old = one!(
                db,
                "SELECT author FROM items WHERE id=$1 AND status NOT IN ('draft','withdrawn') FOR UPDATE",
                t
            );
            check(!old.is_null(), 404, "Content unavailable")?;
            check(
                a.admin
                    || (a.session
                        && old["author"] == u
                        && d["status"] == "withdrawn"
                        && d.as_object().is_some_and(|o| o.len() == 2)),
                403,
                "Moderator required",
            )?;
            revise(db, u, t, d).await?;
        }
        "/marks" => marks(db, u, d).await?,
        "/reports" => {
            item(db, s(d, "itemId")).await?;
            run!(
                db,
                "INSERT INTO reports(id,actor,item,reason) VALUES($1,$2,$3,$4)",
                id(),
                u,
                s(d, "itemId"),
                s(d, "reason")
            );
        }
        "/notifications/read" => {
            run!(db, "UPDATE notices SET seen=true WHERE owner=$1", u);
        }
        "/outcomes" => {
            check(
                d["outcome"] != "challenge" || !s(d, "body").is_empty(),
                422,
                "Please describe counterevidence",
            )?;
            result = feedback(db, u, d).await?;
        }
        "/practices" => result = practice(db, u, d).await?,
        "/practices/{id}/withdraw" => result = withdraw(db, a, t).await?,
        "/public-answers/{id}/withdraw" => {
            check(
                run!(
                    db,
                    "UPDATE public_answers SET status='withdrawn',body=NULL WHERE id=$1 AND (requester=$2 OR $3) AND status IN ('published','running')",
                    t,
                    u,
                    a.admin
                ) > 0,
                404,
                "Public answer unavailable",
            )?;
            audit(db, u, "withdraw-answer", t).await?;
        }
        "/admin" => {
            check(a.admin, 403, "Moderator required")?;
            admin(db, u, d).await?;
        }
        p if p.starts_with("/tasks/") => tasks(db, a, r).await?,
        _ => return Err(Problem::new(503, "Operation unavailable on this instance")),
    }
    if let Some(k) = key {
        let cache = if result.get("item").is_some() {
            json!({"itemId":result["item"]["id"]})
        } else {
            result.clone()
        };
        run!(
            db,
            "UPDATE requests SET response=$3 WHERE owner=$1 AND key=$2",
            u,
            k,
            cache.to_string()
        );
    }
    Ok(result)
}
