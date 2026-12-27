//! Project a discussion only when its event, receipt, and every quotation
//! agree with the comments in this detail page's read-only snapshot.
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use std::collections::{HashMap, HashSet};
use symbia_contracts::Result;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Block<'a> {
    body: &'a str,
    #[serde(borrow)]
    sources: Vec<Citation<'a>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Citation<'a> {
    id: &'a str,
    excerpt: &'a str,
}

fn valid(blocks: &Value, comments: &[Value], eligible: &[String], included: i32) -> bool {
    let Ok(blocks) = Vec::<Block>::deserialize(blocks) else {
        return false;
    };
    let ids: HashSet<_> = eligible.iter().map(String::as_str).collect();
    let originals: HashMap<_, _> = comments
        .iter()
        .filter_map(|c| Some((c["id"].as_str()?, c["body"].as_str()?)))
        .filter(|(id, _)| ids.contains(id))
        .collect();
    let mut referenced = HashSet::new();
    blocks.len() <= 4
        && blocks.iter().all(|block| {
            let mut cited = HashSet::new();
            !block.body.trim().is_empty()
                && block.body.chars().count() <= 300
                && (1..=4).contains(&block.sources.len())
                && block.sources.iter().all(|source| {
                    referenced.insert(source.id);
                    cited.insert(source.id)
                        && !source.excerpt.trim().is_empty()
                        && source.excerpt.chars().count() <= 240
                        && originals
                            .get(source.id)
                            .is_some_and(|body| body.contains(source.excerpt))
                })
        })
        && referenced.len() <= included as usize
}

fn status_only(status: &str, total: usize) -> Value {
    json!({"status":status,"model":"","blocks":[],"included":0,"total":total,"partial":false})
}

pub(super) async fn read(conn: &mut PgConnection, item: &str, comments: &[Value]) -> Result<Value> {
    let row = sqlx::query(
        "SELECT j.status,j.blocks,j.total,j.included,j.partial,l.model,
           ARRAY(SELECT c.id FROM discussion_comments c WHERE c.item=j.item) AS eligible
         FROM discussion_jobs j LEFT JOIN usage_ledger l
           ON l.id=j.debit AND l.event=j.id AND l.payer='official' AND l.purpose='maintenance'
          AND l.workload='discussion' AND l.provider='gateway' AND l.run_status='succeeded'
          AND l.status='charged'
         WHERE j.item=$1",
    )
    .bind(item)
    .fetch_optional(conn)
    .await?;
    let Some(row) = row else {
        return Ok(status_only("empty", 0));
    };
    let status: &str = row.try_get("status")?;
    let eligible: Vec<String> = row.try_get("eligible")?;
    let total = eligible.len();
    if status != "done" {
        return Ok(status_only(status, total));
    }
    let model: Option<&str> = row.try_get("model")?;
    let blocks: Value = row.try_get("blocks")?;
    let included: i32 = row.try_get("included")?;
    let partial: bool = row.try_get("partial")?;
    if model.is_none_or(|name| name.trim().is_empty())
        || row.try_get::<i32, _>("total")? as usize != total
        || !(1..=64).contains(&included)
        || (included as usize != total && !partial)
        || !valid(&blocks, comments, &eligible, included)
    {
        return Ok(status_only("failed", total));
    }
    let status = if blocks.as_array().is_some_and(Vec::is_empty) {
        "empty"
    } else {
        "done"
    };
    Ok(
        json!({"status":status,"model":model,"blocks":blocks,"included":included,
              "total":total,"partial":partial}),
    )
}
