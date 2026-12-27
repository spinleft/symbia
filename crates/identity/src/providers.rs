//! Browser-only provider flows. Neither external OAuth response bodies nor
//! request URLs are included in errors.
use super::*;
use axum::extract::RawQuery;

#[cfg(test)]
mod fixture;

#[cfg(test)]
fn env(name: &str) -> String {
    if fixture::MOCK.try_with(|_| ()).is_ok() {
        match name {
            "GITHUB_CLIENT_ID" => "test-client".into(),
            "GITHUB_CLIENT_SECRET" => "test-secret".into(),
            _ => String::new(),
        }
    } else {
        super::env(name)
    }
}

pub(super) fn router() -> Router<Auth> {
    Router::new()
        .route("/api/v1/auth/{provider}", get(begin))
        .route("/api/v1/auth/{provider}/callback", get(callback))
}
fn github(provider: &str) -> Result<bool> {
    match provider {
        "github" => Ok(true),
        "openrouter" => Ok(false),
        _ => Err(Problem::new(404, "Not found")),
    }
}

async fn begin(
    State(a): State<Auth>,
    Path(provider): Path<String>,
    h: HeaderMap,
) -> Result<Response> {
    begin_flow(a, provider, h, None).await
}

pub(super) async fn begin_flow(
    a: Auth,
    provider: String,
    h: HeaderMap,
    native: Option<String>,
) -> Result<Response> {
    let git = github(&provider)?;
    if h.contains_key(AUTHORIZATION) {
        return Err(Problem::new(403, "session_only"));
    }
    if let Some(id) = &native {
        if !git || !a.native_sessions_enabled() {
            return Err(Problem::invalid());
        }
        native_consent::pending(&mut *a.pool.acquire().await?, id).await?;
    }
    let client = env("GITHUB_CLIENT_ID");
    if a.demo
        || if git {
            client.is_empty() || env("GITHUB_CLIENT_SECRET").is_empty()
        } else {
            a.config.master.is_none()
        }
    {
        if native.is_some() {
            return Ok(native_consent::unavailable());
        }
        return Ok(redirect("/?authError=unavailable"));
    }
    let mut tx = if git {
        a.pool.begin().await?
    } else {
        match a.session_transaction(&h).await {
            Ok((tx, _)) => tx,
            Err(err) if err.status == 403 => return Ok(redirect("/?authError=login_required")),
            Err(err) => return Err(err),
        }
    };
    let state = secret();
    let browser = secret();
    let verifier = secret();
    sqlx::query("DELETE FROM auth_pending WHERE expires_at<=now()")
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO auth_pending(state_hash,browser_hash,provider,verifier,session_hash,expires_at,native_request)
            VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes',$6)")
        .bind(digest(&state)).bind(digest(&browser)).bind(&provider).bind(&verifier).bind(a.session_hash(&h))
        .bind(&native)
        .execute(&mut *tx).await?;
    tx.commit().await?;
    let mut dest = Url::parse(if git {
        "https://github.com/login/oauth/authorize"
    } else {
        "https://openrouter.ai/auth"
    })
    .unwrap();
    dest.query_pairs_mut()
        .append_pair("state", &state)
        .append_pair("code_challenge", &digest(&verifier))
        .append_pair("code_challenge_method", "S256");
    let callback = format!("{}/api/v1/auth/{provider}/callback", a.origin);
    if git {
        dest.query_pairs_mut()
            .append_pair("client_id", &client)
            .append_pair("redirect_uri", &callback);
        if native.is_some() {
            dest.query_pairs_mut()
                .append_pair("prompt", "select_account");
        }
    } else {
        dest.query_pairs_mut()
            .append_pair("callback_url", &callback)
            .append_pair("key_label", "Symbia")
            .append_pair("limit", "2");
    }
    set_cookie(redirect(dest.as_str()), a.cookie(&provider, &browser, 600))
}

async fn callback(
    State(a): State<Auth>,
    Path(provider): Path<String>,
    h: HeaderMap,
    RawQuery(raw): RawQuery,
) -> Result<Response> {
    let git = github(&provider)?;
    let invalid = || redirect("/?authError=invalid_callback");
    if a.demo || h.contains_key(AUTHORIZATION) {
        return Ok(invalid());
    }
    let Some(browser) = cookie(&h, &a.name(&provider)) else {
        return Ok(invalid());
    };
    let pairs = url::form_urlencoded::parse(raw.as_deref().unwrap_or_default().as_bytes());
    let mut params = HashMap::new();
    for (k, v) in pairs {
        if params.insert(k, v).is_some() {
            return Ok(invalid());
        }
    }
    let code = params.get("code").filter(|s| valid_text(s, 2048));
    if code.is_none() && !params.contains_key("error") {
        return Ok(invalid());
    }
    let Some(state) = params.get("state").filter(|s| nonce(s)) else {
        return Ok(invalid());
    };
    // Consume the browser state exactly once. For OpenRouter leave a fresh
    // internal handle so disconnect can cancel an in-flight exchange without
    // keeping a transaction or any database locks across the HTTP request.
    let claim = secret();
    let flow = take_pending(&a, &h, &provider, state, browser, &claim).await?;
    let Some((verifier, native)) = flow else {
        return Ok(redirect("/?authError=invalid_state"));
    };
    if let Some(id) = &native {
        if !git || !a.native_sessions_enabled() || !nonce(id) {
            return Ok(invalid());
        }
        if native_consent::pending(&mut *a.pool.acquire().await?, id)
            .await
            .is_err()
        {
            return set_cookie(
                redirect(&format!("/native/authorize/{id}")),
                a.cookie(&provider, "", 0),
            );
        }
    }
    let failed = |fallback: &str| match &native {
        Some(id) => native_consent::failed(&a, id),
        None => Ok(redirect(fallback)),
    };
    let response = if let Some(code) = code.filter(|_| !params.contains_key("error")) {
        exchange(&a, &h, git, code, &verifier, &claim, native.as_deref())
            .await
            .or_else(|_| failed("/?authError=exchange_failed"))?
    } else if params.get("error").is_some_and(|s| s == "access_denied") {
        failed("/?authError=access_denied")?
    } else {
        failed("/?authError=invalid_callback")?
    };
    set_cookie(response, a.cookie(&provider, "", 0))
}

