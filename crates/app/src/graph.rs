//! Member edits change the interpretation of their own public source, never its text.
use super::*;

pub(super) async fn link(db: &mut Db, t: &str, v: i32, d: &V) -> Result<()> {
    let mut links = d["links"].as_array().cloned().unwrap_or_default();
    links.sort_by(|a, b| s(a, "target").cmp(s(b, "target")));
    // An author adding a new link may keep existing citations to an earlier
    // revision. Carry those exact records forward with their original version
    // and status. All additions and changes require a current, visible target.
    let previous = if v > 1 && !links.is_empty() {
        rows!(
            db,
            "SELECT target,target_version AS version,purpose,note FROM item_links WHERE item=$1 AND version=$2",
            t,
            v - 1
        )
    } else {
        Vec::new()
    };
    for l in links {
        let target = s(&l, "target");
        check(t != target, 400, "Self reference")?;
        if !previous.iter().any(|old| {
            old["target"] == l["target"]
                && old["version"] == l["version"]
                && old["purpose"] == l["purpose"]
                && s(old, "note") == s(&l, "note")
        }) {
            let current = one!(
                db,
                "SELECT version,evidence_current(id,version) AS supported FROM items WHERE id=$1 AND status NOT IN ('withdrawn','draft') FOR SHARE",
                target
            );
            check(!current.is_null(), 404, "Source unavailable")?;
            check(
                l["purpose"] != "evidence" || current["supported"] == true,
                409,
                "Cited evidence is no longer current.",
            )?;
            check(
                current["version"] == l["version"],
                409,
                "Source changed. Review the current version.",
            )?;
        }
        check(
            run!(
                db,
                "INSERT INTO item_links(item,version,target,target_version,purpose,note) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
                t,
                v,
                target,
                int(&l, "version"),
                s(&l, "purpose"),
                s(&l, "note")
            ) == 1,
            400,
            "Duplicate reference",
        )?;
    }
    Ok(())
}
pub(super) async fn carry_links(db: &mut Db, t: &str, next: i32, d: &V) -> Result<()> {
    if d["links"].is_array() {
        link(db, t, next, d).await?;
    } else {
        run!(
            db,
            "INSERT INTO item_links SELECT item,$2,target,target_version,purpose,note FROM item_links WHERE item=$1 AND version=$2-1",
            t,
            next
        );
    }
    Ok(())
}
pub(super) async fn correct(db: &mut Db, a: &Actor<'_>, claim: &str, d: &V) -> Result<V> {
    check(a.session, 403, "Author session required")?;
    let row=one!(db,"SELECT c.source_ref,c.version,c.active,c.generation,s.generation AS current,s.version AS original,s.author,s.active AS visible
 FROM claims c JOIN source_refs s ON s.id=c.source_ref WHERE c.id=$1 FOR UPDATE OF s,c",claim);
    check(
        !row.is_null() && row["visible"] == true,
        404,
        "Source unavailable",
    )?;
    check(
        row["author"] == a.owner,
        403,
        "Only the source author can correct this interpretation",
    )?;
    check(
        row["active"] == true
            && row["generation"] == row["current"]
            && row["original"] == d["sourceVersion"]
            && row["version"] == d["version"],
        409,
        "Interpretation changed. Reload the source.",
    )?;
    let body = s(d, "body");
    safe_summary(&d["body"])?;
    run!(
        db,
        "INSERT INTO corrections(claim,version,author,body) VALUES($1,$2,$3,$4)",
        claim,
        int(d, "version"),
        a.owner,
        body
    );
    run!(db, "UPDATE claims SET active=false WHERE id=$1", claim);
    // Carry only independently cited interpretations across the generation
    // boundary. Whole-document citations must be checked again.
    let source = s(&row, "source_ref");
    let old = int(&row, "generation");
    run!(
        db,
        "UPDATE claims SET generation=generation+1 WHERE source_ref=$1 AND generation=$2 AND active",
        source,
        old
    );
    run!(
        db,
        "UPDATE search_fragments f SET generation=f.generation+1 FROM claims c
 WHERE f.claim=c.id AND c.active AND f.source_ref=$1 AND f.generation=$2",
        source,
        old
    );
    run!(db,"UPDATE block_inputs d SET generation=d.generation+1 FROM claims c
 WHERE d.claim=c.id AND c.active AND c.version=d.claim_version AND d.source_ref=$1 AND d.generation=$2",source,old);
    run!(
        db,
        "UPDATE source_refs SET correction=$2,generation=generation+1 WHERE id=$1",
        source,
        body
    );
    audit(db, a.owner, "correct-claim", claim).await?;
    Ok(json!({"ok":true,"status":"pending"}))
}
pub(super) async fn split(db: &mut Db, a: &Actor<'_>, concept: &str, d: &V) -> Result<V> {
    check(a.admin, 403, "Moderator required")?;
    let claim = s(d, "claimId");
    let row = one!(
        db,
        "SELECT m.label FROM mentions m JOIN live_claims c ON m.claim=c.id WHERE m.claim=$1 AND m.concept=$2 FOR UPDATE OF m",
        claim,
        concept
    );
    check(!row.is_null(), 409, "Concept changed")?;
    let new = id();
    run!(
        db,
        "INSERT INTO concepts(id,name,description) VALUES($1,$2,$3)",
        &new,
        s(d, "name"),
        s(d, "description")
    );
    run!(
        db,
        "UPDATE mentions SET concept=$3,locked=true WHERE claim=$1 AND concept=$2",
        claim,
        concept,
        &new
    );
    run!(
        db,
        "INSERT INTO concept_history(claim,previous,current_id,actor,reason) VALUES($1,$2,$3,$4,$5)",
        claim,
        concept,
        &new,
        a.owner,
        s(d, "description")
    );
    run!(
        db,
        "UPDATE relations SET active=false WHERE kind='equivalent' AND (left_claim=$1 OR right_claim=$1)",
        claim
    );
    audit(db, a.owner, "split-concept", concept).await?;
    Ok(json!({"ok":true,"concept":new}))
}

/// Review a single interpretation; do not publish a new version of its source.
pub(super) async fn review(db: &mut Db, a: &Actor<'_>, claim: &str, d: &V) -> Result<V> {
    check(a.session && a.admin, 403, "Moderator session required")?;
    let current = one!(
        db,
        "SELECT c.version,c.status FROM claims c JOIN source_refs s ON s.id=c.source_ref
        WHERE c.id=$1 AND c.active AND c.generation=s.generation AND source_supported(s,c.excerpt)
        FOR UPDATE OF s,c",
        claim
    );
    check(!current.is_null(), 404, "Point unavailable")?;
    check(
        current["version"] == d["version"],
        409,
        "Point changed. Refresh before reviewing.",
    )?;
    if current["status"] != d["status"] {
        run!(
            db,
            "UPDATE claims SET status=$2,version=version+1 WHERE id=$1",
            claim,
            s(d, "status")
        );
        run!(
            db,
            "INSERT INTO claim_reviews(claim,version,actor,status,reason)
            SELECT id,version,$2,status,$3 FROM claims WHERE id=$1",
            claim,
            a.owner,
            s(d, "reason")
        );
        // Positive review changes no wording or evidence. Retain still-current citations.
        if d["status"] == "reviewed" {
            run!(
                db,
                "UPDATE block_inputs SET claim_version=claim_version+1
                WHERE claim=$1 AND claim_version=$2",
                claim,
                int(d, "version")
            );
        }
        audit(db, a.owner, "review-claim", claim).await?;
    }
    Ok(ok())
}
