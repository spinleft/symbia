use super::*;
use symbia_app::{Action, Actor};
use symbia_contracts::route;
use symbia_domain::parse;
use symbia_postgres as pg;

fn scope(route: &str, method: &str) -> &'static str {
    match (route, method) {
        ("/agent-policy", "get") => "policy",
        ("/proposals", "post") => "draft:create",
        ("/experiences/search", _) => "experience:read",
        ("/experiences", _) => "experience:write",
        ("/attempts/search" | "/attempts/alerts", _) => "attempt:read",
        ("/attempts" | "/attempts/{id}/record" | "/attempts/mode", _) => "attempt:write",
        ("/tasks", "get") => "tasks",
        (
            "/graph"
            | "/search"
            | "/items"
            | "/items/{id}"
            | "/items/{id}/progress"
            | "/practices/{id}"
            | "/public-answers/{id}"
            | "/questions"
            | "/feed"
            | "/changes",
            "get",
        )
        | ("/practices/search", "post") => "read",
        _ => "session",
    }
}
fn require(user: Option<&Identity>, h: &HeaderMap, scope: &str) -> Result<()> {
    if h.contains_key(header::AUTHORIZATION) {
        check(
            user.is_some_and(|m| m.scopes.is_some()),
            401,
            "Invalid token",
        )?;
    }
    if let Some(scopes) = user.and_then(|m| m.scopes.as_ref()) {
        check(scope != "session", 403, "Browser session required")?;
        check(
            scope == "policy" || scopes.iter().any(|x| x == scope),
            403,
            "Missing scope",
        )?;
    }
    Ok(())
}

