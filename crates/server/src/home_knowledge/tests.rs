use super::*;

mod support {
    include!("../../../postgres/tests/support/mod.rs");
}

fn keys_for(rows: &[Value], ids: &[&str]) -> Vec<String> {
    ids.iter()
        .map(|id| {
            let row = rows.iter().find(|r| r["id"] == *id).unwrap();
            raw(row, "fingerprint").to_owned()
        })
        .collect()
}

#[test]
fn sources_are_current_attributed_and_scoped_to_the_reader() {
    let data = json!({
        "items":[
            {"id":"mine","version":3,"author":"alice","body":"Original"},
            {"id":"saved","version":1,"author":"bob","bookmarked":true,"body":"Saved post"},
            {"id":"other","version":1,"author":"bob","bookmarked":false,"body":"Other post"}
        ],
        "claims":[
            {"id":"past","item":"mine","author":"alice","sourceVersion":2,"excerpt":"Old","proposition":"Old version."},
            {"id":"wrong","item":"saved","author":"alice","sourceVersion":1,"excerpt":"Saved","proposition":"False attribution."},
            {"id":"question","item":"saved","author":"bob","sourceVersion":1,"excerpt":"Saved","proposition":"Is this true?"},
            {"id":"excluded","item":"other","author":"bob","sourceVersion":1,"excerpt":"Other","proposition":"An unrelated post."},
            {"id":"fixed","item":"mine","author":"alice","sourceVersion":3,"version":1,"excerpt":"Original",
             "body":"My corrected statement.","corrected":true,"proposition":"Outdated interpretation."}
        ],
        "experiences":[
            {"id":"private","owner":"alice","summary":"My trial","conditions":"Indoors","outcome":"partial",
             "details":{"steps":[{"action":"Tried","observation":"Measured"},{"action":"Plan only"}],
                        "limitations":["One test"]}},
            {"id":"unknown","owner":"alice","outcome":"unverified","summary":"No result"},
            {"id":"hidden","owner":"bob","outcome":"success","summary":"Another user"}
        ]
    });
    let rows = sources(&data, "alice");
    assert_eq!(rows.len(), 5);
    let keys = keys_for(&rows, &["private", "saved", "fixed", "mine", "unknown"]);
    let selected = select(rows.clone(), &keys).unwrap();
    assert_eq!(selected[0]["index"], 1);
    assert_eq!(selected[0]["text"], "My trial\nTried\nMeasured");
    assert_eq!(selected[0]["conditions"], "Indoors\nOne test");
    assert_eq!(selected[1]["source"], "item");
    assert_eq!(selected[2]["proposition"], "My corrected statement.");
    // A later public extraction cannot invalidate personal evidence that
    // referred directly to the same version of the original post.
    assert_eq!(selected[3]["source"], "item");
    assert_eq!(selected[3]["text"], "Original");
    assert_eq!(selected[4]["conditions"], "outcome=unverified");
    for malformed in [vec!["saved".to_owned()], vec![keys[0].clone(); 2]] {
        assert_eq!(select(rows.clone(), &malformed).unwrap_err().status, 409);
    }
    // Even the exact same public passage has a different key for its author.
    assert_eq!(
        select(sources(&data, "bob"), &keys[1..2])
            .unwrap_err()
            .status,
        409
    );
    let mut changed = data;
    changed["items"][1]["version"] = json!(2);
    assert_eq!(
        select(sources(&changed, "alice"), &keys[1..2])
            .unwrap_err()
            .status,
        409
    );
}

