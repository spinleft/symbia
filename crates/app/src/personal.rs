use super::*;
use symbia_domain::terms;

pub async fn alerts(db: &mut Db, owner: &str, after: &str) -> Result<V> {
    check(
        after.len() <= 100
            && after
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_'),
        400,
        "Invalid request",
    )?;
    let mut rows = rows!(db, include_str!("../sql/alerts.sql"), owner, after, 21_i64);
    let next = if rows.len() > 20 {
        rows.truncate(20);
        rows[19]["attemptId"].clone()
    } else {
        V::Null
    };
    for r in &mut rows {
        let current = terms(s(r, "conditions"));
        let mine = terms(&format!("{} {}", s(r, "mine"), s(r, "control")));
        let kind = if current.is_empty() || mine.is_empty() {
            "unknown"
        } else if mine.is_disjoint(&current) {
            "different"
        } else {
            "overlap"
        };
        let action = if r["currentVersion"].is_null() {
            "pause"
        } else if kind == "different" {
            "compare"
        } else {
            "repeat"
        };
        let (mut best, mut step) = (0, V::Null);
        if action == "repeat" {
            for (index, record) in r["steps"].as_array().into_iter().flatten().enumerate() {
                let score = terms(&format!(
                    "{} {}",
                    s(record, "action"),
                    s(record, "observation")
                ))
                .intersection(&current)
                .count();
                if score > best {
                    best = score;
                    step = json!(index + 1);
                }
            }
        }
        for k in ["mine", "control", "steps"] {
            r.as_object_mut().unwrap().remove(k);
        }
        r["action"] = json!(action);
        r["match"] = json!(kind);
        r["step"] = step;
    }
    Ok(json!({"alerts":rows,"nextAfter":next}))
}
pub async fn search(db: &mut Db, u: &str, d: &V, attempts: bool) -> Result<V> {
    let offset = int(d, "offset").unwrap_or(0);
    let (name, mut entries) = if attempts {
        (
            "attempts",
            rows!(
                db,
                include_str!("../sql/attempts.sql"),
                u,
                d["id"].as_str(),
                d["itemId"].as_str(),
                s(d, "query"),
                offset
            ),
        )
    } else {
        let q = symbia_postgres::expanded(s(d, "query"), &list(&d["alternatives"]));
        let conditions = symbia_postgres::expanded(s(d, "conditions"), &[]);
        (
            "experiences",
            rows!(
                db,
                include_str!("../sql/experiences.sql"),
                u,
                q,
                conditions,
                offset
            ),
        )
    };
    let next = (entries.len() > 20).then_some(offset + 20);
    entries.truncate(20);
    Ok(json!({(name):entries,"nextOffset":next}))
}

