//! Run the real stdio process against a loopback fixture. Its public catalogue
//! changes independently of the bridge binary and the host's cached tools.
use serde_json::{Value, json};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    process::Command,
};

const TOKEN: &str = "sym_test_bridge_credentials";

fn call(id: i32, name: &str, args: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"method":"tools/call",
        "params":{"name":name,"arguments":args,"_meta":{"host":"private-metadata"}}})
}

fn success(data: Value) -> Value {
    json!({"jsonrpc":"2.0","id":1,"result":{"structuredContent":data}})
}

async fn session(requests: &[Value], replies: &[Value]) -> (Vec<Value>, Vec<(String, Value)>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_symbia-mcp"))
        .env(
            "SYMBIA_URL",
            format!("http://{}", listener.local_addr().unwrap()),
        )
        .env("SYMBIA_TOKEN", TOKEN)
        .env("NO_PROXY", "127.0.0.1")
        .env("no_proxy", "127.0.0.1")
        .env_remove("SYMBIA_NO_RETENTION")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut exit = Box::pin(async move {
        for request in requests {
            stdin
                .write_all(format!("{request}\n").as_bytes())
                .await
                .unwrap();
        }
        drop(stdin);
        child.wait_with_output().await
    });
    let mut observed = Vec::new();
    let output = tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let mut stream = tokio::select! {
                done = &mut exit => break done.unwrap(),
                conn = listener.accept() => BufReader::new(conn.unwrap().0),
            };
            let mut headers = String::new();
            while !headers.ends_with("\r\n\r\n") {
                assert_ne!(stream.read_line(&mut headers).await.unwrap(), 0);
            }
            let headers = headers.to_ascii_lowercase();
            let size = headers
                .lines()
                .find_map(|s| s.strip_prefix("content-length: "))
                .map(|s| s.parse::<usize>().unwrap())
                .unwrap_or(0);
            let mut body = vec![0; size];
            stream.read_exact(&mut body).await.unwrap();
            let body = if size == 0 {
                Value::Null
            } else {
                serde_json::from_slice(&body).unwrap()
            };
            let data = replies.get(observed.len()).expect("unexpected request").to_string();
            observed.push((headers, body));
            let wire = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{data}",
                data.len()
            );
            stream.get_mut().write_all(wire.as_bytes()).await.unwrap();
        }
    }).await.expect("stdio bridge did not finish");
    assert!(output.status.success());
    assert_eq!(observed.len(), replies.len());
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert!(!stdout.contains(TOKEN));
    assert!(!String::from_utf8_lossy(&output.stderr).contains(TOKEN));
    let results = stdout
        .lines()
        .map(|line| {
            let reply: Value = serde_json::from_str(line).unwrap();
            reply["result"].clone()
        })
        .collect::<Vec<_>>();
    assert_eq!(results.len(), requests.len());
    (results, observed)
}

#[tokio::test]
async fn live_catalogue_and_new_public_read_require_no_restart_or_token() {
    let before = json!({"workflowVersion":"1","publicReads":[]});
    let after = json!({"workflowVersion":"2","publicReads":[
        {"name":"new_public_read","inputSchema":{"type":"object","properties":{"q":{"type":"string"}}}}
    ]});
    let args = json!({"operation":"new_public_read","input":{"q":"water"}});
    let data = json!({"items":[{"version":3}],"symbiaGuide":{"workflowVersion":"2"}});
    let (results, observed) = session(
        &[
            call(11, "get_symbia_workflow", json!({})),
            call(12, "get_symbia_workflow", json!({})),
            call(13, "read_symbia", args.clone()),
        ],
        &[
            success(before.clone()),
            success(after.clone()),
            success(data.clone()),
        ],
    )
    .await;
    for (i, (headers, body)) in observed.iter().enumerate() {
        assert!(headers.starts_with("post /mcp http/"));
        assert!(headers.contains("accept: application/json, text/event-stream"));
        assert!(headers.contains("mcp-protocol-version: "));
        for private in [TOKEN, "authorization:", "cookie:", "x-symbia-guide:"] {
            assert!(!headers.contains(private));
        }
        let (name, input) = if i == 2 {
            ("read_symbia", args.clone())
        } else {
            ("get_symbia_workflow", json!({}))
        };
        assert_eq!(
            body,
            &json!({"jsonrpc":"2.0","method":"tools/call","id":1,
            "params":{"name":name,"arguments":input}})
        );
    }
    for (result, expected) in results.iter().zip([before, after, data]) {
        assert_eq!(result["structuredContent"], expected);
        assert_eq!(
            serde_json::from_str::<Value>(result["content"][0]["text"].as_str().unwrap()).unwrap(),
            expected
        );
    }
}

