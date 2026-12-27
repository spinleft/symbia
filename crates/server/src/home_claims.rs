//! Anonymous, read-only keyword search for the community claims page.
use super::*;
use axum::extract::Query;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ClaimQuery {
    #[serde(default)]
    q: String,
    #[serde(default)]
    cursor: u32,
}

pub(super) async fn handle(
    State(site): State<Site>,
    Query(query): Query<ClaimQuery>,
) -> Result<Response> {
    let page = symbia_postgres::graph::browse(
        &site.pool,
        &query.q,
        query.cursor,
        site.local_analysis.is_some(),
    )
    .await?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(page)).into_response())
}
