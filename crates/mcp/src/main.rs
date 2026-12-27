mod skill_sync;
mod update;
use reqwest::{Client, redirect::Policy};
use serde_json::{Value, json};
use std::{
    env,
    fs::{self, OpenOptions},
    io::{self, Write},
    path::Path,
    time::Duration,
};
use symbia_mcp::clients::{self, origin};
use symbia_mcp::{Call, Gateway, Options, VERSIONS, dispatch, grants, response, valid_rpc};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

struct Http {
    client: Client,
    origin: String,
    token: Option<String>,
}

impl Http {
    /// The remote site owns this public catalogue. Never forward the local
    /// bridge's token, MCP request metadata, or arbitrary methods and URLs.
    async fn public_call(&self, name: &str, args: &Value) -> Result<Value, String> {
        if !matches!(name, "get_symbia_workflow" | "read_symbia") {
            return Err("Unknown public tool.".into());
        }
        let unavailable = || "Symbia public workflow unavailable. Check the site.".to_owned();
        let mut reply = self
            .client
            .post(format!("{}/mcp", self.origin))
            .header("accept", "application/json, text/event-stream")
            .header("mcp-protocol-version", VERSIONS[0])
            .json(&json!({
                "jsonrpc":"2.0", "id":1, "method":"tools/call",
                "params":{"name":name,"arguments":args}
            }))
            .send()
            .await
            .map_err(|_| unavailable())?;
        if reply.status() != reqwest::StatusCode::OK {
            return Err(unavailable());
        }
        // Replies duplicate structuredContent as text. Bound both together,
        // including responses with no Content-Length.
        let mut body = Vec::new();
        while let Some(chunk) = reply.chunk().await.map_err(|_| unavailable())? {
            if body.len() + chunk.len() > 32 * 1024 * 1024 {
                return Err(unavailable());
            }
            body.extend_from_slice(&chunk);
        }
        let mut rpc: Value = serde_json::from_slice(&body).map_err(|_| unavailable())?;
        if rpc["jsonrpc"] != "2.0" || rpc["id"] != 1 || rpc.get("error").is_some() {
            return Err(unavailable());
        }
        let result = &mut rpc["result"];
        if result.get("isError").is_some_and(|flag| flag != false)
            || !result["structuredContent"].is_object()
        {
            return Err("Public read rejected. Check the current Symbia workflow.".into());
        }
        Ok(result["structuredContent"].take())
    }
}

impl Gateway for Http {
    async fn public_extension(&self, name: &str, args: &Value) -> Option<Result<Value, String>> {
        Some(self.public_call(name, args).await)
    }

    async fn send(&self, call: Call) -> Result<Value, String> {
        let url = format!("{}/api/v1{}", self.origin, call.path);
        let execute = || {
            let mut req = if let Some(body) = &call.body {
                self.client.post(&url).json(body)
            } else {
                self.client.get(&url)
            };
            if let Some(token) = &self.token
                && call.needs_identity()
            {
                req = req.bearer_auth(token)
            }
            if let Some(key) = &call.key {
                req = req.header("idempotency-key", key)
            }
            req.header("accept", "application/json")
                .header("x-symbia-guide", "1")
                .send()
        };
        let mut res = execute().await;
        if call.body.is_none() && res.as_ref().is_err()
            || call.body.is_none()
                && res
                    .as_ref()
                    .is_ok_and(|r| matches!(r.status().as_u16(), 502..=504))
        {
            eprintln!("Symbia may be waking from sleep. Retrying this read once.");
            tokio::time::sleep(Duration::from_secs(1)).await;
            res = execute().await;
        }
        let res = res.map_err(
            |_| "Could not reach Symbia. Check the site and its availability before retrying.",
        )?;
        let status = res.status().as_u16();
        let body = res.json::<Value>().await.unwrap_or(Value::Null);
        response(status, body, self.token.as_deref())
    }
}

fn needs_permissions(body: &Value, options: &Options) -> bool {
    if !valid_rpc(body) || body.get("id").is_none() {
        return false;
    }
    match body["method"].as_str() {
        Some("tools/list") => true,
        Some("tools/call") if options.scopes.is_none() => {
            let name = body["params"]["name"].as_str().unwrap_or_default();
            name == "get_symbia_capabilities" || !matches!(grants(name), [] | ["read"])
        }
        _ => false,
    }
}

