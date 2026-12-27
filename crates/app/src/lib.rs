//! Transactional use cases. HTTP, MCP and workers must enter through the same checks.
use serde_json::{Value as V, json};
use sqlx::{PgConnection as Db, PgPool};
use std::collections::{HashMap, HashSet};
use symbia_contracts::{Problem, Result};
use symbia_domain::{check, digest, safe_summary};
use uuid::Uuid;

macro_rules! run {
    ($db:expr,$sql:expr $(,$arg:expr)* $(,)?)=>{sqlx::query($sql)$(.bind($arg))*.execute(&mut *$db).await?.rows_affected()};
}
macro_rules! one {
    ($db:expr,$sql:expr $(,$arg:expr)* $(,)?)=>{sqlx::query_scalar::<_,V>(&format!("SELECT to_jsonb(r) FROM ({}) r",$sql))$(.bind($arg))*.fetch_optional(&mut *$db).await?.unwrap_or_default()};
}
macro_rules! rows {
    ($db:expr,$sql:expr $(,$arg:expr)* $(,)?)=>{sqlx::query_scalar::<_,V>(&format!("SELECT to_jsonb(r) FROM ({}) r",$sql))$(.bind($arg))*.fetch_all(&mut *$db).await?};
}
fn id() -> String {
    Uuid::new_v4().to_string()
}
fn s<'a>(v: &'a V, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn int(v: &V, k: &str) -> Option<i32> {
    v[k].as_i64().and_then(|n| n.try_into().ok())
}
fn list(v: &V) -> Vec<String> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|x| x.as_str().map(str::to_owned))
        .collect()
}
fn unique(v: &V) -> Vec<String> {
    let mut a = list(v);
    let mut seen = HashSet::new();
    a.retain(|x| seen.insert(x.clone()));
    a
}
fn ok() -> V {
    json!({"ok":true})
}
async fn audit(db: &mut Db, user: &str, op: &str, target: &str) -> Result<()> {
    run!(
        db,
        "INSERT INTO audit(actor,action,target) VALUES($1,$2,$3)",
        user,
        op,
        target
    );
    Ok(())
}
pub struct Actor<'a> {
    pub owner: &'a str,
    pub connection: &'a str,
    pub space: &'a str,
    pub session: bool,
    pub can_read_experiences: bool,
    pub admin: bool,
}
pub struct Action<'a> {
    pub route: &'a str,
    pub target: &'a str,
    pub data: &'a V,
    pub key: Option<&'a str>,
    pub demo: bool,
}

mod account;
mod actions;
pub mod automation;
pub mod community;
pub mod pending;
pub mod personal;
pub mod proposals;
pub use account::{account, dashboard, notification_page, runs};
pub use actions::apply;
pub use personal::alerts;

pub async fn mutate(pool: &PgPool, actor: &Actor<'_>, request: Action<'_>) -> Result<V> {
    let mut db = pool.begin().await?;
    let user = one!(
        db,
        "SELECT banned,role FROM users WHERE id=$1 FOR UPDATE",
        actor.owner
    );
    check(!user.is_null(), 401, "Please sign in")?;
    check(user["banned"] != true, 403, "Suspended")?;
    check(
        !actor.admin || (actor.session && user["role"] == "admin"),
        403,
        "Moderator required",
    )?;
    let result = match request.route.split('/').nth(1).unwrap_or_default() {
        "experiences" | "attempts" => personal::action(&mut db, actor, &request).await?,
        "proposals" => proposals::act(&mut db, actor, &request).await?,
        _ => apply(&mut db, actor, &request).await?,
    };
    db.commit().await?;
    Ok(result)
}

mod graph;
mod questions;
