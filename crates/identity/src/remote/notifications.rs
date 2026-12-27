//! GET /mcp is an invalidation channel, never a transport for tool results.
//! Each stream starts with a fresh invalidation. This covers a deployment or
//! a gap in connectivity even if the client has no Last-Event-ID. There is
//! no session, replay log, or lookup of events belonging to another client.
use super::{Auth, Options};
use axum::{
    http::{StatusCode, header::CACHE_CONTROL},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
};
use futures_util::{StreamExt, stream};
use std::{convert::Infallible, future::pending, time::Duration};
use tokio::sync::{Semaphore, watch};
use uuid::Uuid;

// Long-lived responses outlive the per-minute request limiter. Reserve
// separate capacity for authorized callers. No per-stream task is spawned.
static PUBLIC: Semaphore = Semaphore::const_new(512);
static AUTHORIZED: Semaphore = Semaphore::const_new(512);
const RECHECK: Duration = if cfg!(test) {
    Duration::from_millis(50)
} else {
    Duration::from_secs(60)
};

fn invalidation() -> Event {
    Event::default()
        .event("message")
        .id(Uuid::new_v4().to_string())
        .retry(Duration::from_secs(3))
        .data(r#"{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}"#)
}

pub(super) fn listen(
    auth: Auth,
    access_hash: Option<String>,
    options: Options,
    shutdown: Option<watch::Receiver<bool>>,
) -> Response {
    let limit = if access_hash.is_some() {
        &AUTHORIZED
    } else {
        &PUBLIC
    };
    let Ok(permit) = limit.try_acquire() else {
        return (StatusCode::SERVICE_UNAVAILABLE, [("retry-after", "30")]).into_response();
    };
    // The lifetime of both the permit and the database checks is tied to
    // the response body. Shutdown must also interrupt an in-flight lookup.
    let stop = async move {
        let _permit = permit;
        let Some(mut rx) = shutdown else {
            return pending::<()>().await;
        };
        let _ = rx.wait_for(|stopping| *stopping).await;
    };
    let initial = stream::once(async { Ok::<_, Infallible>(invalidation()) });
    let changes = stream::unfold(Some((auth, access_hash, options)), |state| async move {
        let (auth, access, mut previous) = state?;
        // The public catalog is compiled into the server. It only changes
        // across deployments, which close these streams before draining.
        let Some(hash) = access else {
            return pending().await;
        };
        loop {
            tokio::time::sleep(RECHECK).await;
            // POST always authorizes independently, including between checks.
            // On a database error, close the stream and let GET retry.
            let identity = auth.lookup(&hash).await.ok()?;
            let Some(scopes) = identity.and_then(|i| i.scopes) else {
                // An expired, revoked or rotated credential cannot stay
                // subscribed. Signal stale discovery before closing.
                return Some((Ok(invalidation()), None));
            };
            if previous.scopes.as_ref() == Some(&scopes) {
                continue;
            }
            let current = Options {
                scopes: Some(scopes),
                ..Default::default()
            };
            let changed = previous.toolset_hash() != current.toolset_hash();
            previous = current;
            if changed {
                return Some((Ok(invalidation()), Some((auth, Some(hash), previous))));
            }
        }
    });
    let stream = initial.chain(changes).take_until(stop);
    let mut response = Sse::new(stream)
        .keep_alive(KeepAlive::default().interval(Duration::from_secs(15)))
        .into_response();
    let headers = response.headers_mut();
    headers.insert(CACHE_CONTROL, "no-store, no-transform".parse().unwrap());
    headers.insert("x-accel-buffering", "no".parse().unwrap());
    response
}
