//! Only the browser can authorize a rule. The background worker resolves all
//! evidence from current server state, independent of the active browser tab.
mod worker;
use super::*;
use crate::content::{array, raw};
use std::collections::HashSet;
use symbia_domain::digest;
pub(super) use worker::step;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RequestBody {
    enabled: bool,
    connection_id: Option<String>,
    settings_version: Option<String>,
    model: Option<String>,
    first_run: Option<bool>,
    history_count: Option<u64>,
    rule_revision: Option<String>,
    experience_revision: Option<String>,
    #[serde(default)]
    confirmed: bool,
}

// Keep the precise, user-visible passage alongside its identity. A fingerprint
// binds a citation to its owner's snapshot, including author corrections.
fn sources(data: &Value, owner: &str) -> Vec<Value> {
    let items: HashMap<_, _> = array(data, "items")
        .iter()
        .filter(|i| i["author"] == owner || i["bookmarked"] == true)
        .map(|i| (raw(i, "id"), i))
        .collect();
    let mut rows = vec![];
    for p in array(data, "claims") {
        let Some(item) = items.get(raw(p, "item")) else {
            continue;
        };
        let statement = raw(
            p,
            if p["corrected"] == true {
                "body"
            } else {
                "proposition"
            },
        )
        .trim();
        if statement.is_empty()
            || statement.chars().count() > 240
            || statement.contains(['\r', '\n'])
            || statement.ends_with(['?', '？'])
            || p["sourceVersion"] != item["version"]
            || p["author"] != item["author"]
            || raw(p, "excerpt").trim().is_empty()
        {
            continue;
        }
        rows.push(
            json!({"source":"claim","id":p["id"],"item":item["id"],"title":item["title"],
            "revision":[item["version"],p["version"]],"text":p["excerpt"],"proposition":statement,
            "conditions":p["conditions"]}),
        );
    }
    // Public extraction can complete after the personal job. Keep the
    // original version addressable when a claim appears in the meantime.
    for item in array(data, "items") {
        let id = raw(item, "id");
        if items.contains_key(id) && !raw(item, "body").trim().is_empty() {
            rows.push(
                json!({"source":"item","id":id,"item":id,"title":item["title"],
                "revision":item["version"],"text":item["body"],"conditions":"",
                "truncated":item["bodyTruncated"]}),
            );
        }
    }
    for note in array(data, "experiences") {
        if note["owner"] != owner || note.get("space").is_some_and(|space| space != "personal") {
            continue;
        }
        let details = &note["details"];
        let mut text = vec![raw(note, "summary")];
        for step in array(details, "steps") {
            if !raw(step, "observation").trim().is_empty() {
                text.extend([raw(step, "action"), raw(step, "observation")]);
            }
        }
        let mut conditions = vec![raw(note, "conditions")];
        if note["outcome"] == "unverified" {
            conditions.push("outcome=unverified");
        }
        conditions.extend(
            array(details, "limitations")
                .iter()
                .filter_map(Value::as_str),
        );
        rows.push(json!({"source":"experience","id":note["id"],"title":note["title"],
            "revision":note["revision"],"text":text.join("\n"),"conditions":conditions.join("\n").trim()}));
    }
    for row in &mut rows {
        row["fingerprint"] = json!(digest(&json!([owner, row])));
    }
    rows
}

// A fingerprint identifies a snapshot, not a passage. Independently verify
// the identity, quote and stance of every observation before reuse.
fn grounded(group: &Value, originals: &HashMap<&str, &Value>) -> bool {
    let mut seen = HashSet::new();
    let evidence = array(group, "evidence");
    group["mode"] != "invalid"
        && !raw(group, "statement").trim().is_empty()
        && evidence.iter().any(|e| e["stance"] == "support")
        && evidence.iter().all(|e| {
            let Some(row) = originals.get(raw(e, "fingerprint")) else {
                return false;
            };
            let excerpt = raw(e, "excerpt");
            e["mode"] != "invalid"
                && e["source"] == row["source"]
                && e["id"] == row["id"]
                && e["item"] == row["item"]
                && matches!(raw(e, "stance"), "support" | "refute")
                && !excerpt.trim().is_empty()
                && excerpt.chars().count() <= 240
                && raw(row, "text").contains(excerpt)
                && e.get("resultQuote").is_none_or(|q| {
                    q.as_str()
                        .is_some_and(|q| !q.trim().is_empty() && excerpt.contains(q))
                })
                && seen.insert((raw(e, "fingerprint"), excerpt))
        })
}

