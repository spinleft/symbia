use super::{Server, Value, json};
use reqwest::{Client, RequestBuilder, Response, header};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Cursor, Read},
    time::Duration,
};

async fn send(request: RequestBuilder, status: u16) -> Response {
    let reply = request.send().await.unwrap();
    assert_eq!(reply.status().as_u16(), status, "{}", reply.url().path());
    assert!(!reply.headers().contains_key(header::SET_COOKIE));
    reply
}

async fn data(request: RequestBuilder) -> Value {
    send(request, 200).await.json().await.unwrap()
}

async fn archive(request: RequestBuilder) -> BTreeMap<String, Vec<u8>> {
    let reply = send(request, 200).await;
    assert_eq!(reply.headers()[header::CONTENT_TYPE], "application/zip");
    assert!(
        reply.headers()[header::CONTENT_DISPOSITION]
            .to_str()
            .unwrap()
            .starts_with("attachment")
    );
    let mut zip = zip::ZipArchive::new(Cursor::new(reply.bytes().await.unwrap())).unwrap();
    let mut files = BTreeMap::new();
    for i in 0..zip.len() {
        let mut file = zip.by_index(i).unwrap();
        assert!(file.enclosed_name().is_some() && !file.name().contains('\\'));
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).unwrap();
        assert!(files.insert(file.name().to_owned(), bytes).is_none());
    }
    files
}

