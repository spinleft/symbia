//! Exercise the real HTTP client and accounting, including a thread changing
//! between the provider receiving its request and sending its response.
use super::*;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

async fn setup(pool: &PgPool) -> (TcpListener, Budget) {
    symbia_postgres::migrate(pool).await.unwrap();
    symbia_postgres::seed(pool, true).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO items(id,title,body,author,status) VALUES
            ('post','诊断','正文不进入评论请求','alice','published'),
            ('draft','草稿','私有内容','alice','draft');
         INSERT INTO revisions(item,version,title,body,status,actor)
            SELECT id,version,title,body,status,author FROM items;
         INSERT INTO comments(id,item,author,body,parent,created_at) VALUES
            ('first','post','bob','测量时有两次超时。',NULL,now()-interval '1 minute'),
            ('reply','post','carol','重试后没有超时。','first',now()-interval '30 seconds'),
            ('bot','post','symbia','官方回复',NULL,now());",
    )
    .execute(pool)
    .await
    .unwrap();
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let budget = Budget::test_discussion_gateway(listener.local_addr().unwrap().port());
    (listener, budget)
}

async fn read(pool: &PgPool) -> V {
    let detail = symbia_postgres::query_with_discussion(
        pool,
        "/items/post",
        &Default::default(),
        false,
        true,
    )
    .await
    .unwrap();
    detail["reading"]["discussion"].clone()
}

async fn dispatch(
    pool: &PgPool,
    listener: &TcpListener,
    budget: &Budget,
    result: V,
    usage: bool,
    during: &str,
) -> V {
    sqlx::query("UPDATE discussion_jobs SET run_at=now() WHERE status='pending'")
        .execute(pool)
        .await
        .unwrap();
    let endpoint = async {
        let (stream, _) = listener.accept().await.unwrap();
        let mut request = BufReader::new(stream);
        let mut size = 0;
        loop {
            let mut line = String::new();
            assert!(request.read_line(&mut line).await.unwrap() > 0);
            if line == "\r\n" {
                break;
            }
            if let Some(val) = line.to_lowercase().strip_prefix("content-length:") {
                size = val.trim().parse().unwrap();
            }
        }
        let mut bytes = vec![0; size];
        request.read_exact(&mut bytes).await.unwrap();
        let msg: V = serde_json::from_slice(&bytes).unwrap();
        let input: V = serde_json::from_str(s(&msg["messages"][1], "content")).unwrap();
        assert_eq!(read(pool).await["status"], "running");
        assert!(!step_discussion(pool, budget).await.unwrap());
        if !during.is_empty() {
            sqlx::raw_sql(during).execute(pool).await.unwrap();
            cleanup(pool).await.unwrap();
        }
        let mut reply =
            json!({"choices":[{"message":{"content":result.to_string()},"finish_reason":"stop"}]});
        if usage {
            reply["usage"] = json!({"total_tokens":123});
        }
        let reply = reply.to_string();
        request
            .get_mut()
            .write_all(
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                    reply.len()
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        input
    };
    let (input, sent) = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        tokio::join!(endpoint, step_discussion(pool, budget))
    })
    .await
    .unwrap();
    assert!(sent.unwrap());
    input
}

fn summary(index: u32, quote: &str) -> V {
    json!({"blocks":[{"body":"重试未再超时。","citations":[{"index":index,"quote":quote}]}]})
}

const REPLY: &str = "INSERT INTO comments(id,item,author,body,parent) VALUES
    ('more','post','bob','之后又重试了一次。','reply')";

