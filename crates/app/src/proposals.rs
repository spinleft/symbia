//! An agent may submit a private draft. Only its owner can approve the exact
//! revision in a separate browser session, using the usual publication paths.
use super::*;
use symbia_domain::parse;

/// Bound the work per call. The list and review queries also enforce the
/// deadline themselves, so a delayed sweep cannot extend a draft's lifetime.
pub async fn expire(db: &mut Db) -> Result<()> {
    run!(
        db,
        "UPDATE agent_proposals SET status='expired',target=NULL,public_payload=NULL,reason=NULL
         WHERE id IN (SELECT id FROM agent_proposals WHERE status='pending' AND expires_at<=now()
            ORDER BY expires_at LIMIT 200 FOR UPDATE SKIP LOCKED)"
    );
    Ok(())
}

pub async fn list(db: &mut Db, owner: &str) -> Result<V> {
    expire(db).await?;
    let proposals: Vec<V> = sqlx::query_scalar(include_str!("../sql/proposals.sql"))
        .bind(owner)
        .fetch_all(db)
        .await?;
    Ok(json!({"proposals": proposals}))
}

fn fields(value: &V, permitted: &[&str]) -> Result<()> {
    check(
        value
            .as_object()
            .is_some_and(|o| o.keys().all(|k| permitted.contains(&k.as_str()))),
        400,
        "Unexpected fields for this proposal",
    )
}

/// Build the existing domain request from a closed set of fields. The agent
/// cannot add a parent, an author, an approval or a second target.
fn publication(target: &V, payload: &V) -> Result<(&'static str, V)> {
    safe_summary(payload)?;
    let item = &target["itemId"];
    let version = &target["version"];
    let bound = item.is_string() && version.is_number();
    let (route, input) = match s(target, "action") {
        "article" => {
            fields(target, &["action"])?;
            fields(
                payload,
                &["title", "body", "conditions", "questions", "links"],
            )?;
            let questions = super::list(&payload["questions"]);
            check(
                !s(payload, "body").is_empty() || !questions.is_empty(),
                400,
                "Write content or ask a question",
            )?;
            check(
                unique(&payload["questions"]).len() == questions.len(),
                400,
                "Duplicate question",
            )?;
            let mut links = HashSet::new();
            for link in payload["links"].as_array().into_iter().flatten() {
                check(
                    links.insert((s(link, "target"), s(link, "purpose"))),
                    400,
                    "Duplicate reference",
                )?;
            }
            ("/items", payload.clone())
        }
        "answer" => {
            fields(target, &["action", "itemId", "version", "questionId"])?;
            fields(payload, &["body"])?;
            check(
                bound && target["questionId"].is_string(),
                400,
                "Select a question and version",
            )?;
            (
                "/items/{id}/comments",
                json!({"questionId":target["questionId"],"body":payload["body"]}),
            )
        }
        "feedback" => {
            fields(
                target,
                &["action", "itemId", "version", "claimId", "claimVersion"],
            )?;
            fields(payload, &["outcome", "body"])?;
            check(
                bound && target["claimId"].is_string() && target["claimVersion"].is_number(),
                400,
                "Select a claim and both versions",
            )?;
            check(
                !s(payload, "body").is_empty(),
                400,
                "Describe the observed outcome",
            )?;
            (
                "/outcomes",
                json!({"itemId":item,"claimId":target["claimId"],
                "expectedVersion":version,"usedVersion":version,"outcome":payload["outcome"],
                "body":payload["body"],"confirmed":true}),
            )
        }
        "practice" => {
            fields(target, &["action", "itemId", "version"])?;
            fields(payload, &["title", "summary", "outcome", "conditions"])?;
            let mut input = json!({"entry":payload,"confirmed":true});
            if !item.is_null() || !version.is_null() {
                check(bound, 400, "Select an item and version")?;
                input["itemIds"] = json!([item]);
                input["versions"] =
                    json!([{"itemId":item,"usedVersion":version,"expectedVersion":version}]);
            }
            ("/practices", input)
        }
        _ => return Err(Problem::invalid()),
    };
    Ok((route, parse(route, &input)?))
}