pub(super) async fn run(server: Server) {
    let state = server.guest.get("/state").await;
    let resource = url::Url::parse(state["mcpResource"].as_str().unwrap()).unwrap();
    assert_eq!(resource.path(), "/mcp");
    assert_eq!(resource.host_str(), Some("localhost"));
    let site = resource.origin().ascii_serialization();
    let base = format!("http://127.0.0.1:{}", resource.port().unwrap());
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap();
    let connect = format!("{base}/connect");
    let profiles = data(client.get(format!("{connect}/profiles"))).await;
    assert_eq!(profiles["origin"], site);
    let manifest = data(client.get(format!("{connect}/manifest.json"))).await;
    assert_eq!(manifest["version"], symbia_mcp::release::VERSION);
    assert_eq!(manifest["origin"], site);
    assert_eq!(manifest["signingKey"], profiles["release"]["signingKey"]);
    assert_eq!(manifest["checkIntervalDays"], 7);
    if manifest["signingKey"].is_null() {
        send(client.get(format!("{connect}/manifest.sig")), 404).await;
    }
    let hosts = profiles["profiles"].as_array().unwrap();
    assert_eq!(hosts.len(), 12);
    let prompts = send(client.get(format!("{connect}/prompts.md")), 200)
        .await
        .text()
        .await
        .unwrap();
    let mut unique = BTreeSet::new();
    for host in hosts {
        let id = host["id"].as_str().unwrap();
        let file = host["file"].as_str().unwrap();
        let config = host["config"].as_str().unwrap();
        let prompt = host["prompt"].as_str().unwrap();
        assert!(unique.insert(prompt), "{id}: duplicate installation prompt");
        assert!(config.contains(resource.as_str()), "{id}");
        let guide_url = format!("{site}/connect/{id}.txt");
        assert!(prompt.split_whitespace().any(|part| part == guide_url));
        assert!(!prompt.contains(".zip") && !prompt.contains('\n'), "{id}");
        assert!(prompts.contains(prompt.trim()), "{id}");
        for field in ["skillGuide", "pluginGuide"] {
            assert!(!host[field].as_str().unwrap().trim().is_empty(), "{id}");
        }
        let pkg = &manifest["agents"][id];
        assert_eq!(pkg["sha256"], host["sha256"]);
        assert_eq!(pkg["url"], format!("/connect/kits/{id}.zip"));
        let files = archive(client.get(format!("{connect}/kits/{id}.zip"))).await;
        assert_eq!(pkg["files"].as_object().unwrap().len(), files.len());
        for (path, data) in &files {
            assert_eq!(pkg["files"][path], symbia_mcp::release::digest(data));
        }
        assert!(files.contains_key("README.md"));
        assert_eq!(files[file], config.as_bytes());
        let guide = send(client.get(format!("{connect}/{id}.txt")), 200).await;
        assert_eq!(
            guide.headers()[header::CONTENT_TYPE],
            "text/plain; charset=utf-8"
        );
        assert!(!guide.headers().contains_key(header::CONTENT_DISPOSITION));
        let text = guide.text().await.unwrap();
        assert_eq!(files["INSTALL.txt"], text.as_bytes());
        assert!(
            text.contains(resource.as_str())
                && text.contains(&format!("{site}/connect/kits/{id}.zip"))
        );
        assert!(!prompts.contains(&text));
    }
    for (name, body) in symbia_mcp::clients::SKILLS {
        let files = archive(client.get(format!("{connect}/skills/{name}.zip"))).await;
        assert_eq!(files.len(), 1);
        assert_eq!(files[&format!("{name}/SKILL.md")], body.as_bytes());
    }
    for path in [
        "unknown.txt",
        "codex.txt.txt",
        "codex.txt/",
        "codex/INSTALL.txt",
        "kits/unknown.zip",
        "kits/qoder-cli.txt",
        "kits/workbuddy/README.md",
        "skills/unknown.zip",
        "skills/symbia-recall.zip.zip",
    ] {
        send(client.get(format!("{connect}/{path}")), 404).await;
    }

    // The browser session cannot change the shared configuration or turn a
    // public service into an authorized one.
    let login = client
        .post(format!("{base}/api/v1/auth/demo"))
        .json(&json!({"userId":"alice"}))
        .send()
        .await
        .unwrap();
    let cookie = login.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    let signed_in = client
        .get(format!(
            "{connect}/profiles?origin=https://elsewhere.invalid"
        ))
        .header(header::HOST, "elsewhere.invalid")
        .header(header::COOKIE, cookie);
    assert_eq!(data(signed_in).await, profiles);
    let guide = format!("{connect}/codex.txt");
    let head = send(client.head(&guide), 200).await;
    assert!(head.bytes().await.unwrap().is_empty());
    let overridden = send(
        client
            .get(format!(
                "{guide}?origin=https://elsewhere.invalid&agent=cursor"
            ))
            .header(header::HOST, "elsewhere.invalid")
            .header(header::COOKIE, cookie),
        200,
    )
    .await
    .text()
    .await
    .unwrap();
    assert_eq!(
        overridden,
        symbia_mcp::clients::installation_guide(&site, "codex").unwrap()
    );
    assert_eq!(
        send(
            client
                .get(format!(
                    "{connect}/prompts.md?origin=https://elsewhere.invalid"
                ))
                .header(header::HOST, "elsewhere.invalid")
                .header(header::COOKIE, cookie),
            200,
        )
        .await
        .text()
        .await
        .unwrap(),
        prompts
    );
    let kit = format!("{connect}/kits/workbuddy.zip");
    assert_eq!(
        archive(
            client
                .get(format!("{kit}?origin=https://elsewhere.invalid"))
                .header(header::HOST, "elsewhere.invalid")
                .header(header::COOKIE, cookie),
        )
        .await,
        archive(client.get(&kit)).await
    );

    let probe = format!("{connect}/probe");
    let code = uuid::Uuid::new_v4().simple().to_string();
    let register = || client.post(&probe).json(&json!({"code":code}));
    let poll = || client.get(format!("{probe}?code={code}"));
    send(
        register().header(header::ORIGIN, "https://elsewhere.invalid"),
        403,
    )
    .await;
    send(client.post(&probe).json(&json!({"code":"bad"})), 400).await;
    send(client.get(format!("{probe}?code={code}&code={code}")), 400).await;
    assert_eq!(data(poll()).await, json!({"status":"expired"}));
    assert_eq!(data(register()).await, json!({"status":"waiting"}));

    let query = format!("symbia-check-{code}");
    server.guest.get(&format!("/search?q={query}")).await;
    let mcp = || {
        client
            .post(format!("{base}/mcp"))
            .header(header::ACCEPT, "application/json, text/event-stream")
    };
    let list = || mcp().json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}));
    let guest = data(list()).await;
    assert_eq!(data(list().header(header::COOKIE, cookie)).await, guest);
    let tools = guest["result"]["tools"].as_array().unwrap();
    assert!(tools.iter().any(|tool| tool["name"] == "search_knowledge"));
    assert!(!tools.iter().any(|tool| matches!(
        tool["name"].as_str(),
        Some("search_experiences" | "save_experience" | "propose_contribution")
    )));
    let rpc = |q: &str| {
        mcp().json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
                "params":{"name":"search_knowledge","arguments":{"query":q}}}))
    };
    send(
        rpc(&query)
            .header(header::COOKIE, cookie)
            .bearer_auth("unexpected"),
        401,
    )
    .await;
    let unrelated = data(rpc("unrelated").header(header::COOKIE, cookie)).await;
    assert!(unrelated["result"]["structuredContent"]["items"].is_array());
    assert_eq!(data(poll()).await, json!({"status":"waiting"}));
    // Keep the initial tool cache frozen. Neither notifications nor another
    // initialize/tools/list request should be needed for a live public read.
    let call = |name: &str, args: Value| {
        mcp().json(&json!({"jsonrpc":"2.0","id":2,"method":"tools/call",
            "params":{"name":name,"arguments":args}}))
    };
    let current = data(call("get_symbia_workflow", json!({}))).await;
    let catalog = &current["result"]["structuredContent"];
    assert_eq!(
        catalog["toolsetHash"],
        guest["result"]["_meta"]["symbia/toolsetHash"]
    );
    assert!(
        catalog["publicReads"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["name"] == "search_knowledge"
                && t["inputSchema"]["properties"]["query"]["type"] == "string")
    );
    let through_catalog = data(call(
        "read_symbia",
        json!({"operation":"search_knowledge",
        "input":{"query":"unrelated"}}),
    ))
    .await;
    let result = &through_catalog["result"];
    let direct = &unrelated["result"]["structuredContent"];
    assert_eq!(&result["structuredContent"], direct);
    assert_eq!(
        &serde_json::from_str::<Value>(result["content"][0]["text"].as_str().unwrap()).unwrap(),
        direct
    );
    assert_eq!(
        direct["symbiaGuide"]["workflowVersion"],
        catalog["workflowVersion"]
    );
    let step = if direct["items"].as_array().unwrap().is_empty() {
        "emptySearch"
    } else {
        "search"
    };
    assert_eq!(direct["symbiaGuide"]["steps"][0], catalog["guidance"][step]);
    let rest = || client.get(format!("{base}/api/v1/search?q=unrelated&view=agent"));
    assert_eq!(data(rest().header("x-symbia-guide", "1")).await, *direct);
    assert!(data(rest()).await.get("symbiaGuide").is_none());
    for operation in [
        "save_experience",
        "search_experiences",
        "get_agent_policy",
        "read_symbia",
    ] {
        let denied = data(
            call("read_symbia", json!({"operation":operation,"input":{}}))
                .header(header::COOKIE, cookie),
        )
        .await;
        assert_eq!(denied["result"]["isError"], true);
    }
    assert_eq!(data(poll()).await, json!({"status":"waiting"}));
    let found = data(rpc(&query)).await;
    assert!(found["result"]["structuredContent"]["items"].is_array());
    assert_eq!(data(poll()).await, json!({"status":"seen"}));
    assert_eq!(data(register()).await, json!({"status":"seen"}));
}
