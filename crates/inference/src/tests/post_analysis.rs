//! A new publication should need no backfill command. Exercise the normal
//! revision trigger, dispatcher, HTTP provider, ledger and detail projection.
use super::*;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

#[tokio::test]
#[ignore = "Requires an isolated *_test database"]
async fn automatically_analyze_new_public_revision() {
    support::isolated(|pool| async move {
        symbia_postgres::migrate(&pool).await.unwrap();
        symbia_postgres::seed(&pool,true).await.unwrap();
        sqlx::raw_sql("
            INSERT INTO items(id,title,body,author,status) VALUES
            ('post','笔记','这次添加双向链接后，查找用时减少了两分钟。','alice','published'),
            ('scratch','Draft','Private draft','alice','draft');
            INSERT INTO revisions(item,version,title,body,status,actor)
            SELECT id,version,title,body,status,author FROM items;
        ").execute(&pool).await.unwrap();
        let demo=Budget::load(true).unwrap();
        let listener=TcpListener::bind(("127.0.0.1",0)).await.unwrap();
        let posts=Budget::test_post_gateway(listener.local_addr().unwrap().port());
        let endpoint=async {
          for review in [false,true] {
            let (stream,_)=listener.accept().await.unwrap();
            let mut request=BufReader::new(stream);
            let mut size=0;
            loop {
                let mut line=String::new();
                assert!(request.read_line(&mut line).await.unwrap()>0);
                if line=="\r\n" {break;}
                if let Some(val)=line.to_lowercase().strip_prefix("content-length:"){
                    size=val.trim().parse().unwrap();
                }
            }
            let mut bytes=vec![0;size];
            request.read_exact(&mut bytes).await.unwrap();
            let msg:V=serde_json::from_slice(&bytes).unwrap();
            let input:V=serde_json::from_str(s(&msg["messages"][1],"content")).unwrap();
            assert_eq!(s(&input,"text"),"这次添加双向链接后，查找用时减少了两分钟。");
            assert_eq!(s(&input,"title"),"笔记");
            assert_eq!(input["offset"],"笔记\n".len());
            assert_eq!(input["candidates"].is_array(),review);
            assert_eq!(msg["chat_template_kwargs"]["enable_thinking"],true);
            assert_eq!(msg["reasoning_effort"],"xhigh");
            assert_eq!(msg["thinking"]["type"],"enabled");
            assert_eq!(msg["response_format"]["type"],"json_object");
            let result=if !review {
                json!({"points":[{"proposition":"这种方法总能提高效率。","resultQuote":"查找用时减少了两分钟"}]})
            } else {
                assert_eq!(input["candidates"][0]["proposition"],"这种方法总能提高效率。");
                assert_eq!(input["candidates"][0]["resultQuote"],"查找用时减少了两分钟");
                json!({"summary":"本次查找用时缩短了两分钟。",
                "terms":[{"label":"双向链接","description":"笔记间相互指向的链接。"},
                    {"label":"未提到的词","description":"不是原文的词。"}],
                "points":[{"body":"查找总能加快。","excerpt":"这次添加双向链接后，查找用时减少了两分钟。","kind":"report",
                    "resultQuote":"查找用时减少了两分钟","verdict":"insufficient",
                    "proposition":"双向链接总能缩短查找时间。"},
                    {"body":"本次使用双向链接后，查找用时缩短了两分钟。","excerpt":"这次添加双向链接后，查找用时减少了两分钟。","kind":"report",
                    "resultQuote":"查找用时减少了两分钟","verdict":"supported",
                    "facets":["note retrieval","bidirectional links","search time"],
                    "proposition":"本次使用双向链接后，查找用时减少了两分钟。"}]})};
            let reply=json!({"usage":{"total_tokens":122},"choices":[{"message":{"content":result.to_string()},"finish_reason":"stop"}]}).to_string();
            request.get_mut().write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",reply.len()).as_bytes()).await.unwrap();
          }
        };
        let (_,dispatched)=tokio::time::timeout(std::time::Duration::from_secs(10),async{
            tokio::join!(endpoint,step_with_posts(&pool,&demo,Some(&posts)))
        }).await.unwrap();
        assert!(dispatched.unwrap());
        let read=|| async {
            symbia_postgres::query_with_analysis(&pool,"/items/post",&Default::default(),true).await.unwrap()
        };
        let detail=read().await;
        assert_eq!(detail["reading"]["status"],"done");
        assert_eq!(detail["reading"]["model"],"post-test");
        assert_eq!(sqlx::query_scalar::<_,i64>("SELECT count(*) FROM claims c
            JOIN usage_ledger l ON l.id=c.inference_debit JOIN graph_jobs j ON j.debit=l.id
            WHERE j.source_ref=c.source_ref AND l.model='post-test' AND l.run_status='succeeded'")
            .fetch_one(&pool).await.unwrap(),1);
        assert_eq!(detail["reading"]["summary"],"本次查找用时缩短了两分钟。");
        assert_eq!(array(&detail["graph"]["claims"]).len(),1);
        assert_eq!(detail["graph"]["claims"][0]["proposition"],"本次使用双向链接后，查找用时减少了两分钟。");
        assert_eq!(detail["reading"]["terms"][0]["label"],"双向链接");
        assert_eq!(array(&detail["reading"]["terms"]).len(),1);
        assert_eq!(array(&detail["graph"]["concepts"]).len(),1);
        assert_eq!(detail["graph"]["concepts"][0]["description"],"笔记间相互指向的链接。");
        assert_eq!(posts.info(&pool).await.unwrap()["spent"],244);
        assert_eq!(sqlx::query_scalar::<_, i64>("SELECT count(*) FROM graph_jobs j
            JOIN usage_ledger u ON u.event=j.id WHERE j.result='reviewed_v5'
            AND u.run_status='succeeded' AND u.status='charged'").fetch_one(&pool).await.unwrap(),2);
        // Turning off real calls cannot replace a pending live link with demo data.
        assert!(!step(&pool,&demo).await.unwrap());
        sqlx::raw_sql("
            UPDATE items SET version=2,body='新正文' WHERE id='post';
            INSERT INTO revisions(item,version,title,body,status,actor)
            SELECT id,version,title,body,status,author FROM items WHERE id='post';
        ").execute(&pool).await.unwrap();
        let changed=read().await;
        assert_eq!(changed["reading"]["status"],"pending");
        assert_eq!(changed["reading"]["summary"],"");
        assert_eq!(changed["graph"]["claims"],json!([]));
    }).await
}
