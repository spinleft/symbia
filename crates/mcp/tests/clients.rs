//! Invoke the installed binaries, including their shell configuration. No real
//! credentials, community, provider, host profile or external network are needed.
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs,
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    sync::atomic::{AtomicUsize, Ordering},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use symbia_mcp::clients::{installation_guide, kit, profiles};
const MCP: &str = env!("CARGO_BIN_EXE_symbia-mcp");
const SAMPLE: &str = "fixture-never-serialize-this-token";
fn file(path: impl AsRef<Path>) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}
fn output(value: Output) -> String {
    assert!(
        value.status.success(),
        "{}",
        String::from_utf8_lossy(&value.stderr)
    );
    String::from_utf8(value.stdout).unwrap()
}
struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn scratch() -> Scratch {
    // Parallel tests on Windows can observe the same wall-clock tick.
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let dir = std::env::temp_dir().join(format!(
        "Symbia test ' 共栖 {}-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&dir).unwrap();
    Scratch(dir)
}

fn verify_workflow(body: &str, public_reads: bool) {
    for token in ["symbiaGuide", "get_symbia_capabilities", "read_symbia"] {
        assert!(body.contains(token), "missing {token}");
    }
    if public_reads {
        for token in ["get_symbia_workflow", "publicReads", "inputSchema"] {
            assert!(body.contains(token), "missing {token}");
        }
    }
    assert!(!body.contains("--check-client") && !body.contains("--update-client"));
}

fn verify_skills(root: &Path) {
    for (skill, tool) in [
        ("recall", "search_knowledge"),
        ("capture", "save_experience"),
        ("contribute", "propose_contribution"),
    ] {
        let name = format!("symbia-{skill}");
        let body = fs::read_to_string(root.join("skills").join(&name).join("SKILL.md")).unwrap();
        if skill == "capture" {
            assert_eq!(
                body,
                include_str!("../../../plugins/symbia/skills/symbia-capture/SKILL.md")
            );
        }
        assert!(body.lines().any(|line| line == format!("name: {name}")));
        assert!(body.contains(tool) && body.contains("get_agent_policy"));
        verify_workflow(&body, skill != "capture");
        assert!(!body.contains(SAMPLE));
    }
}

#[test]
fn prepared_marketplace_and_reminder() {
    let scratch = scratch();
    let setup = || {
        Command::new(MCP)
            .arg("--prepare-plugin")
            .current_dir(&scratch.0)
            .env("SYMBIA_TOKEN", SAMPLE)
            .env_remove("SYMBIA_URL")
            .output()
            .unwrap()
    };
    let root = scratch.0.join("symbia-marketplace");
    assert!(setup().status.success());
    assert!(!setup().status.success());
    let marketplace = file(root.join(".agents/plugins/marketplace.json"));
    let folder = root.join(
        marketplace["plugins"][0]["source"]["path"]
            .as_str()
            .unwrap(),
    );
    let manifest = file(folder.join(".codex-plugin/plugin.json"));
    assert_eq!(manifest["version"], symbia_mcp::release::VERSION);
    let config = file(folder.join(manifest["mcpServers"].as_str().unwrap()));
    let bridge = &config["mcpServers"]["symbia"];
    assert_eq!(bridge["args"], json!([]));
    assert_eq!(
        bridge["env_vars"],
        json!(["SYMBIA_URL", "SYMBIA_TOKEN", "SYMBIA_NO_RETENTION"])
    );
    assert!(bridge.get("env").is_none());
    let command = Path::new(bridge["command"].as_str().unwrap());
    assert!(command.is_file() && command.is_absolute() && command.starts_with(&root));
    let hook = file(folder.join("hooks/hooks.json"));
    let line = hook["hooks"]["SessionStart"][0]["hooks"][0]["command"]
        .as_str()
        .unwrap();
    assert!(line.contains("--session-start"));
    verify_skills(&folder);
    for content in [
        config.to_string(),
        manifest.to_string(),
        hook.to_string(),
        marketplace.to_string(),
    ] {
        assert!(!content.contains(SAMPLE));
    }
    let hook = |off: bool| {
        #[cfg(windows)]
        let mut shell = Command::new("powershell.exe");
        #[cfg(windows)]
        shell.args(["-NoProfile", "-NonInteractive", "-Command", line]);
        #[cfg(not(windows))]
        let mut shell = Command::new("sh");
        #[cfg(not(windows))]
        shell.args(["-c", line]);
        output(
            shell
                .env("PLUGIN_ROOT", &folder)
                .env_remove("SYMBIA_URL")
                .env("SYMBIA_NO_RETENTION", if off { "1" } else { "0" })
                .output()
                .unwrap(),
        )
    };
    let reminder: Value = serde_json::from_str(hook(false).trim_start_matches('\u{feff}')).unwrap();
    assert_eq!(
        reminder["hookSpecificOutput"]["hookEventName"],
        "SessionStart"
    );
    let context = reminder["hookSpecificOutput"]["additionalContext"]
        .as_str()
        .unwrap();
    assert!(context.contains("propose_contribution"));
    assert_eq!(context, symbia_mcp::clients::REMINDER);
    verify_workflow(context, true);
    assert!(hook(true).trim().is_empty());
    let mut child = Command::new(command)
        .env("SYMBIA_URL", "http://localhost:1")
        .env("SYMBIA_TOKEN", SAMPLE)
        .env("SYMBIA_NO_RETENTION", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    for request in [
        json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
        json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_agent_policy","arguments":{}}}),
        json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"save_experience","arguments":{"title":"Example","summary":"Example","outcome":"partial"}}}),
    ] {
        writeln!(stdin, "{request}").unwrap();
    }
    drop(stdin);
    let reports = output(child.wait_with_output().unwrap());
    let replies: Vec<Value> = reports
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect();
    assert_eq!(replies.len(), 3);
    let names = replies[0]["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert!(names.contains(&"get_agent_policy") && names.contains(&"search_knowledge"));
    let policy = &replies[1]["result"]["structuredContent"];
    assert_eq!(policy["mode"], "off");
    for key in ["canRead", "canWrite", "canPropose"] {
        assert_eq!(policy[key], false);
    }
    assert_eq!(replies[2]["result"]["isError"], true);
    let printed = output(
        Command::new(MCP)
            .args(["--print-config", "--attempts"])
            .env("SYMBIA_TOKEN", SAMPLE)
            .output()
            .unwrap(),
    );
    assert!(!printed.contains(SAMPLE));
    assert_eq!(
        serde_json::from_str::<Value>(&printed).unwrap()["mcpServers"]["symbia"]["args"],
        json!(["--attempts"])
    );
}

fn count_files(root: &Path) -> usize {
    fs::read_dir(root)
        .unwrap()
        .map(|entry| {
            let path = entry.unwrap().path();
            if path.is_dir() { count_files(&path) } else { 1 }
        })
        .sum()
}

fn verify_web_kits(root: &Path, site: &str) {
    let metadata = profiles(site);
    let entries = metadata.as_array().unwrap();
    assert_eq!(entries.len(), 12);
    let mut hosts = HashSet::new();
    for profile in entries {
        let id = profile["id"].as_str().unwrap();
        assert!(hosts.insert(id));
        assert!(id.bytes().all(|c| c.is_ascii_lowercase() || c == b'-'));
        for k in ["name", "file", "install"] {
            assert!(!profile[k].as_str().unwrap().is_empty());
        }
        assert!(profile["skills"].is_string());
        let dir = root.join(id);
        let files = kit(site, id).unwrap();
        assert_eq!(files.len(), count_files(&dir));
        let mut paths = HashSet::new();
        for (path, body) in files {
            assert!(paths.insert(path.to_ascii_lowercase()));
            assert!(!path.contains(['\\', ':']));
            assert!(path.split('/').all(|part| !matches!(part, "" | "." | "..")));
            assert_eq!(fs::read(dir.join(&path)).unwrap(), body, "{id}/{path}");
            assert!(!std::str::from_utf8(&body).unwrap().contains(SAMPLE));
        }
        let path = dir.join(profile["file"].as_str().unwrap());
        assert_eq!(profile["config"], fs::read_to_string(path).unwrap());
        let short = profile["prompt"].as_str().unwrap();
        let url = format!("{site}/connect/{id}.txt");
        assert_eq!(short.lines().count(), 1);
        assert!(short.split_whitespace().any(|part| part == url));
        assert!(short.chars().count() <= url.chars().count() + 30);
        assert!(short.contains("Symbia") && short.contains("只读验证"));
        assert!(short.contains("主动申请额外权限"), "{id}");
        let prompt = fs::read_to_string(dir.join("INSTALL.txt")).unwrap();
        assert_eq!(installation_guide(site, id).unwrap(), prompt);
        for token in [
            "symbiaGuide",
            "get_symbia_workflow",
            "read_symbia",
            "publicReads",
            "主动发起一次 OAuth",
            "read experience:read experience:write draft:create",
            "按需勾选并确认",
            "不要反复申请",
            "手动步骤",
            "不能证明已授权",
            "allowedTools",
            "canRead、canWrite、canPropose",
        ] {
            assert!(prompt.contains(token), "{id}: {token}");
        }
        assert!(!prompt.contains("重连后"));
        assert!(
            fs::read_to_string(root.join("INSTALL.md"))
                .unwrap()
                .contains(short)
        );
        for token in [
            "symbia-recall",
            "symbia-capture",
            "symbia-contribute",
            "search_knowledge",
            "get_agent_policy",
        ] {
            assert!(prompt.contains(token), "{id}: {token}");
        }
        assert!(!prompt.contains(SAMPLE));
        if matches!(id, "cursor" | "qoder-ide" | "qoder-cli" | "gemini-cli") {
            verify_skills(&dir.join("plugin"));
        }
        if matches!(id, "codex" | "claude-code") {
            verify_skills(&dir.join("marketplace/plugins/symbia"));
        }
    }
}

#[test]
fn oauth_instructions_use_the_selected_clients_scope_format_and_sign_in_flow() {
    let site = "https://community.example.org";
    for (id, field, action) in [
        (
            "codex",
            "--scopes",
            "codex mcp login symbia --scopes read,experience:read,experience:write,draft:create",
        ),
        ("claude-code", "oauth.scopes", "claude mcp login symbia"),
        ("gemini-cli", "oauth.scopes", "/mcp auth symbia"),
        ("qoder-cli", "oauth.scopes", "/mcp"),
        ("opencode", "oauth.scope ", "opencode mcp auth symbia"),
        ("openclaw", "oauth.scope ", "openclaw mcp login symbia"),
    ] {
        let guide = installation_guide(site, id).unwrap();
        assert!(guide.contains(field) && guide.contains(action), "{id}");
        assert!(
            !guide.contains("attempt:") && !guide.contains("tasks"),
            "{id}"
        );
    }
}

#[test]
fn web_kits_accept_only_safe_origins_and_known_hosts() {
    let site = "http://127.0.0.1:3000";
    for id in [
        "",
        "unknown",
        "/codex",
        "../codex",
        "codex/../cursor",
        "codex.zip",
    ] {
        assert!(kit(site, id).is_none());
        assert!(installation_guide(site, id).is_none());
    }
    for origin in [
        "https://a:b@example.org",
        "https://x.test/?token=x",
        "https://x.test/path",
        "http://x.test",
    ] {
        assert_eq!(profiles(origin), json!([]));
        assert!(kit(origin, "codex").is_none());
        assert!(installation_guide(origin, "codex").is_none());
    }
    assert_eq!(profiles(site), profiles(&format!("{site}/")));
    let chatgpt = kit(site, "chatgpt").unwrap();
    assert!(!chatgpt.iter().any(|(name, _)| name.starts_with("plugin/")));
}

#[test]
fn client_kits_match_host_conventions_and_do_not_change_user_settings() {
    let scratch = scratch();
    let run = |site: &str| {
        Command::new(MCP)
            .args(["--prepare-clients", site])
            .current_dir(&scratch.0)
            .env("SYMBIA_TOKEN", SAMPLE)
            .env("SYMBIA_URL", "https://unused.example")
            .output()
            .unwrap()
    };
    let root = scratch.0.join("symbia-clients");
    assert!(!run("https://example.org/?token=secret").status.success());
    assert!(!root.exists());
    let site = "https://community.example.org";
    let out = output(run(site));
    assert!(!out.contains(SAMPLE));
    assert!(!run("https://another.example.org").status.success());
    assert_eq!(fs::read_dir(&scratch.0).unwrap().count(), 1);
    verify_web_kits(&root, site);
    assert_eq!(
        file(root.join("stdio.json"))["mcpServers"]["symbia"]["env"],
        json!({"SYMBIA_URL":site})
    );
    let yaml = fs::read_to_string(root.join("deepseek-harness/stdio/mcp-client.yaml")).unwrap();
    assert!(
        yaml.contains("transport: stdio")
            && yaml.contains("!!js process.env.SYMBIA_TOKEN")
            && yaml.contains(site)
            && !yaml.contains(SAMPLE)
    );
    for (host, name) in [
        ("workbuddy", "mcp.json"),
        ("qoder-ide", "mcp.json"),
        ("qoder-cli", "settings.json"),
    ] {
        let config = file(root.join(host).join("stdio").join(name));
        let entry = &config["mcpServers"]["symbia"];
        assert_eq!(entry["type"], "stdio");
        assert_eq!(entry["env"]["SYMBIA_URL"], site);
        assert_eq!(entry["command"], "symbia-mcp");
        assert!(!config.to_string().contains(SAMPLE));
    }
    let connector = root.join("workbuddy/stdio");
    assert_eq!(
        file(connector.join("connector-meta.json"))["auth_mode"],
        "token"
    );
    assert_eq!(
        file(connector.join("token-schema.json"))["fields"][0]["type"],
        "password"
    );
    assert_eq!(
        file(connector.join("mcp.json"))["mcpServers"]["symbia"]["env"]["SYMBIA_TOKEN"],
        "${SYMBIA_TOKEN}"
    );
    verify_skills(&connector);
    assert_eq!(
        file(root.join("vscode-copilot/.vscode/mcp.json"))["servers"]["symbia"]["url"],
        format!("{site}/mcp")
    );
    for (host, name, key, transport) in [
        ("workbuddy", "mcp.json", "url", "streamableHttp"),
        ("qoder-cli", "settings.json", "url", "http"),
        ("qoder-ide", "mcp.json", "url", "sse"),
        ("codex", "config.toml", "", ""),
        ("deepseek-harness", "mcp-client.yaml", "", ""),
        ("claude-code", ".mcp.json", "url", "http"),
        ("cursor", "mcp.json", "url", ""),
        ("vscode-copilot", "mcp-config.json", "url", "http"),
        ("gemini-cli", "settings.json", "httpUrl", ""),
        ("openclaw", "openclaw.json", "url", "streamable-http"),
        ("opencode", "opencode.json", "url", "remote"),
        ("chatgpt", "endpoint.txt", "", ""),
    ] {
        let dir = root.join(host);
        if host != "chatgpt" {
            verify_skills(&dir);
        }
        let workflow = fs::read_to_string(dir.join("WORKFLOW.md")).unwrap();
        assert_eq!(workflow, symbia_mcp::clients::REMINDER);
        assert!(workflow.contains("propose_contribution"));
        verify_workflow(&workflow, true);
        assert!(
            fs::read_to_string(dir.join("README.md"))
                .unwrap()
                .contains(site)
        );
        let path = dir.join(name);
        let raw = fs::read_to_string(&path).unwrap();
        assert!(!raw.contains(SAMPLE));
        let url = format!("{site}/mcp");
        match host {
            "codex" => assert!(
                raw.contains("[mcp_servers.symbia]") && raw.contains(&format!("url = \"{url}\""))
            ),
            "chatgpt" => {
                assert_eq!(raw.trim(), url);
                let plugin = dir.join("plugin");
                let manifest = file(plugin.join("plugin.json"));
                assert_eq!(manifest["name"], "symbia");
                let mcp = file(plugin.join("mcp.json"));
                let server = &mcp["mcpServers"]["symbia"];
                assert_eq!(server["url"], url);
                let auth = &server["extensions"]["com.openai"]["auth"];
                assert_eq!(auth["client"]["mode"], "dcr");
                assert_eq!(auth["registrationUrl"], format!("{site}/oauth/register"));
                verify_skills(&plugin);
            }
            "deepseek-harness" => {
                assert!(raw.contains("@deepseek-ai/dsh-mcp-client"));
                assert!(raw.contains("transport: streamable-http"));
                assert!(raw.contains(&format!("url: \"{url}\"")));
            }
            _ => {
                let config = file(path);
                let servers = if matches!(host, "opencode" | "openclaw") {
                    &config["mcp"]["servers"]
                } else {
                    &config["mcpServers"]
                };
                assert_eq!(servers.as_object().unwrap().len(), 1);
                let entry = &servers["symbia"];
                assert_eq!(entry[key], url);
                if !transport.is_empty() {
                    assert_eq!(
                        entry[if host == "openclaw" {
                            "transport"
                        } else {
                            "type"
                        }],
                        transport
                    );
                }
            }
        }
    }
    for host in [
        "codex",
        "qoder-cli",
        "qoder-ide",
        "gemini-cli",
        "claude-code",
    ] {
        let settings = file(root.join(host).join("optional/session-start.json"));
        assert_eq!(
            settings["hooks"]["SessionStart"][0]["hooks"][0]["command"],
            "symbia-mcp --session-start"
        );
        let settings = file(root.join(host).join("optional/turn-start.json"));
        let event = if host == "gemini-cli" {
            "BeforeAgent"
        } else {
            "UserPromptSubmit"
        };
        assert_eq!(
            settings["hooks"][event][0]["hooks"][0]["command"],
            format!("symbia-mcp --turn-start {event}")
        );
    }
    for event in ["BeforeAgent", "UserPromptSubmit"] {
        let run = |off: &str| {
            output(
                Command::new(MCP)
                    .args(["--turn-start", event])
                    .env("SYMBIA_NO_RETENTION", off)
                    .env_remove("SYMBIA_URL")
                    .env("SYMBIA_TOKEN", SAMPLE)
                    .output()
                    .unwrap(),
            )
        };
        let body = run("0");
        assert!(!body.contains(SAMPLE));
        let parsed: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(parsed["hookSpecificOutput"]["hookEventName"], event);
        let context = parsed["hookSpecificOutput"]["additionalContext"]
            .as_str()
            .unwrap();
        assert!(context.contains(symbia_mcp::workflow::checkpoint()));
        assert!(run("1").is_empty());
    }
}

#[test]
fn stdio_lists_granted_tools_and_sends_public_queries_anonymously() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    listener.set_nonblocking(true).unwrap();
    let server = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(12);
        for (path, private, result) in [
            (
                "/api/v1/agent-policy",
                true,
                json!({"scopes":["experience:read","draft:create","attempt:read"],"canRead":true,"canPropose":true,"mode":"private","canWrite":false}),
            ),
            (
                "/api/v1/search?q=trial&view=agent",
                false,
                json!({"items":[]}),
            ),
        ] {
            let mut client = loop {
                if let Ok((stream, _)) = listener.accept() {
                    break stream;
                }
                assert!(Instant::now() < deadline, "Timed out waiting for {path}");
                thread::sleep(Duration::from_millis(10));
            };
            client.set_nonblocking(false).unwrap();
            client
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let headers = BufReader::new(&client)
                .lines()
                .map(|l| l.unwrap())
                .take_while(|l| !l.is_empty())
                .collect::<Vec<_>>()
                .join("\n");
            assert!(headers.starts_with(&format!("GET {path} HTTP/")));
            assert_eq!(headers.contains(SAMPLE), private);
            assert!(headers.to_ascii_lowercase().contains("x-symbia-guide: 1"));
            let body = result.to_string();
            write!(client,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
        }
    });
    let mut child = Command::new(MCP)
        .env("SYMBIA_URL", url)
        .env("SYMBIA_TOKEN", SAMPLE)
        .env("NO_PROXY", "127.0.0.1")
        .env("no_proxy", "127.0.0.1")
        .env_remove("SYMBIA_NO_RETENTION")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    for request in [
        json!({"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":symbia_mcp::VERSIONS[0],"capabilities":{},"clientInfo":{"name":"test","version":"1"}}}),
        json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
        json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search_knowledge","arguments":{"query":"trial"}}}),
        json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_symbia_capabilities","arguments":{}}}),
    ] {
        writeln!(stdin, "{request}").unwrap();
    }
    drop(stdin);
    let replies: Vec<Value> = output(child.wait_with_output().unwrap())
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    server.join().unwrap();
    assert_eq!(replies.len(), 4);
    assert_eq!(
        replies[0]["result"]["capabilities"]["tools"]["listChanged"],
        false
    );
    let tools: Vec<_> = replies[1]["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    assert!(tools.contains(&"get_agent_policy") && tools.contains(&"search_experiences"));
    assert!(tools.contains(&"propose_contribution") && tools.contains(&"search_knowledge"));
    assert!(tools.contains(&"get_symbia_workflow") && tools.contains(&"read_symbia"));
    assert!(!tools.contains(&"save_experience") && !tools.contains(&"find_attempts"));
    let search = &replies[2]["result"];
    let text = search["content"][0]["text"].as_str().unwrap();
    let data = &search["structuredContent"];
    assert_eq!(&serde_json::from_str::<Value>(text).unwrap(), data);
    assert_eq!(data["items"], json!([]));
    let guide = &data["symbiaGuide"];
    assert!(
        guide["steps"]
            .as_array()
            .is_some_and(|steps| !steps.is_empty())
    );
    assert!(
        guide["publicReadNames"]
            .as_array()
            .unwrap()
            .iter()
            .any(|name| name == "get_knowledge")
    );
    let capabilities = &replies[3]["result"]["structuredContent"];
    assert_eq!(capabilities["versionSource"], "stdioBridge");
    assert_eq!(capabilities["allowedTools"], json!(tools));
    assert!(!capabilities["workflowVersion"].is_null());
    assert!(!capabilities["toolsetHash"].is_null());
}
