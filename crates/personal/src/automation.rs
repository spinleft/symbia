use super::*;
use symbia_app::pending;

fn iso(t: DateTime<Utc>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Millis, true)
}
fn expiry(data: &V) -> Result<DateTime<Utc>> {
    let expires = s(data, "expiresAt")
        .parse::<DateTime<Utc>>()
        .map_err(|_| Problem::invalid())?;
    let diff = (expires - Utc::now()).num_milliseconds();
    check(
        diff > 0 && diff <= 365 * 86_400_000,
        400,
        "Choose an expiry within one year",
    )?;
    Ok(expires)
}
pub(super) async fn next(db: &mut Db, zone: &str) -> Result<DateTime<Utc>> {
    Ok(sqlx::query_scalar("WITH local_week AS (SELECT date_trunc('week',now() AT TIME ZONE $1)+interval '9 hours' AS start)
        SELECT (CASE WHEN start AT TIME ZONE $1 > now() THEN start ELSE start+interval '7 days' END)
        AT TIME ZONE $1 FROM local_week").bind(zone).fetch_one(db).await?)
}

pub(super) use symbia_app::automation::enqueue;
use symbia_app::automation::sources;
pub(super) fn valid(action: &str, rows: &[V]) -> Result<()> {
    check(
        (if action == "merge" { 2 } else { 1 }..=4).contains(&rows.len()),
        409,
        "Check project sources",
    )?;
    for row in rows {
        safe_summary(&json!([row["title"], row["body"]]))
            .map_err(|_| Problem::new(422, "Remove sensitive details"))?;
    }
    Ok(())
}
pub(super) async fn verify(db: &mut Db, u: &str, job: &str) -> Result<Vec<V>> {
    let row=one!(db,"SELECT r.project_id,j.source_ids,j.source_hash FROM automation_jobs j JOIN automation_rules r ON r.id=j.rule_id
        WHERE j.id=$1 AND j.owner=$2 FOR SHARE OF j",job,u);
    check(!row.is_null(), 404, "Automation unavailable")?;
    let ids: Vec<String> =
        serde_json::from_value(row["source_ids"].clone()).map_err(|_| Problem::invalid())?;
    let current = sources(db, u, s(&row, "project_id"), Some(&ids)).await?;
    check(
        digest(&json!(current)) == row["source_hash"],
        409,
        "Project sources changed",
    )?;
    Ok(current)
}

async fn project_exists(db: &mut Db, u: &str, p: &str) -> Result<()> {
    check(
        run!(
            db,
            "SELECT id FROM automation_projects WHERE owner=$1 AND id=$2",
            u,
            p
        ) > 0,
        404,
        "Project unavailable",
    )
}
async fn add_source(db: &mut Db, u: &str, p: &str, d: &V) -> Result<V> {
    project_exists(db, u, p).await?;
    let rows = sources(db, u, p, None).await?;
    let key = id();
    let kind = s(d, "kind");
    if kind == "experience" {
        let note = s(d, "experienceId");
        check(
            run!(
                db,
                "SELECT id FROM experiences WHERE owner=$1 AND id=$2 FOR SHARE",
                u,
                note
            ) > 0,
            404,
            "Experience unavailable",
        )?;
        let existing = one!(
            db,
            "SELECT id FROM automation_sources WHERE project_id=$1 AND experience_id=$2",
            p,
            note
        );
        if !existing.is_null() {
            return Ok(existing);
        }
        check(rows.len() < 4, 409, "Project source limit reached")?;
        run!(
            db,
            "INSERT INTO automation_sources(id,owner,project_id,kind,experience_id) VALUES($1,$2,$3,'experience',$4)",
            &key,
            u,
            p,
            note
        );
    } else {
        let expires = expiry(d)?;
        let title = s(d, "title");
        let body = s(d, "body");
        safe_summary(&json!([title, body]))
            .map_err(|_| Problem::new(422, "Remove sensitive details"))?;
        if let Some(r) = rows
            .iter()
            .find(|r| r["kind"] == kind && r["title"] == title && r["body"] == body)
        {
            return Ok(json!({"id":r["id"]}));
        }
        check(rows.len() < 4, 409, "Project source limit reached")?;
        run!(
            db,
            "INSERT INTO automation_sources(id,owner,project_id,kind,title,body,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7)",
            &key,
            u,
            p,
            kind,
            title,
            body,
            expires
        );
    }
    enqueue(db, u, p, "changed", None).await?;
    Ok(json!({"id":key}))
}

// With no separate rule cap, changing the managed connection's settings can
// expand a rule's spending authority. Require a fresh preview in that case.
pub(super) fn rule_grant_version(c: &Connection, unlimited: bool) -> String {
    if unlimited {
        knowledge_grant_version(c)
    } else {
        grant_version(c)
    }
}

async fn plan(
    db: &mut Db,
    auth: &Auth,
    u: &str,
    revision: &str,
    d: &V,
    activate: bool,
) -> Result<V> {
    let expires = expiry(d)?;
    let (project, connection, model, action, zone) = (
        s(d, "projectId"),
        s(d, "connectionId"),
        s(d, "model"),
        s(d, "action"),
        s(d, "timeZone"),
    );
    project_exists(db, u, project).await?;
    check(
        run!(db, "SELECT name FROM pg_timezone_names WHERE name=$1", zone) > 0,
        400,
        "Unknown time zone",
    )?;
    let grant = auth
        .load(db, u, connection, true)
        .await?
        .filter(|g| g.provider.models.iter().any(|m| m == model))
        .ok_or_else(|| Problem::new(409, "Personal connection unavailable"))?;
    check(
        run!(
            db,
            "SELECT id FROM agents WHERE id=$1 AND NOT enabled",
            format!("personal-{u}")
        ) == 0,
        403,
        "Agent disabled",
    )?;
    let (unit, reservation) = budget(&grant);
    check(
        d["unit"].as_str().unwrap_or("usd") == unit,
        400,
        "Select the connection budget unit",
    )?;
    let limit = if d["monthlyLimit"] == "unlimited" {
        check(
            permits_unlimited_rule(&grant),
            400,
            "Set a monthly budget covering at least one model request",
        )?;
        MonthlyLimit::Unlimited
    } else {
        let limit = decimal(&d["monthlyLimit"])?;
        if unit == "tokens" {
            check(
                model::valid_token_limit(limit)
                    && (grant.monthly_limit == MonthlyLimit::Unlimited
                        || grant.monthly_limit.finite().is_some_and(|n| n >= limit)),
                400,
                "Invalid rule Token limit",
            )?;
        } else {
            check(
                limit <= Decimal::from(10_000),
                400,
                "Invalid rule USD limit",
            )?
        }
        check(
            limit >= reservation,
            400,
            "Limit below a single reservation",
        )?;
        MonthlyLimit::Limited(limit)
    };
    let selected = sources(db, u, project, None).await?;
    valid(action, &selected)?;
    let due = if action == "weekly" {
        Some(next(db, zone).await?)
    } else {
        None
    };
    check(
        due.is_none_or(|at| at < expires),
        400,
        "Rule expires before first recap",
    )?;
    let unlimited = limit == MonthlyLimit::Unlimited;
    let version = rule_grant_version(&grant, unlimited);
    let signature = digest(&json!([
        u,
        revision,
        project,
        connection,
        model,
        action,
        zone,
        limit,
        d["expiresAt"],
        version,
        unit,
        grant.monthly_limit,
        grant.revision,
        selected,
        due.map(iso)
    ]));
    if !activate {
        let preview = id();
        run!(
            db,
            "INSERT INTO automation_previews(id,owner,project_id,signature) VALUES($1,$2,$3,$4)",
            &preview,
            u,
            project,
            signature
        );
        let mut name = grant.provider.name;
        if let Ok(url) = url::Url::parse(&grant.provider.endpoint) {
            name.push_str(&format!(
                " ({})",
                &url[url::Position::BeforeHost..url::Position::AfterPort]
            ));
        }
        return Ok(
            json!({"unit":unit,"monthlyLimit":limit,"reservation":amount(reservation),"sources":selected,"provider":name,"nextRunAt":due.map(iso),"previewId":preview}),
        );
    }
    let key = s(d, "previewId");
    let proof = one!(
        db,
        "SELECT signature FROM automation_previews WHERE id=$1 AND owner=$2 AND project_id=$3 AND expires_at>clock_timestamp() FOR UPDATE",
        key,
        u,
        project
    );
    check(
        proof["signature"] == signature,
        409,
        "Preview expired or changed",
    )?;
    let added=run!(db,"INSERT INTO automation_rules(id,owner,project_id,action,model,connection_id,grant_version,
        monthly_limit,time_zone,expires_at,next_run_at,unit,monthly_unlimited) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        ON CONFLICT(id) DO NOTHING",key,u,project,action,model,connection,version,limit.finite(),zone,expires,due,unit,unlimited);
    if added == 1 && action != "weekly" {
        enqueue(db, u, project, "enabled", Some(key)).await?
    }
    Ok(json!({"id":key}))
}

pub(super) async fn pause(db: &mut Db, u: &str, key: &str, reason: &str) -> Result<()> {
    run!(
        db,
        "UPDATE automation_rules SET reason=$3 WHERE owner=$1 AND id=$2",
        u,
        key,
        reason
    );
    run!(
        db,
        "UPDATE automation_jobs SET status='cancelled',error=$3,lease_until=NULL
        WHERE owner=$1 AND rule_id=$2 AND status IN ('queued','running')",
        u,
        key,
        reason
    );
    Ok(())
}
async fn toggle(db: &mut Db, a: &Auth, u: &str, key: &str, paused: bool) -> Result<V> {
    let rule = one!(
        db,
        "SELECT * FROM automation_rules WHERE owner=$1 AND id=$2 FOR UPDATE",
        u,
        key
    );
    check(!rule.is_null(), 404, "Rule unavailable")?;
    if paused {
        pause(db, u, key, "paused").await?
    } else if !rule["reason"].is_null() {
        let grant = a.load(db, u, s(&rule, "connection_id"), true).await?;
        check(
            grant.is_some_and(|g| {
                rule_grant_version(&g, rule["monthly_unlimited"] == true) == rule["grant_version"]
                    && budget(&g).0 == rule["unit"]
                    && g.provider.models.iter().any(|m| rule["model"] == *m)
            }),
            409,
            "Personal connection changed",
        )?;
        valid(
            s(&rule, "action"),
            &sources(db, u, s(&rule, "project_id"), None).await?,
        )?;
        let due = if rule["action"] == "weekly" {
            Some(next(db, s(&rule, "time_zone")).await?)
        } else {
            None
        };
        check(
            run!(
                db,
                "UPDATE automation_rules SET reason=NULL,next_run_at=$2 WHERE id=$1 AND
            expires_at>coalesce($2::timestamptz,clock_timestamp())",
                key,
                due
            ) > 0,
            409,
            "Rule expired",
        )?;
    }
    Ok(json!({"id":key,"paused":paused}))
}

async fn review(db: &mut Db, u: &str, key: &str, d: &V, enabled: bool) -> Result<V> {
    let draft = one!(
        db,
        "SELECT job_id,action,title,body,status,revision,links,pending_image_list(id,NULL) AS images
         FROM automation_drafts WHERE owner=$1 AND id=$2 FOR UPDATE",
        u,
        key
    );
    check(!draft.is_null(), 404, "Draft unavailable")?;
    check(
        draft["status"] == "pending" && draft["revision"] == d["revision"],
        409,
        "Draft changed. Refresh before reviewing.",
    )?;
    let revision = d["revision"].as_i64().ok_or_else(Problem::invalid)?;
    if d["action"] != "edit" {
        pending::ensure_review_ready(db, u, &format!("pending:draft/{key}/{revision}")).await?;
    }
    if d["action"] == "ignore" {
        run!(
            db,
            "UPDATE automation_drafts SET status='ignored' WHERE owner=$1 AND id=$2",
            u,
            key
        );
        return Ok(json!({"id":key,"revision":revision,"status":"ignored"}));
    }
    check(enabled, 403, "Experience saving disabled")?;
    verify(db, u, s(&draft, "job_id")).await?;
    let post = draft["action"] == "post";
    let destination = pending::Automation(key);
    let images = pending::review_images(db, destination, post, &draft["images"], d).await?;
    check(
        post || (d.get("links").is_none() && d.get("confirmLinks").is_none()),
        400,
        "References require a post draft",
    )?;
    if draft["links"]
        .as_array()
        .is_some_and(|links| !links.is_empty())
    {
        check(
            if d["action"] == "edit" {
                d.get("links").is_some()
            } else {
                d["confirmLinks"] == true
            },
            400,
            "Review the attached references first",
        )?;
    }
    let text = if d["action"] == "edit" { d } else { &draft };
    let (title, body) = (s(text, "title"), s(text, "body"));
    safe_summary(&json!([title, body]))?;
    let links = text.get("links").cloned().unwrap_or_else(|| json!([]));
    let note = if post {
        safe_summary(&links)?;
        pending::verify_links(db, &links).await?;
        None
    } else {
        Some(
            parse(
                "/experiences",
                &json!({"title":title,"summary":body,"outcome":"unverified"}),
            )
            .map_err(|_| Problem::new(400, "Invalid experience draft"))?,
        )
    };
    if d["action"] == "edit" {
        run!(
            db,
            "UPDATE automation_drafts SET title=$3,body=$4,links=$5,revision=revision+1 WHERE owner=$1 AND id=$2",
            u,
            key,
            title,
            body,
            &links
        );
        return Ok(
            json!({"id":key,"revision":revision+1,"status":"pending","images":images,"links":links}),
        );
    }
    check(
        d["action"] == "approve" && d["confirmed"] == true,
        400,
        "Confirm the reviewed draft",
    )?;
    let mut result = json!({"id":key,"revision":revision,"status":"approved"});
    if let Some(note) = note {
        result["duplicate"] =
            symbia_app::personal::save_note(db, u, "", &note, "manual").await?["duplicate"].clone();
    } else {
        let data = parse("/items", &json!({"title":title,"body":body,"links":links}))
            .map_err(|_| Problem::new(400, "Review the post before publishing"))?;
        let item = symbia_app::community::create(db, u, &data, None).await?;
        destination.publish(db, s(&item, "id")).await?;
        result["itemId"] = item["id"].clone();
    }
    run!(
        db,
        "UPDATE automation_drafts SET status='approved',item_id=$3 WHERE owner=$1 AND id=$2",
        u,
        key,
        result["itemId"].as_str()
    );
    Ok(result)
}

async fn state(db: &mut Db, u: &str, mode: &str) -> Result<V> {
    run!(
        db,
        "DELETE FROM automation_sources WHERE expires_at<=now() AND owner=$1",
        u
    );
    run!(
        db,
        "DELETE FROM automation_previews WHERE expires_at<=now() AND owner=$1",
        u
    );
    let mut projects = rows!(
        db,
        "SELECT id,name FROM automation_projects WHERE owner=$1 ORDER BY created_at DESC,id",
        u
    );
    for p in &mut projects {
        p["sources"] = json!(sources(db, u, s(p, "id"), None).await?);
    }
    let rules = rows!(
        db,
        r#"SELECT id,project_id AS "projectId",action,model,connection_id AS "connectionId",
        unit,CASE WHEN monthly_unlimited THEN to_jsonb('unlimited'::text) ELSE to_jsonb(monthly_limit) END AS "monthlyLimit",time_zone AS "timeZone",
        to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "expiresAt",
        to_char(next_run_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "nextRunAt",
        reason IS NOT NULL OR expires_at<=now() AS paused,
        CASE WHEN expires_at<=now() THEN 'expired' ELSE reason END AS reason,
        coalesce((SELECT sum(coalesce(token_amount,amount)) FROM usage_ledger l
            WHERE l.payer=$1 AND l.automation_rule=r.id AND l.unit=r.unit
            AND l.created_at>=date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
            AND l.created_at<(date_trunc('month',now() AT TIME ZONE 'UTC')+interval '1 month') AT TIME ZONE 'UTC'),0) AS spent
        FROM automation_rules r WHERE owner=$1 ORDER BY created_at DESC,id"#,
        u
    );
    let jobs = rows!(
        db,
        r#"SELECT j.id,j.rule_id AS "ruleId",j.trigger,j.status,j.attempts,j.error,
        to_char(j.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
        j.source_ids AS "sourceIds",r.unit,coalesce(l.token_amount,l.amount) AS amount,l.status AS billing
        FROM automation_jobs j JOIN automation_rules r ON r.id=j.rule_id LEFT JOIN usage_ledger l ON l.id=j.debit
        WHERE j.owner=$1 AND (j.status NOT IN ('done','cancelled') OR EXISTS(SELECT FROM automation_drafts d WHERE d.job_id=j.id)
            OR j.id IN (SELECT id FROM automation_jobs WHERE owner=$1 ORDER BY created_at DESC LIMIT 50))
        ORDER BY j.created_at DESC,j.id"#,
        u
    );
    let drafts = rows!(
        db,
        r#"SELECT d.id,d.job_id AS "jobId",d.action,d.title,d.body,d.original_title AS "originalTitle",
        d.original_body AS "originalBody",d.revision,d.status,d.item_id AS "itemId",d.links,pending_image_list(d.id,NULL) AS images,
        l.provider,l.model,CASE WHEN l.provider='demo' THEN 'demo'
          WHEN coalesce(l.provider,'')<>'' THEN 'live' ELSE 'unknown' END AS mode,
        EXISTS(SELECT FROM composer_drafts WHERE owner=$1 AND slot='pending:draft/'||d.id||'/'||d.revision) AS editing,
        to_char(d.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt"
        FROM automation_drafts d LEFT JOIN automation_jobs j ON j.id=d.job_id AND j.owner=d.owner
        LEFT JOIN usage_ledger l ON l.id=j.debit AND l.payer=d.owner AND l.purpose='automation'
            AND l.automation_rule=j.rule_id AND l.run_status='succeeded'
        WHERE d.owner=$1 ORDER BY d.created_at DESC,d.id"#,
        u
    );
    Ok(
        json!({"enabled":mode!="off","worker":if mode=="resident"{"resident"}else{"wake"},
        "projects":projects,"rules":rules,"jobs":jobs,"drafts":drafts}),
    )
}

pub(super) async fn apply(db: &mut Db, a: &Auth, u: &str, user: &V, req: &Action<'_>) -> Result<V> {
    let (route, t, d) = (req.route, req.target, req.data);
    let mode = mode();
    let save = user["mode"] != "off";
    match route {
        "/automations" => return state(db, u, &mode).await,
        "/drafts/{id}/review" => return review(db, u, t, d, save).await,
        "/rules/{id}/pause" if d["paused"] == true => return toggle(db, a, u, t, true).await,
        "/projects/{id}" | "/project-sources/{id}" | "/rules/{id}" | "/drafts/{id}" => {
            let table = match route {
                "/projects/{id}" => "automation_projects",
                "/project-sources/{id}" => "automation_sources",
                "/rules/{id}" => "automation_rules",
                _ => "automation_drafts",
            };
            check(
                run!(
                    db,
                    &format!("DELETE FROM {table} WHERE owner=$1 AND id=$2"),
                    u,
                    t
                ) > 0,
                404,
                "Record unavailable",
            )?;
            if route == "/rules/{id}" {
                run!(
                    db,
                    "DELETE FROM automation_previews WHERE owner=$1 AND id=$2",
                    u,
                    t
                );
            }
            return Ok(json!({"ok":true}));
        }
        _ => {}
    }
    check(
        matches!(mode.as_str(), "wake" | "resident"),
        403,
        "Personal automation disabled",
    )?;
    check(save, 403, "Experience saving disabled")?;
    match route {
        "/projects" => {
            safe_summary(&d["name"]).map_err(|_| Problem::new(422, "Remove sensitive details"))?;
            let key = id();
            run!(
                db,
                "INSERT INTO automation_projects(id,owner,name) VALUES($1,$2,$3)",
                &key,
                u,
                s(d, "name")
            );
            Ok(json!({"id":key}))
        }
        "/projects/{id}/sources" => add_source(db, u, t, d).await,
        "/rules/preview" | "/rules" => {
            plan(db, a, u, s(user, "revision"), d, route == "/rules").await
        }
        "/rules/{id}/pause" => toggle(db, a, u, t, false).await,
        "/automation-jobs/{id}/retry" => {
            verify(db, u, t).await?;
            check(run!(db,"UPDATE automation_jobs j SET status='queued',error=NULL FROM automation_rules r
                WHERE j.owner=$1 AND j.id=$2 AND j.rule_id=r.id AND r.reason IS NULL AND r.expires_at>clock_timestamp()
                AND j.status IN ('failed','blocked') AND j.attempts<3
                AND (j.debit IS NULL OR EXISTS(SELECT FROM usage_ledger l WHERE l.id=j.debit AND l.status='charged'))",u,t)>0,
                409,"Check rule status or retry limit")?;
            Ok(json!({"id":t}))
        }
        _ => Err(Problem::new(404, "Not found")),
    }
}
