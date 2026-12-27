use super::*;
use axum::response::Html;
use std::path::PathBuf;
use symbia_mcp::clients;
use tokio::io::AsyncReadExt;

fn web_dir() -> PathBuf {
    env::var_os("SYMBIA_NSH_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("target/nsh-web"))
}

fn asset_type(path: &str) -> Option<&'static str> {
    // Restrict both the directory and every component before joining the path.
    // Encoded separators, drive paths and dot segments never reach the filesystem.
    if !path.split('/').all(|s| {
        !s.is_empty()
            && !s.starts_with('.')
            && !s.ends_with('.')
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
    }) {
        return None;
    }
    Some(match path.rsplit_once('.')?.1 {
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "webmanifest" => "application/manifest+json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "webp" => "image/webp",
        "wasm" => "application/wasm",
        "bin" => "application/octet-stream",
        "woff2" => "font/woff2",
        "txt" => "text/plain; charset=utf-8",
        "html" if path == "index.html" => "text/html; charset=utf-8",
        _ => return None,
    })
}

// Classify only bundled files. API, OAuth and download routes keep their
// own limits even if a caller appends a filename extension.
pub(crate) fn bundled_type(path: &str) -> Option<&'static str> {
    let file = path.strip_prefix('/')?;
    if file.contains('/')
        && !file.starts_with("assets/")
        && !file.starts_with("facades/")
        && !file.starts_with("browser.")
    {
        return None;
    }
    asset_type(file)
}

async fn index() -> Result<Response> {
    let html = tokio::fs::read_to_string(web_dir().join("index.html"))
        .await
        .map_err(|_| Problem::new(503, "NSH Web bundle unavailable"))?;
    Ok(Html(html.replacen(
        "</head>",
        r#"<script defer src="/bridge.js"></script></head>"#,
        1,
    ))
    .into_response())
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 160
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

// Public links in posts, notifications and MCP results remain addressable.
// Resolve their target on the server without rendering a second article UI.
async fn permalink(site: &Site, parts: &[&str]) -> Result<Option<String>> {
    Ok(Some(match parts {
        ["i", id] if valid_id(id) => format!("read/{id}"),
        ["u", id] if valid_id(id) => format!("u/{id}"),
        ["answers", id] if valid_id(id) => {
            let data = symbia_postgres::query(
                &site.pool,
                &format!("/public-answers/{id}"),
                &HashMap::new(),
            )
            .await?;
            let post = content::raw(&data["answer"], "itemId");
            if !valid_id(post) {
                return Ok(None);
            }
            format!("read/{post}?answerId={id}")
        }
        ["p", id] if valid_id(id) => {
            let data =
                symbia_postgres::query(&site.pool, &format!("/practices/{id}"), &HashMap::new())
                    .await?;
            let post = content::raw(&data["practice"]["links"][0], "id");
            if valid_id(post) {
                format!("read/{post}?practiceId={id}")
            } else {
                "browse/practices".to_owned()
            }
        }
        ["explore" | "knowledge"] => "browse/knowledge".into(),
        ["questions"] => "browse/questions".into(),
        ["practices"] => "browse/practices".into(),
        ["saved"] => "me/saved".into(),
        ["experiences"] => "me/experiences".into(),
        [
            "connect" | "settings" | "admin" | "about" | "privacy" | "new" | "ask" | "tasks"
            | "login" | "search" | "notifications",
        ] => parts[0].to_owned(),
        _ => return Ok(None),
    }))
}

fn accepts(h: &HeaderMap, codec: &str) -> bool {
    h.get_all(header::ACCEPT_ENCODING)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|entry| {
            let mut parts = entry.split(';');
            parts
                .next()
                .is_some_and(|v| v.trim().eq_ignore_ascii_case(codec))
                && parts.all(|p| {
                    p.trim()
                        .strip_prefix("q=")
                        .and_then(|x| x.parse::<f32>().ok())
                        .is_some_and(|q| q > 0. && q <= 1.)
                })
        })
}
async fn stream(path: &std::path::Path, h: &HeaderMap, mime: &'static str) -> Result<Response> {
    let missing = || Problem::new(404, "Not found");
    let mut precompressed = None;
    for (codec, suffix) in [("br", "br"), ("gzip", "gz")] {
        if accepts(h, codec) {
            let mut name = path.as_os_str().to_os_string();
            name.push(format!(".{suffix}"));
            if let Ok(f) = tokio::fs::File::open(name).await {
                precompressed = Some((f, codec));
                break;
            }
        }
    }
    let (file, codec) = match precompressed {
        Some((f, c)) => (f, Some(c)),
        None => (
            tokio::fs::File::open(path).await.map_err(|_| missing())?,
            None,
        ),
    };
    let metadata = file.metadata().await.map_err(|_| missing())?;
    if !metadata.is_file() {
        return Err(missing());
    }
    let stream = futures_util::stream::try_unfold(file, |mut file| async move {
        let mut chunk = Vec::with_capacity(64 * 1024);
        let n = file.read_buf(&mut chunk).await?;
        Ok::<_, std::io::Error>((n > 0).then_some((chunk, file)))
    });
    let mut response = (
        [(header::CONTENT_TYPE, mime)],
        axum::body::Body::from_stream(stream),
    )
        .into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_LENGTH, metadata.len().into());
    headers.insert(header::VARY, "Accept-Encoding".parse().unwrap());
    headers.insert(header::CACHE_CONTROL, "public, no-cache".parse().unwrap());
    if let Some(codec) = codec {
        headers.insert(header::CONTENT_ENCODING, codec.parse().unwrap());
    }
    Ok(response)
}

