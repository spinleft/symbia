//! Shared private projection and event deduplication. The caller holds the owner lock.
use super::*;
fn len(v: &str) -> usize {
    v.encode_utf16().count()
}
fn clip(text: &str, max: usize) -> String {
    let mut available = max;
    text.chars()
        .take_while(|c| {
            if let Some(left) = available.checked_sub(c.len_utf16()) {
                available = left;
                true
            } else {
                false
            }
        })
        .collect()
}
fn excerpt(text: &str, max: usize) -> String {
    if len(text) > max {
        format!("{}…", clip(text, max - 1))
    } else {
        text.into()
    }
}

pub async fn sources(
    db: &mut Db,
    u: &str,
    project: &str,
    ids: Option<&[String]>,
) -> Result<Vec<V>> {
    let rows = rows!(
        db,
        r#"SELECT s.id,s.kind,coalesce(e.title,s.title) AS title,s.body,e.summary,e.conditions,e.outcome,
        to_char(s.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "expiresAt"
        FROM automation_sources s LEFT JOIN experiences e ON e.id=s.experience_id AND e.owner=s.owner
        WHERE s.owner=$1 AND s.project_id=$2 AND ($3::text[] IS NULL OR s.id=ANY($3))
        AND (s.expires_at IS NULL OR s.expires_at>clock_timestamp()) AND (s.kind!='experience' OR e.id IS NOT NULL)
        ORDER BY s.created_at,s.id FOR SHARE OF s"#,
        u,
        project,
        ids
    );
    Ok(rows.into_iter().map(|r|{
        let body=if r["kind"]=="experience"{
            excerpt(&["outcome","summary","conditions"].iter().map(|k|s(&r,k)).filter(|v|!v.is_empty()).collect::<Vec<_>>().join("\n"),2400)
        }else{s(&r,"body").into()};
        json!({"id":r["id"],"kind":r["kind"],"title":r["title"],"body":body,"expiresAt":r["expiresAt"]})
    }).collect())
}

pub async fn enqueue(
    db: &mut Db,
    u: &str,
    project: &str,
    trigger: &str,
    rule: Option<&str>,
) -> Result<()> {
    let rules = rows!(
        db,
        r#"SELECT id,action,to_char(next_run_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS due
        FROM automation_rules WHERE owner=$1 AND project_id=$2 AND reason IS NULL AND expires_at>clock_timestamp()
        AND ($3::text IS NULL OR id=$3) AND (action='weekly')=$4"#,
        u,
        project,
        rule,
        trigger == "weekly"
    );
    if rules.is_empty() {
        return Ok(());
    }
    let selected = sources(db, u, project, None).await?;
    let hash = digest(&json!(selected));
    let ids = selected
        .iter()
        .map(|v| s(v, "id").to_owned())
        .collect::<Vec<_>>();
    for r in rules {
        if ids.is_empty() || r["action"] == "merge" && ids.len() < 2 {
            continue;
        }
        let event = if trigger == "weekly" {
            s(&r, "due")
        } else {
            &hash
        };
        let key = s(&r, "id");
        run!(
            db,
            "UPDATE automation_jobs SET status='cancelled',error='sources' WHERE rule_id=$1 AND status='queued' AND event_key!=$2",
            key,
            event
        );
        run!(
            db,
            "INSERT INTO automation_jobs(id,owner,rule_id,trigger,source_ids,source_hash,event_key)
            VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(rule_id,event_key) DO NOTHING",
            id(),
            u,
            key,
            trigger,
            &ids,
            &hash,
            event
        );
    }
    Ok(())
}

pub(super) async fn note_changed(db: &mut Db, owner: &str, note: &str) -> Result<()> {
    let affected = rows!(
        db,
        "SELECT id,project_id FROM automation_sources WHERE owner=$1 AND experience_id=$2 ORDER BY project_id",
        owner,
        note
    );
    for source in affected {
        run!(
            db,
            "DELETE FROM automation_jobs WHERE owner=$1 AND $2=ANY(source_ids)",
            owner,
            s(&source, "id")
        );
        enqueue(db, owner, s(&source, "project_id"), "changed", None).await?;
    }
    Ok(())
}