#[tokio::test]
#[ignore = "Requires an isolated *_test database"]
async fn regenerate_only_for_the_current_thread() {
    support::isolated(|pool| async move {
        let (listener, budget) = setup(&pool).await;
        assert_eq!(read(&pool).await["status"], "pending");
        assert!(next_discussion_seconds(&pool).await.unwrap().unwrap() <= 3.1);
        assert!(!step_discussion(&pool, &Budget::load(true).unwrap()).await.unwrap());
        let sent = dispatch(&pool,&listener,&budget,summary(1,"重试后没有超时"),true,"").await;
        assert_eq!(sent, json!({"title":"诊断","comments":[
            {"index":1,"parent":2,"body":"重试后没有超时。","truncated":false},
            {"index":2,"parent":null,"body":"测量时有两次超时。","truncated":false}
        ]}));
        let first = read(&pool).await;
        assert_eq!(first["status"], "done");
        assert_eq!(first["model"], "discussion-test");
        assert_eq!(first["blocks"][0]["sources"][0], json!({"id":"reply","excerpt":"重试后没有超时"}));
        assert!(next_discussion_seconds(&pool).await.unwrap().is_none());
        sqlx::query(REPLY).execute(&pool).await.unwrap();
        let pending = read(&pool).await;
        assert_eq!(pending["status"], "pending");
        assert_eq!(pending["blocks"], json!([]));
        dispatch(&pool,&listener,&budget,summary(2,"重试后没有超时"),true,
            "INSERT INTO comments(id,item,author,body) VALUES ('latest','post','alice','请补充日志。')"
        ).await;
        assert_eq!(read(&pool).await["status"], "pending");
        assert_eq!(sqlx::query_scalar::<_,i64>("SELECT count(*) FROM usage_ledger
            WHERE workload='discussion' AND status='charged' AND run_status='discarded'")
            .fetch_one(&pool).await.unwrap(),1);
        dispatch(&pool,&listener,&budget,
            json!({"blocks":[{"body":"有人要求补充日志。","citations":[{"index":1,"quote":"请补充日志"}]}]}),true,"").await;
        let current = read(&pool).await;
        assert_eq!(current["included"],4);
        assert_eq!(current["blocks"][0]["sources"][0]["id"],"latest");
        assert!(!step_discussion(&pool,&budget).await.unwrap());
        assert_eq!(budget.info(&pool).await.unwrap()["spent"],369);
    }).await
}

#[tokio::test]
#[ignore = "Requires an isolated *_test database"]
async fn reject_bad_quotes_and_never_replay_uncertain_calls() {
    support::isolated(|pool| async move {
        let (listener, budget) = setup(&pool).await;
        dispatch(
            &pool,
            &listener,
            &budget,
            summary(1, "测量时有两次超时"),
            true,
            "",
        )
        .await;
        assert_eq!(read(&pool).await["status"], "failed");
        sqlx::query(REPLY).execute(&pool).await.unwrap();
        dispatch(&pool, &listener, &budget, json!({"blocks":[]}), true, "").await;
        assert_eq!(read(&pool).await["status"], "empty");
        sqlx::query("UPDATE items SET title='最新诊断' WHERE id='post'")
            .execute(&pool)
            .await
            .unwrap();
        dispatch(
            &pool,
            &listener,
            &budget,
            summary(2, "重试后没有超时"),
            false,
            "",
        )
        .await;
        cleanup(&pool).await.unwrap();
        assert_eq!(read(&pool).await["status"], "uncertain");
        assert!(!step_discussion(&pool, &budget).await.unwrap());
        assert!(next_discussion_seconds(&pool).await.unwrap().is_none());
    })
    .await
}

#[tokio::test]
#[ignore = "Requires an isolated *_test database"]
async fn late_receipt_settles_an_interrupted_run_without_publishing() {
    support::isolated(|pool| async move {
        let (listener, budget) = setup(&pool).await;
        sqlx::raw_sql("UPDATE discussion_jobs SET run_at=now();
            UPDATE agents SET enabled=false WHERE id='curator'").execute(&pool).await.unwrap();
        assert!(next_discussion_seconds(&pool).await.unwrap().is_none());
        assert!(!step_discussion(&pool,&budget).await.unwrap());
        sqlx::query("UPDATE agents SET enabled=true WHERE id='curator'").execute(&pool).await.unwrap();
        dispatch(&pool,&listener,&budget,summary(1,"重试后没有超时"),true,
            "UPDATE usage_ledger SET created_at=now()-interval '4 minutes' WHERE workload='discussion';
             UPDATE discussion_jobs SET lease_until=now()-interval '1 second'"
        ).await;
        assert_eq!(read(&pool).await["status"],"uncertain");
        assert!(!step_discussion(&pool,&budget).await.unwrap());
        assert_eq!(sqlx::query_scalar::<_,i64>("SELECT count(*) FROM usage_ledger WHERE
            workload='discussion' AND failure_code='interrupted' AND run_status='failed'
            AND status='charged' AND total_tokens=123").fetch_one(&pool).await.unwrap(),1);
        sqlx::query(REPLY).execute(&pool).await.unwrap();
        dispatch(&pool,&listener,&budget,summary(2,"重试后没有超时"),true,
            "UPDATE items SET status='withdrawn' WHERE id='post'"
        ).await;
        assert_eq!(sqlx::query_scalar::<_,i64>("SELECT count(*) FROM discussion_jobs").fetch_one(&pool).await.unwrap(),0);
    }).await
}