async fn verify_target(db: &mut Db, target: &V, payload: &V) -> Result<()> {
    if let Some(links) = payload["links"].as_array().filter(|a| !a.is_empty()) {
        let valid: bool = sqlx::query_scalar(
            "SELECT NOT EXISTS(
                SELECT FROM jsonb_to_recordset($1) AS l(target text, version int, purpose text)
                LEFT JOIN items i ON i.id=l.target AND i.version=l.version AND i.status='published'
                WHERE i.id IS NULL OR (l.purpose='evidence' AND NOT evidence_current(i.id,i.version)))"
        ).bind(json!(links)).fetch_one(&mut *db).await?;
        check(valid, 409, "A cited source changed. Review the references.")?;
    }
    let Some(item) = target["itemId"].as_str() else {
        return Ok(());
    };
    check(
        run!(
            db,
            "SELECT id FROM items WHERE id=$1 AND version=$2 AND status='published' FOR UPDATE",
            item,
            int(target, "version")
        ) == 1,
        409,
        "Content changed. Review the current revision.",
    )?;
    if let Some(question) = target["questionId"].as_str() {
        check(
            run!(
                db,
                "SELECT id FROM questions WHERE id=$1 AND item=$2",
                question,
                item
            ) == 1,
            409,
            "Question unavailable on this content",
        )?;
    }
    if let Some(claim) = target["claimId"].as_str() {
        check(
            run!(
                db,
                "SELECT c.id FROM claims c JOIN source_refs r ON r.id=c.source_ref
                 WHERE c.id=$1 AND c.version=$2 AND r.item=$3
                    AND EXISTS(SELECT FROM live_claims WHERE id=c.id) FOR UPDATE OF c",
                claim,
                int(target, "claimVersion"),
                item
            ) == 1,
            409,
            "Claim unavailable or changed. Review the current source.",
        )?;
    }
    Ok(())
}

fn receipt(id: &str, revision: &V, status: &str) -> V {
    json!({"id":id,"revision":revision,"status":status,"reviewUrl":format!("/proposals?id={id}")})
}

/// Recheck a credential after acquiring the user lock. A token or MCP
/// grant may have expired or been revoked since HTTP authentication.
pub(super) async fn check_grant(db: &mut Db, a: &Actor<'_>, scope: &str) -> Result<()> {
    check(
        !a.session && !a.connection.is_empty(),
        403,
        "Agent connection required",
    )?;
    let grant = if a.connection.starts_with("mcpg_") {
        "SELECT id FROM mcp_grants WHERE owner_id=$1 AND id=$2 AND space=$3
         AND $4=ANY(scopes) AND access_expires>clock_timestamp()
         AND expires_at>clock_timestamp() FOR SHARE"
    } else {
        "SELECT id FROM auth_tokens WHERE owner_id=$1 AND id=$2 AND space=$3
         AND $4=ANY(scopes) FOR SHARE"
    };
    check(
        run!(db, grant, a.owner, a.connection, a.space, scope) == 1,
        403,
        "Agent permission is no longer available",
    )
}

async fn create(db: &mut Db, a: &Actor<'_>, d: &V) -> Result<V> {
    check_grant(db, a, "draft:create").await?;
    safe_summary(d)?;
    let event = digest(&d["eventId"]);
    let signature = digest(d);
    expire(db).await?;
    // mutate() holds the user lock, serializing duplicate submissions and
    // reviewer changes without storing the raw event key or original text.
    let prev = one!(
        db,
        "SELECT id,revision,status,signature,expires_at<=clock_timestamp() AS expired
         FROM agent_proposals WHERE owner=$1 AND connection=$2 AND space=$3 AND event_hash=$4 FOR UPDATE",
        a.owner,
        a.connection,
        a.space,
        &event
    );
    if !prev.is_null() {
        check(
            prev["signature"] == signature,
            409,
            "Event already used for a different proposal",
        )?;
        let status = if prev["status"] == "pending" && prev["expired"] == true {
            "expired"
        } else {
            s(&prev, "status")
        };
        return Ok(receipt(s(&prev, "id"), &prev["revision"], status));
    }
    let (target, payload) = (&d["target"], &d["publicPayload"]);
    publication(target, payload)?;
    verify_target(db, target, payload).await?;
    let pending: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM agent_proposals WHERE owner=$1 AND status='pending'
         AND expires_at>clock_timestamp()",
    )
    .bind(a.owner)
    .fetch_one(&mut *db)
    .await?;
    check(pending < 100, 429, "Review your pending proposals first")?;
    let key = id();
    run!(
        db,
        "INSERT INTO agent_proposals(id,owner,connection,space,event_hash,signature,target,public_payload,reason)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        &key,
        a.owner,
        a.connection,
        a.space,
        &event,
        &signature,
        target,
        payload,
        d["reason"].as_str()
    );
    Ok(receipt(&key, &json!(1), "pending"))
}