#[tokio::test]
async fn rejected_or_malformed_public_calls_do_not_disclose_credentials_or_fall_back() {
    let args = json!({"operation":"missing","input":{}});
    let (results, observed) = session(
        &[
            call(1,"read_symbia",args.clone()),
            call(2,"read_symbia",args.clone()),
            call(3,"read_symbia",args),
            call(4,"read_symbia",json!({"operation":"../state","input":{}})),
            call(5,"read_symbia",json!({"operation":"new_read","input":{"query":TOKEN}})),
            call(6,"get_symbia_workflow",json!({"url":"https://example.test"})),
            call(7,"read_symbia",json!({"operation":"save_experience","input":{}})),
            call(8,"read_symbia",json!({"operation":"get_agent_policy","input":{}})),
            call(9,"read_symbia",json!({"operation":"read_symbia","input":{}})),
            call(10,"read_symbia",json!({"operation":"get_symbia_workflow","input":{}})),
            call(11,"read_symbia",json!({"operation":"get_symbia_capabilities","input":{}})),
            call(12,"read_symbia",json!({"operation":TOKEN,"input":{}})),
            call(13,"read_symbia",json!({"operation":"new_read","input":{"filters":{"member@example.test":1}}})),
        ],
        &[
            json!({"jsonrpc":"2.0","id":1,"result":{"isError":true,"structuredContent":{},"content":[{"text":TOKEN}]}}),
            json!({"jsonrpc":"2.0","id":2,"result":{"structuredContent":{}}}),
            json!({"jsonrpc":"2.0","id":1,"error":{"message":TOKEN}}),
        ],
    ).await;
    for (headers, body) in observed {
        assert!(headers.starts_with("post /mcp http/"));
        assert!(!headers.contains("authorization:") && !headers.contains(TOKEN));
        assert_eq!(
            body["params"]["arguments"],
            json!({"operation":"missing","input":{}})
        );
    }
    for result in results {
        assert_eq!(result["isError"], true);
        assert!(result.get("structuredContent").is_none());
    }
}

#[tokio::test]
async fn write_only_capture_checks_policy_again_before_sending_a_lesson() {
    let policy = json!({"mode":"private","space":"personal","canRead":false,
        "canWrite":true,"scopes":["experience:write"]});
    let note = json!({"eventId":"a1","title":"Finding","summary":"Observed a difference.",
        "conditions":"Same baseline","outcome":"partial",
        "details":{"steps":[{"action":"Repeat","observation":"Result varied"}],
                   "limitations":["Cause unknown"]}});
    let mut next = note.clone();
    next["eventId"] = json!("a2");
    let (results, observed) = session(
        &[
            json!({"jsonrpc":"2.0","id":1,"method":"initialize"}),
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
            call(3, "get_agent_policy", json!({})),
            call(4, "save_experience", note.clone()),
            call(5, "save_experience", next),
        ],
        &[
            policy.clone(), // discovery
            policy.clone(), // the agent checks its policy
            policy,         // the bridge rechecks on save
            json!({"saved":true}),
            json!({"mode":"manual","canWrite":false}),
        ],
    )
    .await;
    let instructions = results[0]["instructions"].as_str().unwrap();
    assert!(instructions.contains(symbia_mcp::workflow::checkpoint()));
    let steps = results[2]["structuredContent"]["symbiaGuide"]["steps"]
        .as_array()
        .unwrap();
    let catalog: Value = serde_json::from_str(include_str!("../workflow.json")).unwrap();
    assert!(steps.contains(&catalog["capture"]));
    assert!(!steps.contains(&catalog["privateRecall"]));
    assert_eq!(results[3]["structuredContent"], json!({"saved":true}));
    assert_eq!(results[4]["isError"], true);
    for (i, (headers, body)) in observed.iter().enumerate() {
        if i == 3 {
            assert!(headers.starts_with("post /api/v1/experiences "));
            assert_eq!(body, &note);
        } else {
            assert!(headers.starts_with("get /api/v1/agent-policy "));
            assert!(body.is_null());
        }
    }
}

#[tokio::test]
async fn rediscovery_rechecks_the_current_grant_and_drops_stale_scopes() {
    let list = |id: i32| json!({"jsonrpc":"2.0","id":id,"method":"tools/list"});
    let (results, observed) = session(
        &[
            json!({"jsonrpc":"2.0","id":1,"method":"initialize"}),
            list(2),
            call(3, "search_knowledge", json!({"query":"trial"})),
            list(4),
            list(5),
            call(6, "search_experiences", json!({})),
        ],
        &[
            json!({"scopes":["experience:read"]}),
            json!({"items":[],"symbiaGuide":{"workflowVersion":"server"}}),
            json!({"scopes":["draft:create"]}),
            json!({"error":"revoked"}),
        ],
    )
    .await;
    for (i, (headers, _)) in observed.iter().enumerate() {
        assert!(headers.contains("x-symbia-guide: 1"));
        if i == 1 {
            assert!(headers.starts_with("get /api/v1/search?q=trial&view=agent "));
            assert!(!headers.contains("authorization:"));
        } else {
            assert!(headers.starts_with("get /api/v1/agent-policy "));
            assert!(headers.contains(&format!("authorization: bearer {TOKEN}")));
        }
    }
    let has = |i: usize, name: &str| {
        results[i]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool["name"] == name)
    };
    assert!(has(1, "search_experiences") && !has(1, "propose_contribution"));
    assert_eq!(
        results[2]["structuredContent"]["symbiaGuide"]["workflowVersion"],
        "server"
    );
    assert!(has(3, "propose_contribution") && !has(3, "search_experiences"));
    assert!(has(4, "get_symbia_workflow") && !has(4, "get_agent_policy"));
    assert_eq!(results[5]["isError"], true);
}