#[test]
fn quoted_questions_do_not_invalidate_a_claim_or_an_author_correction() {
    let statement = "《为什么？》第二版删去了两张插图。";
    let mut data = json!({
        "items":[{"id":"post","author":"alice","version":1,"body":statement}],
        "claims":[{"id":"p","item":"post","author":"alice","sourceVersion":1,"excerpt":statement,
            "proposition":statement}]
    });
    let claims = |data: &Value| {
        sources(data, "alice")
            .into_iter()
            .filter(|row| row["source"] == "claim")
            .map(|row| row["proposition"].clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(claims(&data), vec![json!(statement)]);
    let correction = "新版的 “Why?” 一章删去了一张图。";
    data["claims"][0]["corrected"] = json!(true);
    data["claims"][0]["body"] = json!(correction);
    assert_eq!(claims(&data), vec![json!(correction)]);
    data["claims"][0]["body"] = json!("新版删去了几张图？ ");
    assert!(claims(&data).is_empty());
}

#[test]
fn client_cannot_submit_source_text_and_citations_use_only_selected_ids() {
    let request = json!({"enabled":true,"confirmed":true,"connectionId":"c","model":"m"});
    assert!(serde_json::from_value::<RequestBody>(request.clone()).is_ok());
    for (key, value) in [
        ("owner", json!("bob")),
        ("sources", json!(["key"])),
        ("sources", json!([{"id":"x","text":"fake"}])),
    ] {
        let mut invalid = request.clone();
        invalid[key] = value;
        assert!(serde_json::from_value::<RequestBody>(invalid).is_err());
    }
    let inputs = [json!({"id":"actual","source":"claim","item":"post","fingerprint":"key"})];
    let group = |index| json!({"evidence":[{"index":index,"id":"fake","source":"item","item":"other","fingerprint":"fake"}]});
    for index in [0, 2] {
        assert!(attach(group(index), &inputs).is_err());
    }
    assert_eq!(attach(group(1), &inputs).unwrap()["evidence"][0], inputs[0]);
}

#[test]
fn overlapping_quotes_share_one_original_without_exposing_the_uncited_context() {
    let mut data = json!({"items":[{"id":"post","author":"alice","version":1,
        "body":"记录开始。第二次测量减少了两秒。个人备注。第三次结果不变。结束。"}]});
    let rows = sources(&data, "alice");
    let groups: Vec<_> = [
        "减少了两秒。",
        "第三次结果不变。",
        "第二次测量减少了",
        "减少了两秒。",
    ]
    .into_iter()
    .map(|quote| {
        attach(
            json!({"statement":quote,"evidence":[{"index":1,"stance":"support","excerpt":quote}]}),
            &rows,
        )
        .unwrap()
    })
    .collect();
    data["groups"] = json!(groups);
    project(&mut data, "alice");
    assert_eq!(
        data["items"][0]["body"],
        "第二次测量减少了两秒。\n…\n第三次结果不变。"
    );
    assert!(data["items"][0]["bodyTruncated"].as_bool().unwrap());
    assert!(!data.to_string().contains("个人备注"));
}

async fn read(pool: &PgPool, owner: &str, library: bool) -> Value {
    let mut data: Value = sqlx::query_scalar(home_insights::INSIGHTS)
        .bind(owner)
        .bind(library)
        .fetch_one(pool)
        .await
        .unwrap();
    if library {
        let rows = sources(&data, owner);
        project(&mut data, owner);
        assert!(data["knowledge"].get("sources").is_none());
        // Test-only snapshot of the inputs available to a worker, before
        // the browser projection removes uncited passages and source keys.
        data["knowledge"]["sources"] = json!(rows);
    }
    data
}

pub(super) async fn receipt(pool: &PgPool, job: &str, provider: &str) {
    sqlx::query("WITH paid AS (
        INSERT INTO usage_ledger(id,event,payer,connection_id,purpose,automation_rule,status,provider,model,run_status)
        SELECT gen_random_uuid()::text,gen_random_uuid()::text,j.owner,r.connection_id,'automation',r.revision,
            'charged',$2,r.model,'succeeded'
        FROM knowledge_jobs j JOIN knowledge_rules r ON r.revision=j.rule_revision AND j.owner=r.owner
        WHERE j.id=$1 RETURNING id)
        UPDATE knowledge_jobs j SET debit=paid.id FROM paid WHERE j.id=$1")
        .bind(job).bind(provider).execute(pool).await.unwrap();
}

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn incremental_evidence_keeps_its_own_receipt_and_fails_closed_on_mismatch() {
    support::isolated(|pool| async move {
        symbia_postgres::migrate(&pool).await.unwrap();
        symbia_postgres::seed(&pool,true).await.unwrap();
        sqlx::raw_sql(
            "INSERT INTO items(id,title,body,author) VALUES
              ('start','Trial A','The lamp stayed lit.','alice'),
              ('later','Trial B','The lamp went out.','alice');
             INSERT INTO knowledge_rules(owner,connection_id,model,grant_version,policy_revision)
              SELECT id,'custom','first-model','one',model_policy_revision FROM users WHERE id='alice';"
        ).execute(&pool).await.unwrap();
        let snapshot=read(&pool,"alice",true).await;
        let rows=array(&snapshot["knowledge"],"sources");
        let keys=keys_for(rows,&["start","later"]);
        let group=|stance,quote:&str|json!({"groups":[{"statement":"The lamp stays lit.","conditions":"Cold",
            "mode":"demo","provider":"forged","model":"fabricated",
            "evidence":[{"index":1,"stance":stance,"excerpt":quote,"resultQuote":quote,
                "reason":"Observed behavior.","provider":"forged"}]}]});
        let trial=select(rows.to_vec(),&keys[..1]).unwrap();
        // A live run can independently reach the same conclusion as an
        // old demo without overwriting it or importing its evidence.
        let simulated=lease(&pool,"alice","post","start",1).await;
        persist(&pool,&simulated,"alice",&trial,&keys[..1],group("support","stayed lit")).await.unwrap();
        let job=lease(&pool,"alice","post","start",1).await;
        receipt(&pool,&job,"custom").await;
        persist(&pool,&job,"alice",&trial,&keys[..1],group("support","stayed lit")).await.unwrap();
        sqlx::raw_sql("DELETE FROM knowledge_rules WHERE owner='alice';
            INSERT INTO knowledge_rules(owner,connection_id,model,grant_version,policy_revision)
              SELECT id,'custom','next-model','two',model_policy_revision FROM users WHERE id='alice';"
        ).execute(&pool).await.unwrap();
        let later=select(rows.to_vec(),&keys[1..]).unwrap();
        let job=lease(&pool,"alice","post","later",1).await;
        receipt(&pool,&job,"custom").await;
        sqlx::query("UPDATE usage_ledger SET status='uncertain' WHERE id=(SELECT debit FROM knowledge_jobs WHERE id=$1)")
            .bind(&job).execute(&pool).await.unwrap();
        persist(&pool,&job,"alice",&later,&keys[1..],group("refute","went out")).await.unwrap();
        sqlx::query("DELETE FROM knowledge_rules WHERE owner='alice'").execute(&pool).await.unwrap();
        let current=read(&pool,"alice",true).await;
        let groups=array(&current["knowledge"],"groups");
        assert_eq!(groups.len(),2);
        let latest=groups.iter().find(|g|g["mode"]=="live").unwrap();
        let demo=groups.iter().find(|g|g["mode"]=="demo").unwrap();
        assert_eq!(array(demo,"evidence").len(),1);
        assert_eq!(latest["mode"],"live");
        assert_eq!(latest["model"],"next-model");
        assert_eq!(latest["billing"],"uncertain");
        let evidence=array(latest,"evidence");
        assert_eq!(evidence.len(),2);
        assert!(evidence.iter().any(|e|e["model"]=="first-model" && e["stance"]=="support"));
        assert!(evidence.iter().any(|e|e["model"]=="next-model" && e["stance"]=="refute"));
        assert!(!latest.to_string().contains("receipt"));
        assert!(!latest.to_string().contains("forged"));
        let original:Value=sqlx::query_scalar("SELECT payload FROM personal_knowledge WHERE key=$1")
            .bind(group_key(latest,true)).fetch_one(&pool).await.unwrap();
        for (key,bad) in [("id","start"),("excerpt","never observed"),("resultQuote","outside"),("receipt","other")] {
            let mut payload=original.clone();
            payload["evidence"][0][key]=json!(bad);
            sqlx::query("UPDATE personal_knowledge SET payload=$1 WHERE key=$2")
                .bind(payload).bind(group_key(latest,true)).execute(&pool).await.unwrap();
            assert_eq!(read(&pool,"alice",true).await["knowledge"]["groups"],json!([demo]),"{key}");
        }
    }).await
}

async fn lease(pool: &PgPool, owner: &str, kind: &str, target: &str, version: i32) -> String {
    let id: String = sqlx::query_scalar(
        "INSERT INTO knowledge_jobs(owner,rule_revision,kind,target,version,status,lease_until)
         SELECT owner,revision,$2,$3,$4,'running',clock_timestamp()+interval '1 minute'
         FROM knowledge_rules WHERE owner=$1
         ON CONFLICT (owner,rule_revision,kind,target,version) DO UPDATE
         SET status='running',lease_until=excluded.lease_until,finished_at=NULL RETURNING id",
    )
    .bind(owner)
    .bind(kind)
    .bind(target)
    .bind(version)
    .fetch_one(pool)
    .await
    .unwrap();
    receipt(pool, &id, "demo").await;
    id
}

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn older_propositions_keep_their_support_when_a_later_observation_refutes_them() {
    support::isolated(|pool| async move {
        symbia_postgres::migrate(&pool).await.unwrap();
        symbia_postgres::seed(&pool, true).await.unwrap();
        sqlx::raw_sql(
            "INSERT INTO items(id,title,body,author,created_at)
             SELECT 'saved'||n,'Record','Repeated measurement. Uncited context.','bob',
                    now()-n*interval '1 day' FROM generate_series(1,260) n;
             INSERT INTO marks SELECT 'alice','bookmark',id FROM items;
             INSERT INTO knowledge_rules(owner,connection_id,model,grant_version,policy_revision)
                SELECT id,'demo','model','grant',model_policy_revision FROM users WHERE id='alice';
             INSERT INTO items(id,title,body,author) VALUES ('new','New','Opposite result.','alice');",
        )
        .execute(&pool)
        .await
        .unwrap();

        let history: Vec<_> = (1..=260)
            .map(|n| {
                // Two statements cite overlapping passages of the same old
                // article. The uncited article no longer fits the recent feed.
                let id = format!("saved{}", if n == 259 { 260 } else { n });
                let quote = if n == 259 { "measurement." } else { "Repeated measurement." };
                let passage = json!({"items":[{"id":id,"title":"Record","author":"bob",
                    "bookmarked":true,"version":1,"bodyTruncated":false,
                    "body":"Repeated measurement. Uncited context."}]});
                let group = attach(json!({"statement":format!("Result {n}."),"conditions":"",
                    "evidence":[{"index":1,"stance":"support","excerpt":quote}]}),
                    &sources(&passage,"alice")).unwrap();
                json!({"key":group_key(&group,false),"payload":group})
            })
            .collect();
        sqlx::query(
            "INSERT INTO personal_knowledge(owner,key,payload,updated_at)
             SELECT 'alice',g->>'key',g->'payload',now()-n*interval '1 minute'
             FROM jsonb_array_elements($1) WITH ORDINALITY AS v(g,n)",
        )
        .bind(json!(history))
        .execute(&pool)
        .await
        .unwrap();

        let job = lease(&pool, "alice", "post", "new", 1).await;
        let before = read(&pool, "alice", true).await;
        assert_eq!(array(&before["knowledge"],"groups").len(),260);
        let items = array(&before,"items");
        assert_eq!(items.len(),260);
        assert!(items.iter().all(|i| i["id"]!="saved259"));
        let oldest = items.iter().find(|i| i["id"]=="saved260").unwrap();
        assert_eq!(oldest["body"],"Repeated measurement.");
        assert_eq!(oldest["bodyTruncated"],true);
        let rows = array(&before["knowledge"],"sources").to_vec();
        let keys = keys_for(&rows,&["new"]);
        let inputs = select(rows,&keys).unwrap();
        let reply = json!({"groups":[{"statement":"Result 260.","conditions":"",
            "evidence":[{"index":1,"stance":"refute","excerpt":"Opposite result."}]}]});
        persist(&pool,&job,"alice",&inputs,&keys,reply).await.unwrap();
        let after = read(&pool,"alice",true).await;
        let groups = array(&after["knowledge"],"groups");
        assert_eq!(groups.len(),260);
        assert_eq!(groups[0]["statement"],"Result 260.");
        let evidence = array(&groups[0],"evidence");
        assert_eq!(evidence.len(),2);
        assert!(evidence.iter().any(|e| e["id"]=="saved260" && e["stance"]=="support"));
        assert!(evidence.iter().any(|e| e["id"]=="new" && e["stance"]=="refute"));

        sqlx::query("DELETE FROM marks WHERE owner='alice' AND target='saved260'")
            .execute(&pool).await.unwrap();
        let removed = read(&pool,"alice",true).await;
        assert_eq!(array(&removed["knowledge"],"groups").len(),258);
    }).await;
}

#[tokio::test]
#[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
async fn private_groups_reload_only_for_their_owner_and_require_live_sources_on_save() {
    support::isolated(|pool| async move {
        symbia_postgres::migrate(&pool).await.unwrap();
        symbia_postgres::seed(&pool,true).await.unwrap();
        sqlx::raw_sql(r#"
            INSERT INTO items(id,title,body,author)
            VALUES ('mine','My post','My passage','alice'),('book','Public','Saved passage','bob');
            INSERT INTO revisions(item,version,title,body,status,actor)
                SELECT id,version,title,body,status,author FROM items;
            INSERT INTO marks VALUES ('alice','bookmark','book');
            INSERT INTO claims(id,source_ref,generation,body,excerpt,kind)
                SELECT 'point',id,generation,'Saved claim','Saved passage','observation'
                FROM source_refs WHERE kind='item' AND item='book';
            INSERT INTO search_fragments(claim,source_ref,generation,position,strategy,features)
                SELECT id,source_ref,generation,0,1,'{"proposition":"A public claim."}'::jsonb FROM claims;
            INSERT INTO experiences(id,owner,title,summary,conditions,outcome,origin,fingerprint)
                VALUES ('note','alice','My note','Private evidence','Daytime','success','manual','1');
            INSERT INTO knowledge_rules(owner,connection_id,model,grant_version,policy_revision)
                SELECT id,'demo','model','grant',model_policy_revision FROM users WHERE id IN ('alice','bob');
        "#).execute(&pool).await.unwrap();

        let snapshot = read(&pool,"alice",true).await;
        assert_eq!(snapshot["experiences"],json!([]));
        assert!(array(&snapshot,"items").iter().all(|item| item["body"].is_null()));
        let rows = array(&snapshot["knowledge"],"sources").to_vec();
        let keys = keys_for(&rows,&["point","note","mine"]);
        let inputs = select(rows,&keys).unwrap();
        let result = json!({"groups":[
            {"statement":"A private conclusion.","conditions":"Daytime","evidence":[
                {"index":1,"stance":"support","excerpt":"Saved passage"},
                {"index":2,"stance":"refute","excerpt":"Private evidence"}]},
            {"statement":"An independent observation.","conditions":"","evidence":[
                {"index":3,"stance":"support","excerpt":"My passage"}]}
        ]});
        let job = lease(&pool,"alice","post","mine",1).await;
        persist(&pool,&job,"alice",&inputs,&keys,result.clone()).await.unwrap();
        // Successful delivery is terminal, even if the same result is retried.
        assert_eq!(persist(&pool,&job,"alice",&inputs,&keys,result.clone()).await.unwrap_err().status,409);
        let library = read(&pool,"alice",true).await;
        let groups = array(&library["knowledge"],"groups");
        assert_eq!(groups.len(),2);
        let merged = groups.iter().find(|g| g["statement"]=="A private conclusion.").unwrap();
        assert_eq!(merged["evidence"][0]["source"],"claim");
        assert_eq!(merged["evidence"][0]["item"],"book");
        assert_eq!(merged["evidence"][1]["id"],"note");
        assert!(merged["evidence"][1].get("index").is_none());
        assert!(merged["evidence"][1].get("fingerprint").is_none());
        assert_eq!(library["experiences"][0]["id"],"note");
        // Re-running with just the bookmarked claim must retain the counterexample.
        let subset=json!({"groups":[{"statement":"A private conclusion.","conditions":"Daytime",
            "evidence":[{"index":1,"stance":"support","excerpt":"Saved passage"}]}]});
        let job = lease(&pool,"alice","bookmark","book",1).await;
        persist(&pool,&job,"alice",&inputs[..1],&keys[..1],subset).await.unwrap();
        let again = read(&pool,"alice",true).await;
        let retained = array(&again["knowledge"],"groups").iter()
            .find(|g| g["statement"]=="A private conclusion.").unwrap();
        assert_eq!(retained["evidence"],merged["evidence"]);

        // A new passage can challenge a catalogued proposition even when
        // its supporting passage was not among the model's inputs.
        let mut counter=inputs[2].clone();
        counter["index"]=json!(1);
        counter["catalog"]=json!([{"statement":"A private conclusion.","conditions":"Daytime"}]);
        let counter=[counter];
        let job=lease(&pool,"alice","post","mine",1).await;
        let challenge=|scope| json!({"groups":[{"statement":"A private conclusion.","conditions":scope,
            "evidence":[{"index":1,"stance":"refute","excerpt":"My passage"}]}]});
        assert_eq!(persist(&pool,&job,"alice",&counter,&keys[2..],challenge("Night")).await.unwrap_err().status,409);
        persist(&pool,&job,"alice",&counter,&keys[2..],challenge("Daytime")).await.unwrap();
        let updated=read(&pool,"alice",true).await;
        let entries=array(&updated["knowledge"]["groups"][0],"evidence");
        assert_eq!(entries.iter().filter(|e|e["stance"]=="support").count(),1);
        assert_eq!(entries.iter().filter(|e|e["stance"]=="refute").count(),2);

        // The recommendation snapshot must reconstruct all three sources
        // (claim, private experience and post) exactly as the worker did.
        sqlx::query("INSERT INTO items(id,title,body,author)
                     VALUES ('candidate','Daytime conclusion','A comparison','carol')")
            .execute(&pool).await.unwrap();
        assert_eq!(crate::recommendations::for_member(&pool,"alice").await.unwrap(),["candidate"]);

        let other = read(&pool,"bob",true).await;
        assert_eq!(other["knowledge"]["groups"],json!([]));
        assert!(!other.to_string().contains("Private evidence"));
        let job = lease(&pool,"bob","post","book",1).await;
        assert_eq!(persist(&pool,&job,"alice",&inputs,&keys,result.clone()).await.unwrap_err().status,409);
        assert_eq!(persist(&pool,&job,"bob",&inputs,&keys,result.clone()).await.unwrap_err().status,409);
        let discoveries = read(&pool,"alice",false).await;
        for key in ["groups","experiences","claims"] {
            assert_eq!(discoveries[key],json!([]));
        }
        assert!(array(&discoveries,"items").iter().all(|item| item["body"].is_null()));
        assert!(!discoveries.to_string().contains("Private evidence"));

        // Simulate removing a selected source during the model call.
        let job = lease(&pool,"alice","post","mine",1).await;
        sqlx::query("DELETE FROM marks WHERE owner='alice' AND target='book' AND kind='bookmark'")
            .execute(&pool).await.unwrap();
        assert_eq!(persist(&pool,&job,"alice",&inputs,&keys,result.clone()).await.unwrap_err().status,409);
        let after = read(&pool,"alice",true).await;
        assert_eq!(array(&after["knowledge"],"groups").len(),1);
        assert_eq!(after["knowledge"]["groups"][0]["statement"],"An independent observation.");
        assert_eq!(after["experiences"],json!([]));
        assert!(crate::recommendations::for_member(&pool,"alice").await.unwrap().is_empty());

        sqlx::query("UPDATE items SET version=version+1 WHERE id='mine'").execute(&pool).await.unwrap();
        assert_eq!(read(&pool,"alice",true).await["knowledge"]["groups"],json!([]));
        let stale = select(array(&after["knowledge"],"sources").to_vec(),&keys[1..]).unwrap();
        let job = lease(&pool,"alice","post","mine",2).await;
        sqlx::query("UPDATE experiences SET revision=revision+1 WHERE id='note'").execute(&pool).await.unwrap();
        assert_eq!(persist(&pool,&job,"alice",&stale[..1],&keys[1..2],result).await.unwrap_err().status,409);
    }).await;
}