async fn refresh_permissions(api: &Http, options: &mut Options) {
    let mut scopes = Vec::new();
    let mut authenticated = false;
    if !options.no_retention && api.token.is_some() {
        let check = api.send(Call {
            path: "/agent-policy".into(),
            body: None,
            key: None,
        });
        // A sleeping site must not block discovery indefinitely.
        if let Ok(Ok(policy)) = tokio::time::timeout(Duration::from_secs(5), check).await
            && let Some(grants) = policy["scopes"].as_array()
        {
            for grant in grants
                .iter()
                .filter_map(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                authenticated = true;
                if grant != "read" && (options.attempts || !grant.starts_with("attempt:")) {
                    scopes.push(grant.to_owned());
                }
            }
        }
        if !authenticated {
            eprintln!(
                "Symbia could not verify grants. Public reads only. Check the connection and refresh tools."
            );
        }
    }
    options.authenticated = authenticated;
    options.scopes = Some(scopes);
}

fn config(binary: &Path, args: &[String]) -> Value {
    json!({"mcpServers":{"symbia":{"command":binary,"args":args,
        "env_vars":["SYMBIA_URL","SYMBIA_TOKEN","SYMBIA_NO_RETENTION"]}}})
}

fn reminder(event: &str, instruction: &str) {
    if env::var("SYMBIA_NO_RETENTION").as_deref() != Ok("1") {
        println!(
            "{}",
            json!({"hookSpecificOutput":{"hookEventName":event,"additionalContext":instruction}})
        );
    }
}

fn write_entry(root: &Path, path: &str, bytes: &[u8]) -> io::Result<()> {
    let target = root.join(path);
    fs::create_dir_all(target.parent().unwrap())?;
    OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(target)?
        .write_all(bytes)
}

fn prepare_clients(root: &Path, files: Vec<(String, Vec<u8>)>) -> io::Result<()> {
    fs::create_dir(root)?;
    for (path, bytes) in files {
        write_entry(root, &path, &bytes)?;
    }
    Ok(())
}

