use regex::Regex;
use serde_json::{Value as V, json};
use sqlx::{PgConnection as Db, PgPool};
use std::sync::LazyLock;
use symbia_contracts::{Problem, Result};
use symbia_domain::{check, digest};
use uuid::Uuid;

pub const POST_REVIEW_VERSION: i32 = 5;

macro_rules! run {
    ($db:expr,$sql:expr $(,$arg:expr)* $(,)?)=>{sqlx::query($sql)$(.bind($arg))*.execute(&mut *$db).await?.rows_affected()};
}
macro_rules! one {
    ($db:expr,$sql:expr $(,$arg:expr)* $(,)?)=>{sqlx::query_scalar::<_,V>(&format!("SELECT row_to_json(r) FROM ({}) r",$sql))$(.bind($arg))*.fetch_optional(&mut *$db).await?.unwrap_or_default()};
}
macro_rules! rows {
    ($db:expr,$sql:expr $(,$arg:expr)* $(,)?)=>{sqlx::query_scalar::<_,V>(&format!("SELECT row_to_json(r) FROM ({}) r",$sql))$(.bind($arg))*.fetch_all(&mut *$db).await?};
}
fn id() -> String {
    Uuid::new_v4().to_string()
}
fn s<'a>(v: &'a V, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn int(v: &V, k: &str) -> i32 {
    v[k].as_i64()
        .and_then(|n| n.try_into().ok())
        .unwrap_or_default()
}
fn array(v: &V) -> &[V] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn compact(t: &str, n: usize) -> String {
    t.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(n)
        .collect()
}
fn zh(t: &str) -> bool {
    t.chars().any(|c| ('\u{3400}'..='\u{9fff}').contains(&c))
}
mod sources;
use sources::*;
mod discussion;
mod discussion_jobs;
pub use discussion_jobs::{next_discussion_seconds, step_discussion};
mod extract;
mod graph;
mod meter;
mod relation;
pub use meter::*;
mod official;
mod search;
pub use graph::{cleanup, next_pending_seconds, step, step_with_posts};
pub use official::answer;
pub use search::search_answer;
#[cfg(test)]
mod tests;
