use super::*;
mod support {
    include!("../../../postgres/tests/support/mod.rs");
}

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn stopping_dispatch_preserves_following_jobs_for_next_worker() {
    support::isolated(|pool| async move {
        symbia_postgres::migrate(&pool).await.unwrap();
        symbia_postgres::seed(&pool,true).await.unwrap();
        let origin="http://127.0.0.1:3000";
        let site=Site{release:None,local_search:None,local_analysis:None,local_discussion:None,
            auth:Auth::new(pool.clone(),origin,true).unwrap(),pool:pool.clone(),
            origin:origin.to_owned(),demo:true,readonly:false,personal:Mode::Off,
            budget:official::Budget::load(true).unwrap(),wake:Wake::default(),
            probes:Default::default(),rates:Default::default(),trusted_proxy:false
        };
        async fn post(pool:&sqlx::PgPool,id:&str){
            sqlx::query("INSERT INTO items(id,title,body,author,status) VALUES($1,'Measurement','Changed a parameter','bob','published')").bind(id).execute(pool).await.unwrap();
            sqlx::query("INSERT INTO revisions(item,version,title,body,status,actor) SELECT id,version,title,body,status,author FROM items WHERE id=$1").bind(id).execute(pool).await.unwrap();
        }
        post(&pool,"first").await;
        let jobs=Jobs::start(&site,Mode::Resident,Mode::Off);
        tokio::time::timeout(Duration::from_secs(20),async {
            loop {
                if sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT FROM live_claims)").fetch_one(&pool).await.unwrap(){break;}
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }).await.unwrap();
        jobs.signal().send_replace(true);
        tokio::time::timeout(Duration::from_secs(10),jobs.stop()).await.unwrap();
        post(&pool,"next").await;
        site.wake.both();
        let pending="SELECT EXISTS(SELECT FROM graph_jobs j JOIN source_refs s ON s.id=j.source_ref WHERE s.item='next' AND j.status='pending' AND j.attempts=0)";
        assert!(sqlx::query_scalar::<_,bool>(pending).fetch_one(&pool).await.unwrap());
        once(&site).await.unwrap();
        let count:i64=sqlx::query_scalar("SELECT count(DISTINCT source_ref) FROM live_claims").fetch_one(&pool).await.unwrap();
        assert_eq!(count,2);
    }).await
}