fn prepare() -> io::Result<()> {
    let root = env::current_dir()?.join("symbia-marketplace");
    let program = env::current_exe()?;
    fs::create_dir(&root)?;
    // A self-contained marketplace remains usable after moving the download.
    // The hook path is relative to the installed plugin, never interpolated from
    // a user-supplied path or credentials into a shell command.
    let bin = root.join("plugins/symbia/bin");
    fs::create_dir_all(&bin)?;
    let executable = bin.join(format!("symbia-mcp{}", env::consts::EXE_SUFFIX));
    let mut target = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&executable)?;
    io::copy(&mut fs::File::open(&program)?, &mut target)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        target.set_permissions(fs::Permissions::from_mode(0o755))?;
    }
    drop(target);
    let write = |path: &str, text: &str| write_entry(&root, path, text.as_bytes());
    macro_rules! plugin {
        ($path:literal) => {
            write(
                concat!("plugins/symbia/", $path),
                include_str!(concat!("../../../plugins/symbia/", $path)),
            )?
        };
    }
    plugin!(".codex-plugin/plugin.json");
    #[cfg(not(windows))]
    plugin!("hooks/hooks.json");
    #[cfg(windows)]
    {
        // Both cmd and PowerShell can dispatch this static command. The path
        // comes from the host's environment as data, including spaces or quotes.
        let mut hooks: Value =
            serde_json::from_str(include_str!("../../../plugins/symbia/hooks/hooks.json"))?;
        hooks["hooks"]["SessionStart"][0]["hooks"][0]["command"] = json!(
            r#"powershell.exe -NoProfile -NonInteractive -Command "& (Join-Path ([Environment]::GetEnvironmentVariable('PLUGIN_ROOT')) 'bin/symbia-mcp.exe') --session-start""#
        );
        write("plugins/symbia/hooks/hooks.json", &hooks.to_string())?;
    }
    for (name, body) in clients::SKILLS {
        write(&format!("plugins/symbia/skills/{name}/SKILL.md"), body)?;
    }
    write(
        "plugins/symbia/.mcp.json",
        &config(&executable, &[]).to_string(),
    )?;
    write(".agents/plugins/marketplace.json",&json!({"name":"symbia-local","plugins":[{"name":"symbia",
        "source":{"source":"local","path":"./plugins/symbia"},"policy":{"installation":"AVAILABLE","authentication":"ON_INSTALL"},
        "category":"Productivity"}]}).to_string())?;
    println!("{}", root.display());
    Ok(())
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut args: Vec<_> = env::args().skip(1).collect();
    if let [command, _] = args.as_slice()
        && command == "--session-check"
    {
        // This opt-in hook never consumes stdin or injects remote text.
        if env::var("SYMBIA_NO_RETENTION").as_deref() != Ok("1")
            && !matches!(
                tokio::time::timeout(Duration::from_secs(5), update::run(&args)).await,
                Ok(Ok(()))
            )
        {
            eprintln!("Symbia update check unavailable. Existing installation kept.");
        }
        return Ok(());
    }
    if args.first().is_some_and(|s| update::handles(s)) {
        return update::run(&args).await.map_err(Into::into);
    }
    if args == ["--session-start"] {
        // This branch deliberately never consumes stdin, credentials or API configuration.
        reminder("SessionStart", clients::REMINDER);
        return Ok(());
    }
    if args == ["--turn-start", "UserPromptSubmit"] || args == ["--turn-start", "BeforeAgent"] {
        reminder(
            &args[1],
            &format!(
                "{} Use symbia-contribute only with separate permission. Never send transcripts or publish.",
                symbia_mcp::workflow::checkpoint()
            ),
        );
        return Ok(());
    }
    if args == ["--prepare-plugin"] {
        return prepare().map_err(|e| {
            if e.kind() == io::ErrorKind::AlreadyExists {
                "The symbia-marketplace directory already exists. Use a new directory.".into()
            } else {
                "Unable to create the local plugin marketplace.".into()
            }
        });
    }
    if args.first().is_some_and(|arg| arg == "--prepare-clients") {
        let source = match args.as_slice() {
            [_] => env::var("SYMBIA_URL").ok(),
            [_, site] => Some(site.clone()),
            _ => None,
        };
        let files = source.as_deref().and_then(clients::all_kits).ok_or(
            "Supply one Symbia HTTPS origin or HTTP loopback origin without a path or credentials.",
        )?;
        let root = env::current_dir()?.join("symbia-clients");
        prepare_clients(&root, files).map_err(|e| {
            if e.kind() == io::ErrorKind::AlreadyExists {
                "The symbia-clients directory already exists. Use a new directory."
            } else {
                "Unable to create the integration packages."
            }
        })?;
        println!("{}", root.display());
        return Ok(());
    }
    let print = args.first().is_some_and(|s| s == "--print-config");
    if print {
        args.remove(0);
    }
    if !args.is_empty() && args != ["--attempts"] {
        return Err("Unsupported flag".into());
    }
    if print {
        println!(
            "{}",
            serde_json::to_string_pretty(&config(&env::current_exe()?, &args))?
        );
        return Ok(());
    }
    let token = env::var("SYMBIA_TOKEN")
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());
    let origin = origin(&env::var("SYMBIA_URL")?).ok_or("Invalid library origin")?;
    let api = Http {
        origin,
        token,
        client: Client::builder()
            .timeout(Duration::from_secs(42))
            .redirect(Policy::none())
            .retry(reqwest::retry::never())
            .build()?,
    };
    let mut options = Options {
        attempts: args == ["--attempts"],
        no_retention: env::var("SYMBIA_NO_RETENTION").as_deref() == Ok("1"),
        ..Options::default()
    };
    let mut input = BufReader::new(tokio::io::stdin()).lines();
    let mut output = tokio::io::stdout();
    while let Some(line) = input.next_line().await? {
        let answer = match serde_json::from_str(&line) {
            Ok(body) => {
                if needs_permissions(&body, &options) {
                    refresh_permissions(&api, &mut options).await;
                }
                dispatch(&api, &options, body).await
            }
            Err(_) => Some(
                json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}),
            ),
        };
        if let Some(message) = answer {
            output.write_all(message.to_string().as_bytes()).await?;
            output.write_all(b"\n").await?;
            output.flush().await?;
        }
    }
    Ok(())
}

#[tokio::main]
async fn main() {
    if let Err(e) = run().await {
        if env::args().nth(1).is_some_and(|arg| {
            update::handles(&arg)
                || matches!(arg.as_str(), "--prepare-plugin" | "--prepare-clients")
        }) {
            eprintln!("{e:#}");
        } else {
            eprintln!(
                "Symbia MCP could not start. Check SYMBIA_URL, the selected mode and the stdio connection."
            );
        }
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn origins() {
        assert_eq!(
            origin("http://[::1]:3333/").as_deref(),
            Some("http://[::1]:3333")
        );
        assert!(origin("https://example.org").is_some());
        for url in [
            "http://example.org",
            "https://a:b@example.org",
            "https://example.org/api/v1",
            "https://example.org#token",
        ] {
            assert!(origin(url).is_none());
        }
    }
}