pub async fn handle(State(site): State<Site>, request: Request) -> Result<Response> {
    let (parts, body) = request.into_parts();
    let h = &parts.headers;
    let method = if parts.method == Method::HEAD {
        "get".to_string()
    } else {
        parts.method.as_str().to_ascii_lowercase()
    };
    let path = parts
        .uri
        .path()
        .strip_prefix("/api/v1")
        .ok_or_else(Problem::invalid)?;
    let mut params = HashMap::new();
    for (k, v) in url::form_urlencoded::parse(parts.uri.query().unwrap_or_default().as_bytes()) {
        check(
            params.insert(k.into_owned(), v.into_owned()).is_none(),
            400,
            "Invalid request",
        )?;
    }
    if path == "/openapi.json" && method == "get" {
        check(params.is_empty(), 400, "Invalid request")?;
        return Ok((
            [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
            include_str!("../../contracts/openapi.json"),
        )
            .into_response());
    }
    let (template, target) = route(&method, path, &params)?;
    let route = template.as_str();
    let verb = method.as_str();
    // Match literal route segments before decoding the single dynamic identifier.
    // The rate limiter and the permission table must see the same operation.
    let decoded = percent_encoding::percent_decode_str(&target)
        .decode_utf8()
        .map_err(|_| Problem::invalid())?;
    check(!decoded.contains(['/', '\\', '\0']), 400, "Invalid request")?;
    let path = if target.is_empty() {
        path.to_owned()
    } else {
        path.replacen(&target, &decoded, 1)
    };
    let target = decoded.into_owned();
    let permission = scope(route, verb);
    let public = permission == "read" || matches!(route, "/state" | "/tasks" | "/images/{id}");
    if site.readonly {
        check(
            verb == "get"
                && public
                && !h.contains_key(header::AUTHORIZATION)
                && !h.contains_key(header::COOKIE),
            403,
            "Read-only comparison",
        )?;
    }
    if route == "/images/{id}" {
        let image = pg::image(&site.pool, &target).await?;
        return Ok(([(header::CONTENT_TYPE, "image/webp")], image).into_response());
    }
    let (member, cookie) = if site.readonly {
        (None, None)
    } else if route == "/state" {
        site.auth.resolve_state(h).await?
    } else {
        (site.auth.resolve(h).await?, None)
    };
    require(member.as_ref(), h, permission)?;
    let m = member.as_ref();
    if let Some(expected) = header_value(h, "x-symbia-account") {
        check(
            m.is_some_and(|m| m.scopes.is_none() && m.user.id == expected),
            409,
            "Account changed",
        )?;
    }
    let admin = m.is_some_and(|m| m.user.role == "admin" && m.scopes.is_none() && !m.user.banned);
    if !public {
        let user = m.ok_or_else(|| Problem::new(401, "Please sign in"))?;
        check(!user.user.banned, 403, "Suspended")?;
    }
    let actor = m.map(|m| Actor {
        owner: &m.user.id,
        connection: m.token_id.as_deref().unwrap_or("web"),
        space: &m.space,
        admin,
        session: m.scopes.is_none(),
        can_read_experiences: m
            .scopes
            .as_ref()
            .is_none_or(|s| s.iter().any(|v| v == "experience:read")),
    });
    let mut data = if verb == "post" {
        let max = if route == "/items" {
            9 * 1024 * 1024
        } else {
            128 * 1024
        };
        let bytes = axum::body::to_bytes(body, max)
            .await
            .map_err(|_| Problem::new(413, "Invalid request"))?;
        let raw = serde_json::from_slice(&bytes).map_err(|_| Problem::invalid())?;
        parse(route, &raw).map_err(|e| {
            if route == "/practices/search" {
                Problem::new(400, "Invalid search")
            } else {
                e
            }
        })?
    } else {
        Value::Null
    };
    let key = header_value(h, "idempotency-key");
    check(
        h.get_all("idempotency-key").iter().count() <= 1
            && (!h.contains_key("idempotency-key") || key.is_some()),
        400,
        "Invalid request",
    )?;
    if route == "/items" && verb == "post" && data["images"] != json!([]) {
        check(
            actor.as_ref().is_some_and(|a| a.session),
            403,
            "Images require a browser session",
        )?;
        symbia_images::prepare(&mut data).await?;
    }
    let action = Action {
        route,
        target: &target,
        data: &data,
        key,
        demo: site.demo,
    };
    let value = match (route, verb) {
        ("/graph", "get") => pg::graph::query(&site.pool, &params).await?,
        (
            "/ask"
            | "/automations"
            | "/projects"
            | "/projects/{id}/sources"
            | "/rules/preview"
            | "/rules"
            | "/rules/{id}/pause"
            | "/automation-jobs/{id}/retry"
            | "/drafts/{id}/review"
            | "/projects/{id}"
            | "/project-sources/{id}"
            | "/rules/{id}"
            | "/drafts/{id}",
            _,
        ) => {
            symbia_personal::dispatch(
                &site.pool,
                &site.auth,
                m.ok_or_else(|| Problem::new(401, "Please sign in"))?,
                &action,
            )
            .await?
        }
        ("/public-answers", "post") => {
            symbia_inference::answer(&site.pool, &site.budget, &m.unwrap().user.id, &data, key)
                .await?
        }
        ("/state", "get") => state(&site, m, admin).await?,
        ("/tasks", "get") => {
            json!({"tasks":pg::tasks(&mut *site.pool.acquire().await?,actor.as_ref().map(|a|a.owner),admin).await?})
        }
        ("/practices/search", _) => pg::search_practices(&site.pool, &data).await?,
        (_, "get") if permission == "read" => {
            if route == "/changes" && h.contains_key(header::AUTHORIZATION) {
                check(m.is_some_and(|m| !m.user.banned), 403, "Suspended")?;
            }
            let result = pg::query(&site.pool, &path, &params).await?;
            if route == "/search"
                && params.get("view").is_some_and(|v| v == "agent")
                && let Some(query) = params.get("q")
            {
                connect_probe::observe(&site, query);
            }
            result
        }
        ("/attempts/alerts", "get") => {
            check(
                params.get("after").is_none_or(|s| !s.is_empty()),
                400,
                "Invalid request",
            )?;
            symbia_app::alerts(
                &mut *site.pool.acquire().await?,
                &m.unwrap().user.id,
                params.get("after").map(String::as_str).unwrap_or(""),
            )
            .await?
        }
        ("/proposals", "get") => {
            symbia_app::proposals::list(&mut *site.pool.acquire().await?, &m.unwrap().user.id)
                .await?
        }
        ("/agent-policy" | "/attempts/mode", "get") => {
            let user = m.unwrap();
            let mode: String = sqlx::query_scalar("SELECT experience_mode FROM users WHERE id=$1")
                .bind(&user.user.id)
                .fetch_one(&site.pool)
                .await?;
            let can = |s: &str| {
                user.scopes
                    .as_ref()
                    .is_none_or(|v| v.iter().any(|x| x == s))
            };
            if route == "/attempts/mode" {
                json!({"canWrite":mode!="off"})
            } else {
                json!({"mode":mode,"space":user.space,"scopes":user.scopes,
                    "canWrite":mode=="private" && can("experience:write"),"canRead":can("experience:read"),
                    "canPropose":user.scopes.is_some() && can("draft:create")})
            }
        }
        ("/admin", "get") => {
            check(admin, 403, "Moderator required")?;
            let mut v = symbia_app::dashboard(&site.pool).await?;
            v.as_object_mut().unwrap().extend(
                site.budget
                    .info(&site.pool)
                    .await?
                    .as_object()
                    .unwrap()
                    .clone(),
            );
            v
        }
        ("/model-runs", "get") => {
            json!({"runs":symbia_app::runs(&site.pool,&m.unwrap().user.id).await?})
        }
        (_, "post" | "delete") => {
            symbia_app::mutate(
                &site.pool,
                &actor.ok_or_else(|| Problem::new(401, "Please sign in"))?,
                action,
            )
            .await?
        }
        _ => return Err(Problem::new(503, "Operation unavailable on this instance")),
    };
    if !site.readonly && (route == "/state" || (verb != "get" && !route.ends_with("/search"))) {
        site.wake.both();
    }
    if route == "/items/{id}/progress" && value["pending"] == true && !site.readonly {
        site.wake.0.notify_one();
    }
    if route == "/automations" && !site.readonly {
        site.wake.1.notify_one();
    }
    let mut response = Json(value).into_response();
    if let Some(c) = cookie {
        response.headers_mut().insert(
            header::SET_COOKIE,
            c.parse().map_err(|_| Problem::unavailable())?,
        );
    }
    Ok(response)
}

async fn state(site: &Site, m: Option<&Identity>, admin: bool) -> Result<Value> {
    let owner = m.map(|m| m.user.id.as_str());
    let mut db = site.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *db)
        .await?;
    let mut v = pg::state(&mut db, owner, admin, site.demo).await?;
    if let Some(m) = m {
        v["user"] = json!(m.user);
        symbia_app::account(&mut db, &m.user.id, &mut v).await?;
    }
    db.commit().await?;
    if let Some(u) = owner {
        v["tokens"] = site.auth.tokens(u).await?;
        v["connections"] = site.auth.connections(u).await?;
        v["personalReady"] = json!(
            v["connections"]
                .as_array()
                .is_some_and(|cs| cs.iter().any(|c| c["ready"] == true))
        );
        v["modelProviders"] = site.auth.providers();
    }
    if !site.readonly
        && let Some(resource) = site.auth.mcp_resource()
    {
        v["mcpResource"] = json!(resource);
    }
    v["answersReady"] = json!(
        !site.readonly
            && site
                .budget
                .allowed(&mut *site.pool.acquire().await?, true)
                .await?
    );
    v["publicReady"] = json!(!site.readonly && site.budget.ready());
    v["modelsEnabled"] =
        json!(site.demo || env_set("ENCRYPTION_KEY") || v["personalReady"] == true);
    v["githubReady"] =
        json!(!site.readonly && env_set("GITHUB_CLIENT_ID") && env_set("GITHUB_CLIENT_SECRET"));
    Ok(v)
}