// Only the embedded, allowlisted files are downloadable. No user directories,
// account state, incoming Host or query parameters determine archive contents.
fn download(name: &str, content: &[u8]) -> Result<Response> {
    let disposition = format!(r#"attachment; filename="{name}.zip""#);
    Ok((
        [
            (header::CONTENT_TYPE, "application/zip"),
            (header::CONTENT_DISPOSITION, disposition.as_str()),
        ],
        content.to_vec(),
    )
        .into_response())
}

// The public HTML is identical for anonymous and signed-in visitors.
// A separate browser-session request can reorder existing cards by public ID.
async fn recommendations(site: &Site, headers: &HeaderMap) -> Result<Response> {
    let mut ids = Vec::new();
    if !site.readonly
        && !headers.contains_key(header::AUTHORIZATION)
        && header_value(headers, "sec-fetch-site").is_none_or(|v| v == "same-origin")
        && let Some(member) = site.auth.resolve(headers).await?
        && member.scopes.is_none()
        && !member.user.banned
        && header_value(headers, "x-symbia-account").is_none_or(|id| id == member.user.id)
    {
        ids = recommendations::for_member(&site.pool, &member.user.id).await?;
    }
    Ok(([(header::CACHE_CONTROL, "private, no-store")], Json(ids)).into_response())
}

pub async fn serve(State(site): State<Site>, req: Request) -> Result<Response> {
    let missing = || Problem::new(404, "Not found");
    if req.uri().path() == "/connect/probe" {
        return connect_probe::probe(&site, req).await;
    }
    if !matches!(*req.method(), Method::GET | Method::HEAD) {
        return Err(missing());
    }
    let path = req.uri().path();
    if path.contains("//") {
        return Err(missing());
    }
    let parts: Vec<_> = path.trim_matches('/').split('/').collect();
    let first = parts[0];

    if path == "/" || path == "/index.html" {
        return index().await;
    }
    if path == "/home/recommendations" {
        return recommendations(&site, req.headers()).await;
    }
    if path == "/home/insights" {
        return home_insights::handle(&site, req.headers()).await;
    }
    let js = "text/javascript; charset=utf-8";
    match path {
        "/bridge.js" => {
            return Ok((
                [(header::CONTENT_TYPE, js)],
                include_str!("../../../apps/symbia/modules/bridge.js"),
            )
                .into_response());
        }
        "/native/ready" if !site.readonly => {
            return Ok(Html("<!doctype html><title>Symbia</title>").into_response());
        }
        "/mark.svg" => {
            return Ok((
                [(header::CONTENT_TYPE, "image/svg+xml")],
                include_str!("mark.svg"),
            )
                .into_response());
        }
        "/connect/authorize" if !site.readonly => {
            return Ok(Html(consent::consent(&site)).into_response());
        }
        "/connect/consent.js" if !site.readonly => {
            return Ok(([(header::CONTENT_TYPE, js)], include_str!("consent.js")).into_response());
        }
        "/connect/consent-form.js" if !site.readonly => {
            return Ok((
                [(header::CONTENT_TYPE, js)],
                include_str!("consent-form.js"),
            )
                .into_response());
        }
        "/connect/consent.css" if !site.readonly => {
            return Ok((
                [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                include_str!("consent.css"),
            )
                .into_response());
        }
        _ => {}
    }
    if !site.readonly && first == "connect" {
        match parts.as_slice() {
            ["connect", "profiles"] => {
                let catalog = site.release.as_ref().ok_or_else(missing)?;
                return Ok(Json(&catalog.profiles).into_response());
            }
            ["connect", "manifest.json"] => {
                let catalog = site.release.as_ref().ok_or_else(missing)?;
                return Ok((
                    [(header::CONTENT_TYPE, "application/json")],
                    catalog.manifest.clone(),
                )
                    .into_response());
            }
            ["connect", "manifest.sig"] => {
                let sig = site
                    .release
                    .as_ref()
                    .and_then(|r| r.signature.as_ref())
                    .ok_or_else(missing)?;
                return Ok(sig.clone().into_response());
            }
            ["connect", "prompts.md"] => {
                let book = clients::prompt_book(&site.origin).ok_or_else(missing)?;
                return Ok((
                    [
                        (header::CONTENT_TYPE, "text/markdown; charset=utf-8"),
                        (
                            header::CONTENT_DISPOSITION,
                            "attachment; filename=symbia-install-prompts.md",
                        ),
                    ],
                    book,
                )
                    .into_response());
            }
            ["connect", file] if path.ends_with(".txt") => {
                let id = file.strip_suffix(".txt").ok_or_else(missing)?;
                let guide = clients::installation_guide(&site.origin, id).ok_or_else(missing)?;
                return Ok(guide.into_response());
            }
            ["connect", folder @ ("kits" | "skills"), file] => {
                let id = file.strip_suffix(".zip").ok_or_else(missing)?;
                let url = format!("/connect/{folder}/{file}");
                let bytes = site
                    .release
                    .as_ref()
                    .and_then(|r| r.archives.get(&url))
                    .ok_or_else(missing)?;
                let name = if *folder == "kits" {
                    format!("symbia-{id}")
                } else {
                    id.to_string()
                };
                return download(&name, bytes);
            }
            _ => {}
        }
    }

    if let Some(to) = permalink(&site, &parts).await? {
        return Ok(axum::response::Redirect::to(&format!("/#/{to}")).into_response());
    }
    let file = &path[1..];
    let mime = bundled_type(path).ok_or_else(missing)?;
    stream(&web_dir().join(file), req.headers(), mime).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_static_assets_are_served() {
        assert!(bundled_type("/assets/icons/user.svg").is_some());
        for path in [
            "/api/v1/items/post.js",
            "/home/claims.svg",
            "/native/ready",
            "/connect/file.txt",
        ] {
            assert!(bundled_type(path).is_none());
        }
        assert_eq!(
            asset_type("browser.7d321/runtime.js"),
            Some("text/javascript; charset=utf-8")
        );
        for name in [
            "../test.js",
            "/test.js",
            "C:/src.js",
            "..\\app.js",
            "%2e%2e/test.js",
            "a//b.js",
            "a.html",
            "a.tsx",
            ".env",
            "app.js.gz",
        ] {
            assert!(asset_type(name).is_none(), "{name}");
        }
    }
}