fn originals(rows: &[Value]) -> HashMap<&str, &Value> {
    rows.iter().map(|s| (raw(s, "fingerprint"), s)).collect()
}

// A demo can illustrate a legacy group, but it cannot turn a confirmed
// live observation into simulated evidence or feed simulation into a paid run.
fn compatible(group: &Value, live: bool) -> bool {
    let allowed = |v: &Value| {
        if live {
            v["mode"] == "live"
        } else {
            v["mode"] != "live"
        }
    };
    allowed(group) && array(group, "evidence").iter().all(allowed)
}

pub(super) fn valid_groups(data: &mut Value, owner: &str) -> Value {
    let rows = sources(data, owner);
    let valid = originals(&rows);
    let mut groups = data["groups"].take();
    if let Some(list) = groups.as_array_mut() {
        list.retain(|g| grounded(g, &valid));
    }
    groups
}

pub(super) fn project(data: &mut Value, owner: &str) {
    let mut groups = valid_groups(data, owner);
    // Only the cited private records and fallback originals are needed by
    // the reader. Never expose the worker's candidate list or source keys.
    let mut notes = HashSet::new();
    let mut posts: HashMap<&str, Vec<&str>> = HashMap::new();
    for group in groups.as_array_mut().into_iter().flatten() {
        if let Some(fields) = group.as_object_mut() {
            fields.remove("receipt");
        }
        for entry in group["evidence"].as_array_mut().into_iter().flatten() {
            if let Some(e) = entry.as_object_mut() {
                e.remove("fingerprint");
                e.remove("receipt");
            }
            match raw(entry, "source") {
                "experience" => {
                    notes.insert(raw(entry, "id").to_owned());
                }
                "item" => {
                    posts
                        .entry(raw(entry, "id"))
                        .or_default()
                        .push(raw(entry, "excerpt"));
                }
                _ => {}
            }
        }
    }
    if let Some(records) = data["experiences"].as_array_mut() {
        records.retain(|note| notes.contains(raw(note, "id")));
    }
    for item in data["items"].as_array_mut().into_iter().flatten() {
        let Some(excerpts) = posts.get(raw(item, "id")) else {
            item["body"] = Value::Null;
            continue;
        };
        // The client checks quotations against this field, while the full
        // original opens separately. Share overlapping passages only once.
        let body = raw(item, "body");
        let mut ranges: Vec<_> = excerpts
            .iter()
            .filter(|text| !text.trim().is_empty())
            .filter_map(|text| body.find(*text).map(|start| (start, start + text.len())))
            .collect();
        ranges.sort_unstable();
        let mut visible = String::new();
        let mut end = 0;
        for (start, next) in ranges {
            if next > end {
                if start > end && !visible.is_empty() {
                    visible.push_str("\n…\n");
                }
                visible.push_str(&body[start.max(end)..next]);
                end = next;
            }
        }
        if visible != body {
            item["bodyTruncated"] = json!(true);
            item["body"] = Value::String(visible);
        }
    }
    data["knowledge"] = json!({"groups":groups});
}

#[cfg(test)]
fn select(rows: Vec<Value>, keys: &[String]) -> Result<Vec<Value>> {
    let mut inputs: HashMap<_, _> = rows
        .into_iter()
        .map(|r| (raw(&r, "fingerprint").to_owned(), r))
        .collect();
    keys.iter()
        .enumerate()
        .map(|(i, k)| {
            let mut row = inputs
                .remove(k)
                .ok_or_else(|| Problem::new(409, "Source changed"))?;
            row["index"] = json!(i + 1);
            Ok(row)
        })
        .collect()
}

fn attach(mut group: Value, inputs: &[Value]) -> Result<Value> {
    for citation in group["evidence"]
        .as_array_mut()
        .ok_or_else(Problem::invalid)?
    {
        let index = citation["index"]
            .as_u64()
            .and_then(|v| v.checked_sub(1))
            .ok_or_else(Problem::invalid)?;
        let row = inputs.get(index as usize).ok_or_else(Problem::invalid)?;
        citation
            .as_object_mut()
            .ok_or_else(Problem::invalid)?
            .remove("index");
        for key in ["source", "id", "item", "fingerprint"] {
            if let Some(value) = row.get(key) {
                citation[key] = value.clone();
            }
        }
    }
    Ok(group)
}

