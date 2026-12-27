//! Exercise the HTTP and ledger path with a loopback provider and synthetic
//! passages. No provider configuration, membership credentials or live data.
use super::*;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

mod support {
    include!("../../../postgres/tests/support/mod.rs");
}

async fn respond(listener: &TcpListener, reply: V, usage: V) -> V {
    let (socket, _) = listener.accept().await.unwrap();
    let mut stream = BufReader::new(socket);
    let mut size = 0;
    loop {
        let mut line = String::new();
        assert!(stream.read_line(&mut line).await.unwrap() > 0);
        if line == "\r\n" {
            break;
        }
        if let Some(n) = line.to_lowercase().strip_prefix("content-length:") {
            size = n.trim().parse().unwrap();
        }
    }
    let mut bytes = vec![0; size];
    stream.read_exact(&mut bytes).await.unwrap();
    let body: V = serde_json::from_slice(&bytes).unwrap();
    let message =
        json!({"choices":[{"finish_reason":"stop","message":{"content":reply.to_string()}}],
        "usage":usage})
        .to_string();
    stream
        .get_mut()
        .write_all(
            format!(
                "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{message}",
                message.len()
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    body
}

async fn reserve_run(pool: &PgPool, listener: &TcpListener) -> Run {
    let mut tx = pool.begin().await.unwrap();
    owner(&mut tx, "alice").await.unwrap();
    let grant = Connection {
        id: "personal-deepseek".into(),
        provider: symbia_identity::Provider {
            id: "fixture".into(),
            name: "Loopback".into(),
            endpoint: format!(
                "http://{}/v1/chat/completions",
                listener.local_addr().unwrap()
            ),
            models: vec!["fixture-model".into()],
            max_cost: Decimal::ZERO,
            personal_tokens: true,
        },
        key: Some("fixture-credential".into()),
        monthly_limit: MonthlyLimit::Limited(100_000.into()),
        revision: "rev-1".into(),
        credential_version: None,
        settings_version: None,
    };
    let debit = model::reserve(
        &mut tx,
        &grant,
        Charge {
            owner: "alice",
            purpose: "automation",
            model: "fixture-model",
            rule: Some(("private-rule", monthly_budget(&grant).unwrap())),
            key: None,
        },
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    Run {
        debit,
        grant,
        model: "fixture-model".into(),
        start: Instant::now(),
    }
}

#[tokio::test]
#[ignore = "Requires an isolated *_test database"]
async fn private_gateway_uses_only_selected_passages_and_verifies_returned_stances() {
    support::isolated(exercise_gateway).await;
}

async fn exercise_gateway(pool: PgPool) {
    symbia_postgres::migrate(&pool).await.unwrap();
    symbia_postgres::seed(&pool, true).await.unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let input = project(&[
        json!({"index":1,"fresh":true,"title":"复查","text":"第二次复查未能通过。",
                "id":"private-id","owner":"alice","fingerprint":"private-fingerprint"}),
        json!({"index":3,"fresh":false,"title":"原始记录","text":"首次复查通过。",
                "existing":[{"statement":"复查均通过。","conditions":"同一批","stance":"support",
                    "source":"private-note"}]}),
    ])
    .unwrap();
    let mut reply = json!({"groups":[{"statement":"复查均通过。","conditions":"同一批",
    "evidence":[
        {"index":3,"excerpt":"首次复查通过。","resultQuote":"复查通过","stance":"support",
         "reason":"第一次通过。","verdict":"supported"},
        {"index":1,"excerpt":"第二次复查未能通过。","resultQuote":"复查未能通过","stance":"refute",
         "reason":"同一批复查未通过。","verdict":"refuted","model":"forged","id":"forged"}
    ]}]});
    for (metered, invalid) in [(true, false), (false, false), (false, true)] {
        let run = reserve_run(&pool, &listener).await;
        if invalid {
            reply["groups"][0]["evidence"][1]["index"] = json!(3);
        }
        let usage = if metered {
            json!({"prompt_tokens":113,"completion_tokens":14})
        } else {
            json!({})
        };
        let (body, answer) = tokio::time::timeout(std::time::Duration::from_secs(10), async {
            tokio::join!(
                respond(&listener, reply.clone(), usage),
                run.invoke(&pool, &input, Task::Knowledge)
            )
        })
        .await
        .unwrap();
        assert_eq!(body["model"], "fixture-model");
        assert_eq!(body["response_format"]["type"], "json_schema");
        assert_eq!(body["messages"][1]["content"], input.to_string());
        assert!(!body.to_string().contains("private-"));
        assert!(!body.to_string().contains("alice"));
        let result = verified(&answer.unwrap(), &input);
        if invalid {
            run.discard(&pool, &result.unwrap_err()).await.unwrap();
        } else {
            let groups = result.unwrap();
            assert!(!groups.to_string().contains("forged"));
            let evidence = &groups["groups"][0]["evidence"];
            assert_eq!(evidence[0]["stance"], "support");
            assert_eq!(evidence[1]["stance"], "refute");
            assert_eq!(evidence[1]["resultQuote"], "复查未能通过");
            run.finish(&mut pool.acquire().await.unwrap(), "succeeded", None)
                .await
                .unwrap();
        }
        let (status, execution, tokens): (String, String, i64) = sqlx::query_as(
            "SELECT status,run_status,token_amount FROM usage_ledger
                 WHERE id=$1 AND payer='alice' AND provider='fixture' AND model='fixture-model'
                 AND purpose='automation' AND automation_rule='private-rule'",
        )
        .bind(&run.debit)
        .fetch_one(&pool)
        .await
        .unwrap();
        // Billing and verification are independent. Unknown usage keeps
        // the reservation even when all quotes passed validation.
        assert_eq!(status, if metered { "charged" } else { "uncertain" });
        assert_eq!(tokens, if metered { 127 } else { 36_864 });
        assert_eq!(execution, if invalid { "discarded" } else { "succeeded" });
    }
}
