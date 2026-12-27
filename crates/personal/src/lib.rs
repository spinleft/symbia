//! Personal requests and opt-in background work share the owner's balance.
//! Never return a stored prompt or copy private source IDs to public records.
use chrono::{DateTime, SecondsFormat, Utc};
use regex::Regex;
use rust_decimal::{Decimal, prelude::ToPrimitive};
use serde_json::{Value as V, json};
use sqlx::{PgConnection as Db, PgPool};
use std::{collections::HashMap, sync::LazyLock, time::Instant};
use symbia_app::Action;
use symbia_contracts::{Problem, Result};
use symbia_domain::{check, digest, parse, safe_summary};
use symbia_identity::{Auth, Connection, Identity, MonthlyLimit};

macro_rules! run {
    ($db:expr,$sql:expr $(,$arg:expr)* $(,)?)=>{sqlx::query($sql)$(.bind($arg))*.execute(&mut *$db).await?.rows_affected()};
}
macro_rules! one {
    ($db:expr,$sql:expr $(,$arg:expr)* $(,)?)=>{sqlx::query_scalar::<_,V>(&format!("SELECT row_to_json(r) FROM ({}) r",$sql))$(.bind($arg))*.fetch_optional(&mut *$db).await?.unwrap_or_default()};
}
macro_rules! rows {
    ($db:expr,$sql:expr $(,$arg:expr)* $(,)?)=>{sqlx::query_scalar::<_,V>(&format!("SELECT row_to_json(r) FROM ({}) r",$sql))$(.bind($arg))*.fetch_all(&mut *$db).await?};
}

mod ask;
mod automation;
mod knowledge;
mod model;
mod worker;
pub use knowledge::{
    authorize_knowledge, knowledge_fits, knowledge_grant_version, synthesize_knowledge,
};
pub use worker::step;

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn s<'a>(v: &'a V, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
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
fn list(v: &V) -> Vec<V> {
    v.as_array().cloned().unwrap_or_default()
}
fn decimal(v: &V) -> Result<Decimal> {
    let raw = v.to_string();
    raw.parse()
        .or_else(|_| Decimal::from_scientific(&raw))
        .map_err(|_| Problem::invalid())
}
fn amount(d: Decimal) -> V {
    if d.fract() == Decimal::ZERO {
        json!(d.to_i64())
    } else {
        json!(d.to_f64())
    }
}
fn budget(c: &Connection) -> (&'static str, Decimal) {
    if c.provider.personal_tokens {
        ("tokens", Decimal::from(36864))
    } else {
        ("usd", c.provider.max_cost)
    }
}
fn permits_unlimited_rule(c: &Connection) -> bool {
    c.monthly_limit != MonthlyLimit::Unspecified || c.provider.id == "demo"
}
fn grant_version(c: &Connection) -> String {
    c.credential_version.clone().unwrap_or_else(|| {
        digest(&json!([
            c.id,
            c.revision,
            c.provider.id,
            c.provider.endpoint,
            amount(c.provider.max_cost),
            c.monthly_limit
        ]))
    })
}
async fn owner(db: &mut Db, u: &str) -> Result<V> {
    let user = one!(
        db,
        "SELECT model_policy_revision::text AS revision,experience_mode AS mode FROM users WHERE id=$1 AND NOT banned FOR NO KEY UPDATE",
        u
    );
    check(!user.is_null(), 403, "Account unavailable")?;
    Ok(user)
}
async fn agent(db: &mut Db, u: &str) -> Result<String> {
    let (role, name) = ("personal", "Personal Agent");
    let key = format!("{role}-{u}");
    let enabled: bool = sqlx::query_scalar(
        "INSERT INTO agents(id,owner,name,role) VALUES($1,$2,$3,$4)
        ON CONFLICT(id) DO UPDATE SET owner=excluded.owner RETURNING enabled",
    )
    .bind(&key)
    .bind(u)
    .bind(name)
    .bind(role)
    .fetch_one(&mut *db)
    .await?;
    check(enabled, 403, "Agent disabled")?;
    Ok(key)
}
fn mode() -> String {
    std::env::var("PERSONAL_AUTOMATION")
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "wake".into())
}

pub async fn dispatch(
    pool: &PgPool,
    auth: &Auth,
    member: &Identity,
    request: &Action<'_>,
) -> Result<V> {
    check(member.scopes.is_none(), 403, "Browser session required")?;
    check(!member.user.banned, 403, "Suspended")?;
    let u = &member.user.id;
    if request.route == "/ask" {
        return ask::ask(pool, auth, u, request).await;
    }
    let mut db = pool.begin().await?;
    let user = owner(&mut db, u).await?;
    let result = automation::apply(&mut db, auth, u, &user, request).await?;
    db.commit().await?;
    Ok(result)
}

#[cfg(test)]
mod tests;