async fn persist(
    pool: &PgPool,
    job_id: &str,
    owner: &str,
    inputs: &[Value],
    keys: &[String],
    result: Value,
) -> Result<()> {
    let mut tx = pool.begin().await?;
    // Do not keep row locks or a database connection across inference. Check
    // again afterwards under locks shared with source invalidation triggers.
    let ids = |field: &str| {
        inputs
            .iter()
            .filter_map(|r| r[field].as_str())
            .collect::<Vec<_>>()
    };
    let posts = ids("item");
    let notes: Vec<_> = inputs
        .iter()
        .filter(|r| r["source"] == "experience")
        .map(|r| raw(r, "id"))
        .collect();
    sqlx::query("SELECT id FROM users WHERE id=$1 AND NOT banned FOR NO KEY UPDATE")
        .bind(owner)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| Problem::new(403, "Account unavailable"))?;
    sqlx::query("SELECT id FROM items WHERE id=ANY($1) ORDER BY id FOR SHARE")
        .bind(&posts)
        .fetch_all(&mut *tx)
        .await?;
    sqlx::query("SELECT target FROM marks WHERE owner=$1 AND kind='bookmark' AND target=ANY($2) ORDER BY target FOR SHARE")
        .bind(owner).bind(&posts).fetch_all(&mut *tx).await?;
    sqlx::query("SELECT id FROM experiences WHERE owner=$1 AND space='personal' AND id=ANY($2) ORDER BY id FOR SHARE")
        .bind(owner).bind(&notes).fetch_all(&mut *tx).await?;
    let receipt = sqlx::query_as::<_,(String,String)>(
        "SELECT l.id,l.provider FROM knowledge_jobs j
         JOIN knowledge_rules r ON r.owner=j.owner AND r.revision=j.rule_revision
         JOIN usage_ledger l ON l.id=j.debit AND l.payer=j.owner AND l.automation_rule=j.rule_revision
           AND l.connection_id=r.connection_id AND l.model=r.model AND l.purpose='automation'
           AND l.run_status='succeeded' AND l.status IN ('charged','uncertain') AND l.provider<>''
         WHERE j.id=$1 AND j.owner=$2 AND j.status='running' FOR SHARE OF l,r"
    ).bind(job_id).bind(owner).fetch_optional(&mut *tx).await?
        .ok_or_else(|| Problem::new(409,"Missing knowledge receipt"))?;
    let live = receipt.1 != "demo";
    // A source edit by another author can delete a group referenced only
    // through a comparison statement or a matching result. Lock exactly
    // those rows, even if their last update was years ago.
    let touched: Vec<_> = array(&result, "groups")
        .iter()
        .chain(inputs.first().into_iter().flat_map(|r| array(r, "catalog")))
        .map(|g| group_key(g, live))
        .collect();
    sqlx::query(
        "SELECT key FROM personal_knowledge WHERE owner=$1 AND key=ANY($2)
        ORDER BY key FOR UPDATE",
    )
    .bind(owner)
    .bind(&touched)
    .fetch_all(&mut *tx)
    .await?;
    let data: Value = sqlx::query_scalar(home_insights::INSIGHTS)
        .bind(owner)
        .bind(true)
        .fetch_one(&mut *tx)
        .await?;
    let current = sources(&data, owner);
    let valid = originals(&current);
    check(
        keys.len() == inputs.len()
            && keys.iter().zip(inputs).all(|(key, row)| {
                key == raw(row, "fingerprint") && valid.contains_key(key.as_str())
            }),
        409,
        "Source changed",
    )?;
    let reusable = |g: &Value| compatible(g, live) && grounded(g, &valid);
    // A comparison statement can depend on a private source omitted from
    // the model's excerpt shortlist. Don't resurrect it after revocation.
    for hint in inputs.first().into_iter().flat_map(|r| array(r, "catalog")) {
        check(
            array(&data, "groups").iter().any(|g| {
                g["statement"] == hint["statement"]
                    && g["conditions"] == hint["conditions"]
                    && reusable(g)
            }),
            409,
            "Previous evidence changed",
        )?;
    }
    // The rule FK cancels queued and in-flight results on revocation. Mark
    // delivery and write its groups in the same transaction.
    let updated = sqlx::query("UPDATE knowledge_jobs SET status='succeeded',finished_at=clock_timestamp(),
        lease_until=NULL WHERE id=$1 AND owner=$2 AND status='running' AND lease_until>clock_timestamp()")
        .bind(job_id).bind(owner).execute(&mut *tx).await?;
    check(updated.rows_affected() == 1, 409, "Automation expired")?;
    let mut groups = vec![];
    for g in array(&result, "groups") {
        let mut group = attach(g.clone(), inputs)?;
        group["receipt"] = json!(receipt.0);
        for e in group["evidence"].as_array_mut().unwrap() {
            e["receipt"] = json!(receipt.0);
        }
        groups.push(group);
    }
    // A later batch may only address part of a proposition. Keep earlier
    // evidence (especially counterexamples) that wasn't sent for reassessment.
    for old in array(&data, "groups") {
        if (old["mode"] == "live") != live {
            continue;
        }
        let previous = array(old, "evidence");
        if let Some(next) = groups
            .iter_mut()
            .find(|g| g["statement"] == old["statement"] && g["conditions"] == old["conditions"])
        {
            check(reusable(old), 409, "Previous evidence changed")?;
            let entries = next["evidence"]
                .as_array_mut()
                .ok_or_else(Problem::invalid)?;
            for e in previous {
                if let Some(new) = entries.iter_mut().find(|new| {
                    new["fingerprint"] == e["fingerprint"] && new["excerpt"] == e["excerpt"]
                }) {
                    check(new["stance"] == e["stance"], 409, "Conflicting evidence")?;
                    *new = e.clone();
                } else {
                    entries.push(e.clone());
                }
            }
        }
    }
    for g in groups.iter().rev() {
        // A new contradiction may cite only the new source. It can be
        // accepted only after restoring the original support above.
        check(grounded(g, &valid), 409, "Missing or changed evidence")?;
        sqlx::query("INSERT INTO personal_knowledge(owner,key,payload) VALUES ($1,$2,$3)
            ON CONFLICT(owner,key) DO UPDATE SET payload=excluded.payload,updated_at=clock_timestamp()")
            .bind(owner).bind(group_key(g, live)).bind(g).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(())
}

fn group_key(group: &Value, live: bool) -> String {
    // Preserve legacy keys. A new live conclusion can coexist with the
    // same wording in an unattributed or simulated group without inheriting it.
    if live {
        digest(&json!(["live", group["statement"], group["conditions"]]))
    } else {
        digest(&json!([group["statement"], group["conditions"]]))
    }
}

async fn rule_status(site: &Site, owner: &str) -> Result<Value> {
    let available = site.personal != jobs::Mode::Off;
    let mut db = site.pool.acquire().await?;
    // Count the same distinct targets the transaction will import. Only the
    // original grant displays import progress. Later grants are incremental.
    let mut data: Value = sqlx::query_scalar(
        "SELECT jsonb_strip_nulls(jsonb_build_object(
            'owner',member.owner,'ruleRevision',r.revision,'firstRun',h.owner IS NULL,
            'historyCount',CASE WHEN h.owner IS NULL THEN (SELECT count(*) FROM knowledge_history_sources($1))
                                WHEN h.first_revision=r.revision THEN h.total ELSE 0 END,
            'connectionId',r.connection_id,'model',r.model,'grant',r.grant_version,
            'pending',stats.pending,'historyPending',stats.history_pending,'historyFailed',stats.history_failed,
            'historySucceeded',stats.history_succeeded,
            'historyInvalidated',CASE WHEN h.first_revision=r.revision THEN
                greatest(0,h.total-stats.history_active) ELSE 0 END,
            'incrementalSucceeded',stats.incremental_succeeded,
            'incrementalPending',stats.incremental_pending,'incrementalFailed',stats.incremental_failed,
            'pausedForBudget',coalesce(r.resume_at > now() AND stats.pending>0,false),
            'lastStatus',last.status,'error',last.error))
         FROM (SELECT $1::text AS owner) member
         LEFT JOIN knowledge_initializations h ON h.owner=member.owner
         LEFT JOIN knowledge_rules r ON r.owner=member.owner
         CROSS JOIN LATERAL (
            SELECT count(*) FILTER (WHERE status IN ('running','pending')) AS pending,
              count(*) FILTER (WHERE is_history) AS history_active,
              count(*) FILTER (WHERE NOT is_history AND status IN ('running','pending')) AS incremental_pending,
              count(*) FILTER (WHERE NOT is_history AND status IN ('failed','uncertain')) AS incremental_failed,
              count(*) FILTER (WHERE NOT is_history AND status='succeeded') AS incremental_succeeded,
              count(*) FILTER (WHERE is_history AND status IN ('running','pending')) AS history_pending,
              count(*) FILTER (WHERE is_history AND status IN ('failed','uncertain')) AS history_failed,
              count(*) FILTER (WHERE is_history AND status='succeeded') AS history_succeeded
            FROM knowledge_jobs WHERE owner=r.owner
         ) stats
         LEFT JOIN LATERAL (
            SELECT status,error FROM knowledge_jobs WHERE owner=r.owner ORDER BY coalesce(finished_at,created_at) DESC,id DESC LIMIT 1
         ) last ON true")
        .bind(owner).fetch_one(&mut *db).await?;
    let mut enabled = false;
    if let Some(id) = data["connectionId"].as_str() {
        let grant = site.auth.load(&mut db, owner, id, false).await?;
        enabled = grant.as_ref().is_some_and(|g| {
            symbia_personal::knowledge_grant_version(g) == data["grant"]
                && g.provider.models.iter().any(|m| m == raw(&data, "model"))
        });
        if let Some(g) = grant.filter(|_| enabled) {
            data["mode"] = json!(if g.provider.id == "demo" {
                "demo"
            } else {
                "live"
            });
            data["provider"] = json!(g.provider.id);
        } else {
            data["mode"] = json!("unknown");
            data["error"] = json!("changed");
        }
    }
    data.as_object_mut().unwrap().remove("grant");
    data["available"] = json!(available);
    data["enabled"] = json!(enabled);
    Ok(data)
}

pub(super) async fn rule(State(site): State<Site>, req: Request) -> Result<Response> {
    let member = home_insights::account(&site, req.headers()).await?;
    let owner = &member.user.id;
    if req.method() == Method::POST {
        let bytes = axum::body::to_bytes(req.into_body(), 4096)
            .await
            .map_err(|_| Problem::invalid())?;
        let body: RequestBody = serde_json::from_slice(&bytes).map_err(|_| Problem::invalid())?;
        if body.enabled {
            check(
                body.confirmed && body.connection_id.is_some() && body.model.is_some(),
                400,
                "Confirm automation",
            )?;
            check(
                site.personal != jobs::Mode::Off,
                403,
                "Personal automation disabled",
            )?;
            let connection = json!({"id":body.connection_id,"settingsVersion":body.settings_version,
                "experienceRevision":body.experience_revision,"firstRun":body.first_run,
                "historyCount":body.history_count,"ruleRevision":body.rule_revision});
            symbia_personal::authorize_knowledge(
                &site.pool,
                &site.auth,
                &member,
                &connection,
                body.model.as_deref().ok_or_else(Problem::invalid)?,
            )
            .await?;
            site.wake.1.notify_one();
        } else {
            // Serialize with authorizations before taking a fresh snapshot.
            // A stale confirmation must not revoke a replacement grant.
            let mut tx = site.pool.begin().await?;
            sqlx::query("SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE")
                .bind(owner)
                .fetch_one(&mut *tx)
                .await?;
            if let Some(expected) = body.rule_revision {
                let actual: Option<String> =
                    sqlx::query_scalar("SELECT revision FROM knowledge_rules WHERE owner=$1")
                        .bind(owner)
                        .fetch_optional(&mut *tx)
                        .await?;
                check(
                    actual.is_none_or(|revision| revision == expected),
                    409,
                    "Knowledge grant changed",
                )?;
            }
            sqlx::query("DELETE FROM knowledge_rules WHERE owner=$1")
                .bind(owner)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
        }
    }
    let data = rule_status(&site, owner).await?;
    Ok(([(header::CACHE_CONTROL, "private, no-store")], Json(data)).into_response())
}

#[cfg(test)]
mod tests;
