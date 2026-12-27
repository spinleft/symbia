use serde_json::{Value, json};
use sqlx::PgPool;
use std::collections::HashMap;
use symbia_postgres::{migrate, query, query_with_analysis, seed};
mod support;

async fn read(pool: &PgPool) -> Value {
    query_with_analysis(pool, "/items/article", &HashMap::new(), true)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL *_test database (TEST_DATABASE_URL)"]
async fn reading_tracks_only_completed_current_article_sources() {
    support::isolated(|pool| async move {
        migrate(&pool).await.unwrap();
        seed(&pool, true).await.unwrap();
        sqlx::raw_sql(r#"
            INSERT INTO items(id,title,body,author) VALUES
               ('article','Title','Measuring flow','alice'),
               ('peer','Peer','Independent test','bob'),
               ('example','Demo','Sample','carol');
            INSERT INTO revisions(item,version,title,body,status,actor)
                SELECT id,version,title,body,status,author FROM items;
            INSERT INTO comments(id,item,author,body) VALUES ('reply','article','bob','Unrelated comment');
        "#).execute(&pool).await.unwrap();
        let plain = query(&pool,"/items/article",&HashMap::new()).await.unwrap();
        assert!(plain.get("reading").is_none());
        assert_eq!(read(&pool).await["reading"]["status"],"pending");

        sqlx::raw_sql(r#"
            UPDATE graph_jobs SET strategy=2, status='running';
            INSERT INTO claims(id,source_ref,generation,body,excerpt,kind)
                SELECT source_id,id,generation,body,CASE WHEN kind='item' THEN split_part(body,E'\n',2)
                    ELSE body END,'method' FROM source_refs;
            INSERT INTO search_fragments(claim,source_ref,generation,position,strategy,features)
                SELECT c.id,c.source_ref,c.generation,0,2,'{"proposition":"The claim."}' FROM claims c;
            INSERT INTO concepts(id,name,description) VALUES ('flow','flow','A rate.');
            INSERT INTO mentions(claim,concept,label) VALUES ('article','flow','flow');
            INSERT INTO relations(left_claim,right_claim,kind,reason)
                VALUES ('article','peer','supports','Tested independently'),
                       ('article','example','transfer','Unverified source'),
                       ('reply','peer','related','From comment');
        "#).execute(&pool).await.unwrap();
        let loading=read(&pool).await;
        assert_eq!(loading["reading"]["status"],"running");
        assert_eq!(loading["graph"]["claims"],json!([]));
        let browse = || symbia_postgres::graph::browse(&pool, "", 0, true);
        assert_eq!(browse().await.unwrap()["claims"],json!([]));

        sqlx::raw_sql(r#"
            INSERT INTO usage_ledger(id,event,unit,token_amount,token_reserved,provider,model,run_status,status)
                SELECT 'run-'||j.id,j.id,'tokens',9,100,
                    CASE WHEN s.item='example' THEN 'demo' ELSE 'gateway' END,
                    'fixture-model','succeeded','charged'
                FROM graph_jobs j JOIN source_refs s ON s.id=j.source_ref;
            UPDATE graph_jobs SET status='done', debit='run-'||id;
            INSERT INTO progress_revisions(item,version,item_version,event,summary,conditions,question,sources)
                SELECT s.item,CASE WHEN s.kind='item' THEN 1 ELSE 2 END,1,j.id,
                    CASE WHEN s.kind='item' THEN 'Summary of this article.' ELSE 'Comment analysis' END,'','',
                    jsonb_build_array(jsonb_build_object('sourceRef',s.id,'generation',s.generation,
                        'id',s.source_id,'version',s.version,'kind',s.kind,
                        'terms',jsonb_build_array(jsonb_build_object('label','Measuring','description','Determining a quantity.'))))
                FROM source_refs s JOIN graph_jobs j ON j.source_ref=s.id;
            INSERT INTO graph_jobs(source_ref,generation,stage,claim,strategy)
                SELECT source_ref,generation,'first',id,2 FROM claims WHERE id='article';
        "#).execute(&pool).await.unwrap();
        let article=read(&pool).await;
        assert_eq!(article["reading"],json!({
            "summary":"Summary of this article.", "status":"done",
            "model":"fixture-model","relatedPending":true,
            "terms":[{"label":"Measuring","description":"Determining a quantity."}]
        }));
        let graph=&article["graph"];
        assert_eq!(graph["claims"].as_array().unwrap().len(),1);
        assert_eq!(graph["claims"][0]["proposition"],"The claim.");
        let list = browse().await.unwrap();
        assert_eq!(list["claims"].as_array().unwrap().len(),2);
        assert!(list["claims"].as_array().unwrap().contains(&graph["claims"][0]));
        assert!(list["claims"].as_array().unwrap().iter().any(|c| c["item"]=="peer"));
        assert_eq!(graph["concepts"][0]["description"],"A rate.");
        assert_eq!(graph["relations"].as_array().unwrap().len(),1);
        assert_eq!(graph["relations"][0]["rightItem"],"peer");
        assert_eq!(graph["relations"][0]["leftPoint"],"The claim.");
        assert_eq!(graph["relations"][0]["leftExcerpt"],graph["claims"][0]["excerpt"]);
        assert!(graph["relations"][0]["rightExcerpt"].is_string());
        assert_eq!(article["related"].as_array().unwrap().len(),1);
        assert_eq!(article["related"][0]["author"],"bob");

        sqlx::raw_sql(r#"
            UPDATE progress_revisions SET invalidated=true WHERE item='article' AND version=1;
            UPDATE graph_jobs SET status='no_candidate' WHERE stage='first';
        "#).execute(&pool).await.unwrap();
        let invalid = read(&pool).await;
        assert_eq!(invalid["reading"]["summary"],"");
        assert_eq!(invalid["reading"]["terms"],json!([]));
        assert_eq!(invalid["reading"]["relatedPending"],false);
        sqlx::raw_sql(r#"
            UPDATE items SET version=2,body='New version' WHERE id='article';
            INSERT INTO revisions(item,version,title,body,status,actor)
                SELECT id,version,title,body,status,author FROM items WHERE id='article';
        "#).execute(&pool).await.unwrap();
        let changed=read(&pool).await;
        assert_eq!(changed["reading"]["status"],"pending");
        assert_eq!(changed["reading"]["summary"],"");
        assert_eq!(changed["reading"]["terms"],json!([]));
        assert_eq!(changed["graph"]["claims"],json!([]));
        sqlx::raw_sql(r#"
            UPDATE graph_jobs SET status='failed',strategy=2 WHERE status='pending';
        "#).execute(&pool).await.unwrap();
        assert_eq!(read(&pool).await["reading"]["status"],"failed");
    }).await;
}
