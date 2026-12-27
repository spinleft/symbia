//! Search public claims before pagination, without leaking withdrawn source text.
#[allow(dead_code)]
mod support;

use serde_json::{Value, json};

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn public_claim_search_respects_graph_visibility_and_pagination() {
    support::isolated(|server| async move {
        let guest = &server.guest;
        guest.html("/home/claims?cursor=-1", 400).await;
        guest.html("/home/claims?q=a&q=b", 400).await;
        guest.html("/home/claims?q=%00", 400).await;
        guest
            .html(&format!("/home/claims?q={}", "x".repeat(241)), 400)
            .await;
        sqlx::raw_sql(
            r#"INSERT INTO items(id,author,title,body) VALUES
                ('notes','alice','读书笔记','原文摘录 50%'),
                ('other','bob','复读','另一个例子');
             INSERT INTO revisions(item,version,title,body,status)
                SELECT id,version,title,body,status FROM items;
             INSERT INTO claims(id,source_ref,generation,body,excerpt,kind,conditions,created_at)
                SELECT 'note-'||n,id,generation,'Model description '||n,'原文摘录 50%','method',
                       CASE WHEN n=1 THEN '冬天' ELSE '夏天' END, now()+n*interval '1 second'
                FROM source_refs,generate_series(1,41) n WHERE item='notes';
             INSERT INTO claims(id,source_ref,generation,body,excerpt,kind)
                SELECT 'reply',id,generation,'不同观点','另一个例子','observation'
                FROM source_refs WHERE item='other';
             INSERT INTO claims(id,source_ref,generation,body,excerpt,kind)
                SELECT 'plan',id,generation,'Reading later','原文摘录','plan'
                FROM source_refs WHERE item='notes';
             INSERT INTO claims(id,source_ref,generation,body,excerpt,kind,created_at)
                SELECT bad.key,s.id,s.generation,'Reading later',bad.quote,'method',now()+interval '1 hour'
                FROM source_refs s CROSS JOIN (VALUES
                   ('empty','原文摘录'),('missing','原文摘录'),('object','原文摘录'),
                   ('serialized','原文摘录'),('array','原文摘录'),
                   ('corrected','原文摘录'),('question','原文摘录'),('forged','未在原文出现'),
                   ('title-only','读书笔记'),('old','原文摘录')
                ) bad(key,quote) WHERE s.item='notes';
             INSERT INTO comments(id,item,author,body) VALUES ('comment','notes','bob','原文摘录');
             INSERT INTO practices(id,author,entry,source) VALUES
                ('practice','alice','{"title":"Reading later"}','test');
             INSERT INTO claims(id,source_ref,generation,body,excerpt,kind)
                SELECT s.source_id,s.id,s.generation,s.body,s.body,'report'
                FROM source_refs s WHERE s.kind IN ('comment','practice');
             INSERT INTO search_fragments(claim,source_ref,generation,position,strategy,features)
                SELECT id,source_ref,CASE WHEN id='old' THEN generation-1 ELSE generation END,
                    row_number() OVER (PARTITION BY source_ref ORDER BY id),1,
                    CASE id
                      WHEN 'empty' THEN '{"proposition":" "}'::jsonb
                      WHEN 'object' THEN '{"proposition":{"title":"Reading later"}}'::jsonb
                      WHEN 'serialized' THEN jsonb_build_object('proposition','{"title":"Reading later"}'::text)
                      WHEN 'array' THEN jsonb_build_object('proposition','["Reading later"]'::text)
                      WHEN 'question' THEN '{"proposition":"Reading later？ "}'::jsonb
                      WHEN 'corrected' THEN '{"proposition":"Reading later","correction":"author"}'::jsonb
                      WHEN 'reply' THEN '{"proposition":"不同观点"}'::jsonb
                      ELSE jsonb_build_object('proposition',CASE WHEN id LIKE 'note-%'
                          THEN 'Reading '||split_part(id,'-',2) ELSE 'Reading later' END)
                    END
                FROM claims WHERE id NOT IN ('missing','practice');
             INSERT INTO relations(id,left_claim,right_claim,kind,reason)
                VALUES ('edge','note-1','reply','conflicts','反例');"#,
        )
        .execute(&server.db)
        .await
        .unwrap();

        let page = |url: String| async move {
            serde_json::from_str::<Value>(&guest.html(&url, 200).await).unwrap()
        };
        let first = page("/home/claims?q=reading".into()).await;
        assert_eq!(first["claims"].as_array().unwrap().len(), 40);
        assert_eq!(first["claims"][0]["proposition"], "Reading 41");
        assert_eq!(first["claims"][0]["body"], "Model description 41");
        assert_eq!(first["nextCursor"], 40);
        let next = page("/home/claims?q=reading&cursor=40".into()).await;
        assert_eq!(next["claims"].as_array().unwrap().len(), 1);
        assert_eq!(next["claims"][0]["id"], "note-1");
        assert_eq!(next["nextCursor"], Value::Null);
        let search = |q: &str| {
            let query: String = url::form_urlencoded::byte_serialize(q.as_bytes()).collect();
            page(format!("/home/claims?q={query}"))
        };
        assert_eq!(search("读书笔记").await["nextCursor"], 40);
        assert_eq!(search("50%").await["nextCursor"], 40);
        assert_eq!(search("Reading later").await["claims"], json!([]));
        assert_eq!(search("Model description").await["claims"], json!([]));
        assert_eq!(search("不同观点").await["claims"][0]["id"], "reply");
        assert_eq!(search("冬天").await["relations"][0]["id"], "edge");
        // Raw sources remain addressable to reviewers outside the list.
        for id in ["missing", "practice", "comment"] {
            let graph = guest.get(&format!("/graph?center={id}")).await;
            assert_eq!(graph["claims"][0]["id"], id);
        }
        sqlx::query("UPDATE items SET status='withdrawn' WHERE id='other'")
            .execute(&server.db)
            .await
            .unwrap();
        let winter = search("冬天").await;
        assert_eq!(winter["claims"][0]["id"], "note-1");
        assert_eq!(winter["relations"], json!([]));
        assert_eq!(search("不同观点").await["claims"], json!([]));
        sqlx::query("UPDATE source_refs SET generation=generation+1 WHERE item='notes'")
            .execute(&server.db)
            .await
            .unwrap();
        assert_eq!(search("").await["claims"], json!([]));
    })
    .await;
}