pub(super) async fn take_pending(
    a: &Auth,
    h: &HeaderMap,
    provider: &str,
    state: &str,
    browser: &str,
    claim: &str,
) -> Result<Option<(String, Option<String>)>> {
    let router = provider == "openrouter";
    let sql = if router {
        "UPDATE auth_pending SET state_hash=$5 WHERE state_hash=$1 AND browser_hash=$2 AND provider=$3
          AND session_hash=$4 AND expires_at>clock_timestamp() RETURNING verifier,native_request"
    } else {
        "DELETE FROM auth_pending WHERE state_hash=$1 AND browser_hash=$2 AND provider=$3
          AND session_hash=$4 AND expires_at>clock_timestamp() RETURNING verifier,native_request"
    };
    let mut flow = sqlx::query_as(sql)
        .bind(digest(state))
        .bind(digest(browser))
        .bind(provider)
        .bind(a.session_hash(h));
    if router {
        flow = flow.bind(claim);
    }
    Ok(flow.fetch_optional(&a.pool).await?)
}

async fn request(builder: reqwest::RequestBuilder) -> Result<Value> {
    let failure = |_: reqwest::Error| Problem::unavailable();
    let (client, request) = builder.build_split();
    let request = request.map_err(failure)?;
    #[cfg(test)]
    let request = fixture::route(request);
    let response = client.execute(request).await.map_err(failure)?;
    if !response.status().is_success() {
        return Err(Problem::unavailable());
    }
    response.json().await.map_err(failure)
}

async fn exchange(
    a: &Auth,
    h: &HeaderMap,
    git: bool,
    code: &str,
    verifier: &str,
    claim: &str,
    native: Option<&str>,
) -> Result<Response> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Symbia")
        .build()
        .map_err(|_| Problem::unavailable())?;
    if git {
        let grant = request(
            client
                .post("https://github.com/login/oauth/access_token")
                .header(ACCEPT, "application/json")
                .form(&[
                    ("client_id", env("GITHUB_CLIENT_ID")),
                    ("client_secret", env("GITHUB_CLIENT_SECRET")),
                    (
                        "redirect_uri",
                        format!("{}/api/v1/auth/github/callback", a.origin),
                    ),
                    ("code", code.into()),
                    ("code_verifier", verifier.into()),
                ]),
        )
        .await?;
        let token = grant["access_token"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(Problem::unavailable)?;
        let profile = request(
            client
                .get("https://api.github.com/user")
                .header(ACCEPT, "application/vnd.github+json")
                .bearer_auth(token),
        )
        .await?;
        let uid = profile["id"]
            .as_u64()
            .filter(|id| *id > 0)
            .ok_or_else(Problem::unavailable)?;
        let login = profile["login"]
            .as_str()
            .filter(|s| valid_text(s, 100))
            .ok_or_else(Problem::unavailable)?;
        let avatar = profile["avatar_url"]
            .as_str()
            .filter(|s| Url::parse(s).is_ok());
        let role = if env("ADMIN_GITHUB_ID") == uid.to_string() {
            "admin"
        } else {
            "member"
        };
        let id = format!("gh-{uid}");
        let mut tx = a.pool.begin().await?;
        let inserted = sqlx::query(
            "INSERT INTO users(id,name,avatar,role) VALUES($1,$2,$3,$4)
            ON CONFLICT(id) DO NOTHING",
        )
        .bind(&id)
        .bind(login)
        .bind(avatar)
        .bind(role)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        let first = inserted == 1;
        if !first {
            sqlx::query("UPDATE users SET name=$2,avatar=$3 WHERE id=$1 AND NOT profile_edited")
                .bind(&id)
                .bind(login)
                .bind(avatar)
                .execute(&mut *tx)
                .await?;
        }
        let landing = if let Some(request) = native {
            native_consent::pending(&mut tx, request).await?;
            sqlx::query(
                "UPDATE native_logins SET first_login=$2, first_login_owner=CASE WHEN $2 THEN $3 END
                 WHERE id=$1",
            )
            .bind(request)
            .bind(first)
            .bind(&id)
            .execute(&mut *tx)
            .await?;
            format!("/native/authorize/{request}")
        } else if first {
            "/#/onboarding".into()
        } else {
            "/".into()
        };
        tx.commit().await?;
        match a.login(h, &id).await? {
            Some((_, cookie)) => set_cookie(redirect(&landing), cookie),
            None if native.is_some() => Err(Problem::unavailable()),
            None => Ok(redirect("/?authError=unavailable")),
        }
    } else {
        let Ok(_) = a.member(h).await else {
            return Ok(redirect("/?authError=login_required"));
        };
        if a.config.master.is_none() {
            return Ok(redirect("/?authError=login_required"));
        }
        let grant =
            request(client.post("https://openrouter.ai/api/v1/auth/keys").json(
                &json!({"code":code,"code_verifier":verifier,"code_challenge_method":"S256"}),
            ))
            .await?;
        let key = grant["key"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(Problem::unavailable)?;
        a.link_router(h, claim, key).await?;
        Ok(redirect("/settings"))
    }
}