async fn review(db: &mut Db, a: &Actor<'_>, r: &Action<'_>) -> Result<V> {
    check(a.session, 403, "Review drafts in your browser")?;
    let (d, key) = (r.data, r.target);
    let op = s(d, "action");
    check(
        matches!(op, "edit" | "approve" | "ignore")
            && (op == "edit") == d["publicPayload"].is_object(),
        400,
        "Only an edit may supply draft text",
    )?;
    let row = one!(
        db,
        "SELECT target,public_payload,revision,status,result,expires_at<=clock_timestamp() AS expired
         FROM agent_proposals WHERE owner=$1 AND id=$2 FOR UPDATE",
        a.owner,
        key
    );
    check(!row.is_null(), 404, "Proposal unavailable")?;
    check(
        row["revision"] == d["revision"],
        409,
        "Draft changed. Review the latest version.",
    )?;
    if (op == "approve" && row["status"] == "approved")
        || (op == "ignore" && row["status"] == "ignored")
    {
        return Ok(row["result"].clone());
    }
    check(
        row["status"] != "expired" && row["expired"] != true,
        410,
        "Proposal expired",
    )?;
    check(row["status"] == "pending", 409, "Proposal already reviewed")?;
    let target = &row["target"];
    if op == "edit" {
        let payload = &d["publicPayload"];
        publication(target, payload)?;
        verify_target(db, target, payload).await?;
        let revision = sqlx::query_scalar::<_, i32>(
            "UPDATE agent_proposals SET public_payload=$2,revision=revision+1
             WHERE id=$1 AND expires_at>clock_timestamp() RETURNING revision",
        )
        .bind(key)
        .bind(payload)
        .fetch_optional(&mut *db)
        .await?
        .ok_or_else(|| Problem::new(410, "Proposal expired"))?;
        return Ok(json!({"ok":true,"status":"pending","revision":revision}));
    }
    let status = if op == "approve" {
        "approved"
    } else {
        "ignored"
    };
    let mut result = json!({"ok":true,"status":status,"revision":row["revision"]});
    if op == "approve" {
        let payload = &row["public_payload"];
        let (route, data) = publication(target, payload)?;
        verify_target(db, target, payload).await?;
        let request = Action {
            route,
            target: s(target, "itemId"),
            data: &data,
            key: None,
            demo: r.demo,
        };
        let published = apply(db, a, &request).await?;
        if target["itemId"].is_string() {
            result["itemId"] = target["itemId"].clone();
        }
        match route {
            "/items" => result["itemId"] = published["item"]["id"].clone(),
            "/items/{id}/comments" => result["commentId"] = published["id"].clone(),
            "/outcomes" => result["evidenceId"] = published["id"].clone(),
            "/practices" => result["practiceId"] = published["id"].clone(),
            _ => return Err(Problem::invalid()),
        }
    }
    // Recheck the deadline after waiting on any source locks. A failed check
    // rolls back the public write, notices, graph jobs and receipt together.
    check(
        run!(
            db,
            "UPDATE agent_proposals SET status=$2,result=$3,target=NULL,public_payload=NULL,reason=NULL
             WHERE id=$1 AND expires_at>clock_timestamp()",
            key,
            status,
            &result
        ) == 1,
        410,
        "Proposal expired",
    )?;
    Ok(result)
}

pub async fn act(db: &mut Db, a: &Actor<'_>, r: &Action<'_>) -> Result<V> {
    match r.route {
        "/proposals" => create(db, a, r.data).await,
        "/proposals/{id}/review" => review(db, a, r).await,
        _ => Err(Problem::invalid()),
    }
}
