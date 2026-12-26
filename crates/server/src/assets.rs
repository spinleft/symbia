use super::*;
use axum::response::Html;
use std::path::PathBuf;
use symbia_mcp::clients;
use tokio::io::AsyncReadExt;

fn directory() -> PathBuf {
    PathBuf::from(env::var("SYMBIA_GPUI_DIR").unwrap_or_else(|_| "target/gpui-web".into()))
}
pub async fn current() -> Option<String> {
    const API: &str = include_str!("../../web/client-api.txt");
    let v = tokio::fs::read_to_string(directory().join("current.txt"))
        .await
        .ok()?;
    let id = v.trim();
    if id.len() != 24 || !id.bytes().all(|x| x.is_ascii_hexdigit()) {
        return None;
    }
    let bundle = directory().join(id);
    if tokio::fs::read_to_string(bundle.join("client-api.txt"))
        .await
        .ok()?
        .trim()
        != API.trim()
    {
        return None;
    }
    for file in ["reader.js", "symbia_web.js", "symbia_web_bg.wasm"] {
        let meta = tokio::fs::metadata(bundle.join(file)).await.ok()?;
        if !meta.is_file() || meta.len() == 0 {
            return None;
        }
    }
    Some(id.into())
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
    headers.insert(
        header::CACHE_CONTROL,
        "public, max-age=31536000, immutable".parse().unwrap(),
    );
    if let Some(codec) = codec {
        headers.insert(header::CONTENT_ENCODING, codec.parse().unwrap());
    }
    Ok(response)
}

// Only the embedded, allowlisted files are downloadable. No user directories,
// account state, incoming Host or query parameters determine archive contents.
fn download(name: &str, files: Vec<(String, Vec<u8>)>) -> Result<Response> {
    use std::io::{Cursor, Write};
    use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};
    let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    for (path, data) in files {
        archive
            .start_file(path, options)
            .map_err(|_| Problem::unavailable())?;
        archive
            .write_all(&data)
            .map_err(|_| Problem::unavailable())?;
    }
    let content = archive
        .finish()
        .map_err(|_| Problem::unavailable())?
        .into_inner();
    let disposition = format!(r#"attachment; filename="{name}.zip""#);
    Ok((
        [
            (header::CONTENT_TYPE, "application/zip"),
            (header::CONTENT_DISPOSITION, disposition.as_str()),
        ],
        content,
    )
        .into_response())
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
    if path == "/mark.svg" {
        return Ok((
            [(header::CONTENT_TYPE, "image/svg+xml")],
            include_bytes!("mark.svg").as_slice(),
        )
            .into_response());
    }
    // Consent only needs a browser session and the identity API. It must
    // continue working when the optional WASM bundle is unavailable.
    if path == "/gpui/consent.js" && !site.readonly {
        return Ok((
            [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
            include_str!("consent.js"),
        )
            .into_response());
    }
    if matches!(first, "api" | "oauth" | "mcp" | ".well-known" | "downloads") {
        return Err(missing());
    }
    if first == "gpui" {
        let ["gpui", version, file] = parts.as_slice() else {
            return Err(missing());
        };
        if !site.gpui || site.bundle.as_deref() != Some(*version) {
            return Err(missing());
        }
        let mime = match *file {
            "reader.js" | "symbia_web.js" => "text/javascript; charset=utf-8",
            "symbia_web_bg.wasm" => "application/wasm",
            "IBMPlexSans-OFL.txt" | "NotoSansSC-OFL.txt" => "text/plain; charset=utf-8",
            _ => return Err(missing()),
        };
        return stream(&directory().join(version).join(file), req.headers(), mime).await;
    }
    let params: HashMap<String, String> =
        url::form_urlencoded::parse(req.uri().query().unwrap_or_default().as_bytes())
            .into_owned()
            .collect();
    if !site.readonly && first == "connect" {
        match parts.as_slice() {
            ["connect", "setup.js"] => {
                return Ok((
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("connect.js"),
                )
                    .into_response());
            }
            ["connect", "setup.css"] => {
                return Ok((
                    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("connect.css"),
                )
                    .into_response());
            }
            ["connect", "profiles"] => {
                return Ok(Json(json!({
                    "origin":site.origin,"profiles":clients::profiles(&site.origin)
                }))
                .into_response());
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
            ["connect", "kits", file] => {
                let id = file.strip_suffix(".zip").ok_or_else(missing)?;
                let files = clients::kit(&site.origin, id).ok_or_else(missing)?;
                return download(&format!("symbia-{id}"), files);
            }
            ["connect", "skills", file] => {
                let id = file.strip_suffix(".zip").ok_or_else(missing)?;
                let (name, content) = clients::SKILLS
                    .iter()
                    .find(|(name, _)| *name == id)
                    .ok_or_else(missing)?;
                return download(
                    name,
                    vec![(format!("{name}/SKILL.md"), content.as_bytes().to_vec())],
                );
            }
            _ => {}
        }
    }
    if !site.readonly && parts == ["connect", "authorize"] {
        return Ok(Html(html::consent(&site)).into_response());
    }
    if parts == ["connect"] {
        let body = html::connect(&site);
        return Ok(Html(html::shell(&site, path, "连接 Agent", &body, true)).into_response());
    }
    if parts.len() == 1
        && !site.readonly
        && let Some((title, body)) = html::workspace(&site, first)
    {
        return Ok(Html(html::shell(&site, path, title, &body, true)).into_response());
    }
    match html::page(&site, &parts, &params).await {
        Ok((title, content)) => {
            Ok(Html(html::shell(&site, path, &title, &content, true)).into_response())
        }
        Err(p) if p.status == 404 => Ok((
            StatusCode::NOT_FOUND,
            Html(html::shell(
                &site,
                path,
                "内容不可用",
                "<p>链接可能已失效，或内容正在复核。</p><a href='/'>返回社区</a>",
                false,
            )),
        )
            .into_response()),
        Err(p) => Err(p),
    }
}