pub async fn action(db: &mut Db, actor: &Actor<'_>, request: &Action<'_>) -> Result<V> {
    let (u, d, t) = (actor.owner, request.data, request.target);
    check(
        actor.space == "personal" && d.get("space").is_none_or(|v| v == "personal"),
        403,
        "Connection space mismatch",
    )?;
    if !actor.session && matches!(request.route, "/experiences/search" | "/experiences") {
        super::proposals::check_grant(
            db,
            actor,
            if request.route == "/experiences" {
                "experience:write"
            } else {
                "experience:read"
            },
        )
        .await?;
    }
    let user = one!(
        db,
        "SELECT experience_mode AS mode,model_policy_revision::text AS revision FROM users WHERE id=$1 FOR UPDATE",
        u
    );
    let mode = s(&user, "mode");
    check(
        d.get("experienceRevision")
            .is_none_or(|r| *r == user["revision"]),
        409,
        "Privacy settings changed",
    )?;
    if matches!(
        request.route,
        "/experiences/{id}" | "/experiences/{id}/edit"
    ) && let Some(expected) = d.get("expectedRevision")
    {
        let current = one!(
            db,
            "SELECT revision FROM experiences WHERE owner=$1 AND id=$2 FOR UPDATE",
            u,
            t
        );
        check(!current.is_null(), 404, "Experience unavailable")?;
        check(current["revision"] == *expected, 412, "Experience changed")?;
    }
    match request.route {
        "/experiences/mode" => {
            let m = s(d, "mode");
            // A repeated save must not invalidate an active knowledge grant.
            if m == mode {
                return Ok(json!({"mode":mode,"experienceRevision":user["revision"]}));
            }
            let revision: String = sqlx::query_scalar(
                "UPDATE users SET experience_mode=$2,model_policy_revision=model_policy_revision+1 WHERE id=$1
                 RETURNING model_policy_revision::text",
            )
            .bind(u).bind(m).fetch_one(&mut *db).await?;
            if m == "off" {
                run!(
                    db,
                    "UPDATE automation_rules SET reason='privacy' WHERE owner=$1",
                    u
                );
                run!(
                    db,
                    "UPDATE automation_jobs SET status='cancelled',error='privacy',lease_until=NULL WHERE owner=$1 AND status IN ('queued','running')",
                    u
                );
            }
            Ok(json!({"mode":m,"experienceRevision":revision}))
        }
        "/experiences/{id}" | "/attempts/{id}" => {
            let removed = if request.route.starts_with("/experiences") {
                run!(db, "DELETE FROM experiences WHERE owner=$1 AND id=$2", u, t)
            } else {
                run!(db, "DELETE FROM attempts WHERE owner=$1 AND id=$2", u, t)
            };
            check(
                removed == 1,
                404,
                if request.route.starts_with("/experiences") {
                    "Experience unavailable"
                } else {
                    "Attempt unavailable"
                },
            )?;
            Ok(ok())
        }
        "/attempts/search" | "/experiences/search" => {
            search(db, u, d, request.route.starts_with("/attempts")).await
        }
        "/attempts/{id}/tracking" => {
            let row = one!(
                db,
                "SELECT status,track_after::text FROM attempts WHERE id=$1 AND owner=$2 FOR UPDATE",
                t,
                u
            );
            check(!row.is_null(), 404, "Attempt unavailable")?;
            if d["enabled"] == false {
                run!(db, "UPDATE attempts SET track_after=NULL WHERE id=$1", t);
                return Ok(json!({"tracking":false}));
            }
            check(
                mode != "off" && row["status"] != "cancelled",
                403,
                "Tracking unavailable",
            )?;
            if d["enabled"] == true {
                run!(
                    db,
                    "UPDATE attempts SET track_after=(SELECT value FROM change_clock) WHERE id=$1 AND track_after IS NULL",
                    t
                );
            } else {
                check(!row["track_after"].is_null(), 409, "Tracking disabled")?;
                let cursor = s(d, "seenThrough")
                    .parse::<i64>()
                    .map_err(|_| Problem::invalid())?;
                check(
                    run!(
                        db,
                        "UPDATE attempts SET track_after=greatest(track_after,$2) WHERE id=$1 AND $2 <= (SELECT value FROM change_clock)",
                        t,
                        cursor
                    ) > 0,
                    400,
                    "Invalid cursor",
                )?;
            }
            Ok(json!({"tracking":true}))
        }
        "/experiences" | "/experiences/{id}/edit" => {
            check(
                mode == "private" || (mode == "manual" && actor.session),
                403,
                "Experience saving disabled",
            )?;
            let event = d["eventId"].as_str().map(|v| digest(&json!(v)));
            let mut note = d.clone();
            // Consent versions are preconditions, never part of the saved
            // content. Keep existing external event receipts replayable.
            note.as_object_mut()
                .unwrap()
                .shift_remove("experienceRevision");
            let signature = digest(&note);
            if let Some(ref ev) = event {
                let prior = one!(
                    db,
                    "SELECT signature,experience FROM experience_events
                    WHERE owner=$1 AND space=$2 AND connection=$3 AND event_hash=$4",
                    u,
                    "personal",
                    actor.connection,
                    ev
                );
                if !prior.is_null() {
                    // The schema now defaults space in schema order. Before
                    // 017 an omitted space stayed absent for a session or
                    // was appended after eventId for an external client.
                    let matches = prior["signature"] == signature || {
                        note.as_object_mut().unwrap().shift_remove("space");
                        if !actor.session {
                            note["space"] = json!("personal");
                        }
                        prior["signature"] == digest(&note)
                    };
                    check(matches, 409, "Event changed. Assign a new event ID.")?;
                    check(
                        !prior["experience"].is_null(),
                        409,
                        "Experience has been deleted",
                    )?;
                    return Ok(if actor.can_read_experiences {
                        json!({"saved":true,"duplicate":true})
                    } else {
                        json!({"saved":true})
                    });
                }
            }
            note.as_object_mut().unwrap().remove("eventId");
            note.as_object_mut().unwrap().remove("expectedRevision");
            let mut receipt = save_note(
                db,
                u,
                t,
                &note,
                if actor.session { "manual" } else { "mcp" },
            )
            .await?;
            if let Some(ev) = event {
                run!(db,"INSERT INTO experience_events(owner,space,connection,event_hash,signature,experience)
                     VALUES($1,$2,$3,$4,$5,$6)",u,"personal",actor.connection,ev,signature,s(&receipt,"id"));
            }
            // A write-only credential cannot probe for matching private records.
            if !actor.can_read_experiences {
                return Ok(json!({"saved":true}));
            }
            if !actor.session {
                receipt.as_object_mut().unwrap().remove("id");
            }
            Ok(receipt)
        }
        "/attempts" | "/attempts/{id}/record" => {
            check(mode != "off", 403, "Private saving disabled")?;
            save_attempt(db, u, t, d, request.key).await
        }
        _ => Err(Problem::new(404, "Not found")),
    }
}

pub async fn save_note(db: &mut Db, u: &str, t: &str, d: &V, origin: &str) -> Result<V> {
    check(
        d.get("space").is_none_or(|v| v == "personal"),
        400,
        "Invalid experience library",
    )?;
    let mut sanitized = d.clone();
    sanitized
        .as_object_mut()
        .ok_or_else(Problem::invalid)?
        .remove("space");
    safe_summary(&sanitized)?;
    let (title, summary, conditions, outcome) = (
        s(d, "title"),
        s(d, "summary"),
        s(d, "conditions"),
        s(d, "outcome"),
    );
    let details = d.get("details").cloned().unwrap_or(json!({}));
    let mut fields = vec![
        json!(title),
        json!(summary),
        json!(conditions),
        json!(outcome),
    ];
    if details != json!({}) {
        fields.push(details.clone())
    }
    let hash = digest(&V::Array(fields));
    if !t.is_empty() {
        let existing = one!(
            db,
            "SELECT id FROM experiences WHERE owner=$1 AND fingerprint=$2 AND space='personal'",
            u,
            &hash
        );
        check(
            existing.is_null() || existing["id"] == t,
            409,
            "Experience already exists",
        )?;
        let old = one!(
            db,
            "SELECT title,summary,conditions,outcome FROM experiences WHERE owner=$1 AND id=$2",
            u,
            t
        );
        check(!old.is_null(), 404, "Experience unavailable")?;
        if existing.is_null() {
            run!(
                db,
                "UPDATE experiences SET revision=revision+1,title=$3,summary=$4,conditions=$5,outcome=$6,fingerprint=$7,origin='manual',details=$8 WHERE owner=$1 AND id=$2",
                u,
                t,
                title,
                summary,
                conditions,
                outcome,
                hash,
                details
            );
            if ["title", "summary", "conditions", "outcome"]
                .iter()
                .any(|&k| old[k] != d[k])
            {
                crate::automation::note_changed(db, u, t).await?;
            }
        }
        return Ok(json!({"saved":true,"duplicate":false,"id":t}));
    }
    let inserted=sqlx::query_scalar::<_,String>(
        "INSERT INTO experiences(id,owner,title,summary,conditions,outcome,origin,fingerprint,details,space)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT(owner,space,fingerprint) DO NOTHING RETURNING id")
        .bind(id()).bind(u).bind(title).bind(summary).bind(conditions).bind(outcome)
        .bind(origin).bind(&hash).bind(details).bind("personal").fetch_optional(&mut *db).await?;
    let duplicate = inserted.is_none();
    let saved_id = match inserted {
        Some(id) => id,
        None => {
            sqlx::query_scalar::<_, String>(
                "SELECT id FROM experiences WHERE owner=$1 AND space=$2 AND fingerprint=$3",
            )
            .bind(u)
            .bind("personal")
            .bind(hash)
            .fetch_one(&mut *db)
            .await?
        }
    };
    Ok(json!({"saved":true,"duplicate":duplicate,"id":saved_id}))
}

async fn save_attempt(db: &mut Db, u: &str, t: &str, d: &V, key: Option<&str>) -> Result<V> {
    safe_summary(d)?;
    let sig = digest(&json!([(!t.is_empty()).then_some(t), d]));
    let hash = key.map(|k| digest(&json!(k)));
    if let Some(k) = key {
        check(
            (1..=180).contains(&k.encode_utf16().count()),
            400,
            "Invalid request",
        )?;
        let prev = one!(
            db,
            "SELECT signature,attempt,revision FROM attempt_requests WHERE owner=$1 AND key_hash=$2",
            u,
            &hash
        );
        if !prev.is_null() {
            check(prev["signature"] == sig, 409, "Idempotency key reused")?;
            check(!prev["attempt"].is_null(), 409, "Attempt was deleted")?;
            return Ok(json!({"id":prev["attempt"],"revision":prev["revision"]}));
        }
    }
    let (target, revision) = if t.is_empty() {
        let (item, version) = (s(d, "itemId"), int(d, "usedVersion"));
        let visible = one!(
            db,
            "SELECT i.id FROM items i JOIN revisions r ON r.item=i.id AND r.version=$2 WHERE i.id=$1 AND i.status NOT IN ('draft','withdrawn') AND r.status NOT IN ('draft','withdrawn') FOR SHARE OF i",
            item,
            version
        );
        check(!visible.is_null(), 404, "Method revision unavailable")?;
        let target = id();
        run!(
            db,
            "INSERT INTO attempts(id,owner,item,used_version,conditions,expected,control,steps) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
            &target,
            u,
            item,
            version,
            s(d, "conditions"),
            s(d, "expected"),
            s(d, "control"),
            d.get("steps").cloned().unwrap_or(json!([]))
        );
        (target, 1)
    } else {
        let row = one!(
            db,
            "SELECT revision,status FROM attempts WHERE owner=$1 AND id=$2 FOR UPDATE",
            u,
            t
        );
        check(!row.is_null(), 404, "Attempt unavailable")?;
        check(
            row["revision"] == d["expectedRevision"],
            409,
            "Attempt changed. Refresh before saving.",
        )?;
        check(
            d.as_object().is_some_and(|o| o.len() > 1),
            400,
            "Provide an update",
        )?;
        let status = d["status"].as_str().unwrap_or(
            if !d["outcome"].is_null() || row["status"] == "recorded" {
                "recorded"
            } else {
                "in_progress"
            },
        );
        check(
            row["status"] != "cancelled" && (row["status"] != "recorded" || status == "recorded"),
            409,
            "Attempt already closed",
        )?;
        check(
            d["outcome"].is_null() || status == "recorded",
            400,
            "Only completed attempts can have an outcome",
        )?;
        let rev:i32=sqlx::query_scalar("UPDATE attempts SET status=$3,conditions=COALESCE($4,conditions),expected=COALESCE($5,expected),control=COALESCE($6,control),steps=COALESCE($7,steps),outcome=COALESCE($8,outcome),revision=revision+1,updated_at=now(),track_after=CASE WHEN $3='cancelled' THEN NULL ELSE track_after END WHERE owner=$1 AND id=$2 RETURNING revision")
            .bind(u).bind(t).bind(status).bind(d["conditions"].as_str()).bind(d["expected"].as_str()).bind(d["control"].as_str()).bind(d.get("steps")).bind(d["outcome"].as_str()).fetch_one(&mut *db).await?;
        (t.to_owned(), rev)
    };
    if let Some(h) = hash {
        run!(
            db,
            "INSERT INTO attempt_requests(owner,key_hash,signature,attempt,revision) VALUES($1,$2,$3,$4,$5)",
            u,
            h,
            sig,
            &target,
            revision
        );
    }
    Ok(json!({"id":target,"revision":revision}))
}
