use super::*;
use symbia_domain::terms;

// Queue entries have no source content. Serialize each owner's jobs so the
// next synthesis sees the previous result even across multiple server nodes.
async fn claim(pool: &PgPool) -> Result<Option<Value>> {
    let mut tx = pool.begin().await?;
    // A new id invalidates the expired worker's handle. Once a debit exists
    // the request may have reached the provider and must never be replayed.
    sqlx::query(
        "UPDATE knowledge_jobs SET
           id=CASE WHEN debit IS NULL THEN gen_random_uuid()::text ELSE id END,
           status=CASE WHEN debit IS NULL THEN 'pending' ELSE 'uncertain' END,
           finished_at=CASE WHEN debit IS NOT NULL THEN clock_timestamp() END,
           error=CASE WHEN debit IS NOT NULL THEN 'model' END,lease_until=NULL
         WHERE status='running' AND lease_until<=clock_timestamp()",
    )
    .execute(&mut *tx)
    .await?;
    let owner: Option<String> = sqlx::query_scalar(
        "SELECT r.owner FROM knowledge_jobs j JOIN knowledge_rules r ON r.owner=j.owner
         WHERE j.status='pending' AND (r.resume_at IS NULL OR r.resume_at<=now())
           AND NOT EXISTS (
            SELECT FROM knowledge_jobs busy WHERE busy.owner=r.owner AND busy.status='running')
         ORDER BY j.created_at,j.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED",
    )
    .fetch_optional(&mut *tx)
    .await?;
    let job = if let Some(owner) = owner {
        sqlx::query_scalar(
            "UPDATE knowledge_jobs SET status='running',error=NULL,lease_until=clock_timestamp()+interval '3 minutes'
             WHERE id=(SELECT id FROM knowledge_jobs WHERE owner=$1 AND status='pending'
                    ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
               AND NOT EXISTS (SELECT FROM knowledge_jobs WHERE owner=$1 AND status='running')
             RETURNING jsonb_build_object('id',id,'owner',owner,'kind',kind,'target',target,'version',version)")
            .bind(owner).fetch_optional(&mut *tx).await?
    } else {
        None
    };
    tx.commit().await?;
    Ok(job)
}

fn is_target(row: &Value, job: &Value) -> bool {
    if job["kind"] == "experience" {
        return row["source"] == "experience"
            && row["id"] == job["target"]
            && row["revision"] == job["version"];
    }
    let version = if row["source"] == "claim" {
        &row["revision"][0]
    } else {
        &row["revision"]
    };
    row["item"] == job["target"] && *version == job["version"]
}

fn push(batch: &mut Vec<Value>, mut row: Value, fresh: bool) -> bool {
    row["fresh"] = json!(fresh);
    row["index"] = json!(batch.len() + 1);
    batch.push(row);
    if !symbia_personal::knowledge_fits(batch) {
        batch.pop();
        return false;
    }
    true
}

fn batch(data: &Value, job: &Value) -> Result<Vec<Value>> {
    if job["kind"] != "experience" {
        check(
            array(data, "items").iter().any(|item| {
                item["id"] == job["target"]
                    && match raw(job, "kind") {
                        "post" => item["author"] == job["owner"],
                        "bookmark" => item["bookmarked"] == true,
                        _ => false,
                    }
            }),
            409,
            "Post changed",
        )?;
    }
    let rows = sources(data, raw(job, "owner"));
    let originals = originals(&rows);
    let prior_groups: Vec<_> = array(data, "groups")
        .iter()
        .filter(|g| compatible(g, job["mode"] == "live") && grounded(g, &originals))
        .collect();
    let (fresh, history): (Vec<_>, Vec<_>) = rows.into_iter().partition(|row| is_target(row, job));
    check(!fresh.is_empty(), 409, "Source changed")?;
    let has_claims = fresh.iter().any(|r| r["source"] == "claim");
    let mut inputs = Vec::new();
    let mut query = HashSet::new();
    for row in fresh {
        if has_claims && row["source"] == "item" {
            continue;
        }
        for k in ["title", "proposition", "text"] {
            query.extend(terms(raw(&row, k)));
        }
        if !push(&mut inputs, row, true) {
            break;
        }
    }
    check(!inputs.is_empty(), 413, "Source too large")?;

    // Rank candidates locally. Only send the earlier cited passage, never
    // the full history of posts or notes. Text overlap ranks the shortlist,
    // the model decides equivalence and stance under the stated conditions.
    let mut prior: HashMap<_, Vec<_>> = HashMap::new();
    let mut catalog = vec![];
    for group in prior_groups {
        if catalog.len() < 12 {
            catalog.push(json!({"statement":group["statement"],"conditions":group["conditions"]}));
        }
        for e in array(group, "evidence") {
            prior
                .entry(raw(e, "fingerprint"))
                .or_default()
                .push((group, e));
        }
    }
    // Different words can express the same proposition. Give the model a
    // small comparison set even when retrieval finds no shared keywords.
    while !catalog.is_empty() {
        inputs[0]["catalog"] = json!(catalog);
        if symbia_personal::knowledge_fits(&inputs) {
            break;
        }
        inputs[0].as_object_mut().unwrap().remove("catalog");
        catalog.pop();
    }
    let overlap = |s: &str| terms(s).intersection(&query).count();
    let mut ranked = vec![];
    for mut row in history {
        let mut score = overlap(raw(&row, "title")) + overlap(raw(&row, "proposition"));
        if let Some(hints) = prior.get(raw(&row, "fingerprint")) {
            let Some((g, e)) = hints
                .iter()
                .max_by_key(|(g, e)| overlap(raw(g, "statement")) + overlap(raw(e, "excerpt")))
            else {
                continue;
            };
            row["text"] = e["excerpt"].clone();
            row["existing"] = json!([{"statement":g["statement"],"conditions":g["conditions"],"stance":e["stance"]}]);
            score += 2 * overlap(raw(g, "statement"));
        } else if row["source"] != "claim" {
            continue;
        }
        score += overlap(raw(&row, "text"));
        let linked = row["source"] == "claim"
            && array(data, "relations").iter().any(|r| {
                (r["leftClaim"] == row["id"] && r["rightItem"] == job["target"])
                    || (r["rightClaim"] == row["id"] && r["leftItem"] == job["target"])
            });
        if linked {
            score += 100;
        }
        if score > 0 {
            ranked.push((score, row));
        }
    }
    ranked.sort_by_key(|(score, _)| std::cmp::Reverse(*score));
    for (_, row) in ranked.into_iter().take(32) {
        if inputs.len() >= 24 {
            break;
        }
        push(&mut inputs, row, false);
    }
    Ok(inputs)
}

async fn process(site: &Site, job: &Value) -> Result<()> {
    let owner = raw(job, "owner");
    let id = raw(job, "id");
    let data: Value = sqlx::query_scalar(home_insights::INSIGHTS)
        .bind(owner)
        .bind(true)
        .fetch_one(&site.pool)
        .await?;
    let mut scoped = job.clone();
    scoped["mode"] = json!(if site.demo { "demo" } else { "live" });
    let inputs = batch(&data, &scoped)?;
    let keys: Vec<_> = inputs
        .iter()
        .map(|r| raw(r, "fingerprint").to_owned())
        .collect();
    let result =
        symbia_personal::synthesize_knowledge(&site.pool, &site.auth, owner, id, &inputs).await?;
    persist(&site.pool, id, owner, &inputs, &keys, result).await
}

// A large import can outlast the current monthly allowance. Pause only
// before reservation. A submitted request must never be retried on rollover.
async fn pause_for_budget(pool: &PgPool, id: &str) -> Result<bool> {
    let saved = sqlx::query(
        "WITH paused AS (
            UPDATE knowledge_rules r SET resume_at=
                (date_trunc('month',now() AT TIME ZONE 'UTC')+interval '1 month') AT TIME ZONE 'UTC'
            FROM knowledge_jobs j WHERE j.owner=r.owner AND j.id=$1
              AND j.status='running' AND j.debit IS NULL
            RETURNING r.owner
         )
         UPDATE knowledge_jobs SET status='pending',lease_until=NULL,error='budget'
         WHERE id=$1 AND owner IN (SELECT owner FROM paused) AND debit IS NULL AND status='running'")
        .bind(id).execute(pool).await?;
    Ok(saved.rows_affected() == 1)
}

pub(crate) async fn step(site: &Site) -> Result<bool> {
    if site.readonly || site.personal == jobs::Mode::Off {
        return Ok(false);
    }
    let Some(job) = claim(&site.pool).await? else {
        return Ok(false);
    };
    if let Err(err) = process(site, &job).await {
        if err.status == 409
            && err.message.ends_with("budget exhausted")
            && pause_for_budget(&site.pool, raw(&job, "id")).await?
        {
            return Ok(true);
        }
        let code = match err.status {
            _ if err.message.to_lowercase().contains("budget") => "budget",
            403 => "unavailable",
            409 => "changed",
            413 => "oversize",
            _ => "model",
        };
        sqlx::query("UPDATE knowledge_jobs j SET status=CASE WHEN EXISTS(
                SELECT FROM usage_ledger l WHERE l.id=j.debit AND l.status IN ('reserved','uncertain'))
                THEN 'uncertain' ELSE 'failed' END, error=$2,lease_until=NULL,finished_at=clock_timestamp()
            WHERE id=$1 AND status='running'")
            .bind(raw(&job,"id")).bind(code).execute(&site.pool).await?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    mod support {
        include!("../../../postgres/tests/support/mod.rs");
    }

    #[test]
    fn match_existing_meanings_without_uploading_unrelated_private_passages() {
        let job = json!({"kind":"bookmark","target":"book","version":2,"owner":"alice"});
        let mut data = json!({
            "items":[{"id":"book","author":"bob","bookmarked":true,"version":2,
                "title":"重复测量","body":"重复测量时，温度并没有下降。"}],
            "experiences":[
                {"id":"first","owner":"alice","summary":"第一次测量时温度下降了两度。还要再试。","revision":1},
                {"id":"other","owner":"alice","summary":"Secret words from an unrelated experiment.","revision":1},
                {"id":"new","owner":"alice","summary":"没有提取过的私人测量记录。","revision":1}]
        });
        let keys: HashMap<_, _> = sources(&data, "alice")
            .into_iter()
            .map(|r| (raw(&r, "id").to_owned(), r["fingerprint"].clone()))
            .collect();
        data["groups"] = json!([
            {"statement":"温度降低。","conditions":"傍晚","evidence":[
                {"source":"experience","id":"first","fingerprint":keys["first"],"excerpt":"温度下降了两度。","stance":"support"}]},
            {"statement":"Something different.","conditions":"","evidence":[
                {"source":"experience","id":"other","fingerprint":keys["other"],"excerpt":"Secret words","stance":"support"}]},
            {"statement":"Removed.","conditions":"","evidence":[
                {"fingerprint":"gone","excerpt":"not available","stance":"support"}]}
        ]);
        let input = batch(&data, &job).unwrap();
        assert_eq!(input.len(), 2);
        assert_eq!(input[0]["fresh"], true);
        assert_eq!(input[0]["id"], "book");
        assert_eq!(input[0]["index"], 1);
        assert_eq!(input[0]["catalog"].as_array().unwrap().len(), 2);
        assert_eq!(input[1]["text"], "温度下降了两度。");
        assert_eq!(input[1]["fresh"], false);
        assert_eq!(input[1]["existing"][0]["conditions"], "傍晚");
        assert!(!json!(input).to_string().contains("Secret words"));
        data["items"][0]["bookmarked"] = json!(false);
        assert_eq!(batch(&data, &job).unwrap_err().status, 409);
        data["items"][0]["bookmarked"] = json!(true);
        data["items"][0]["version"] = json!(3);
        assert_eq!(batch(&data, &job).unwrap_err().status, 409);
    }

    #[tokio::test]
    #[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
    async fn old_bookmark_is_pinned_and_jobs_do_not_race_or_replay_a_charge() {
        support::isolated(|pool| async move {
            symbia_postgres::migrate(&pool).await.unwrap();
            symbia_postgres::seed(&pool,true).await.unwrap();
            sqlx::raw_sql(r#"
                INSERT INTO items(id,title,body,author,created_at)
                SELECT 'saved'||n,'Saved post','An older result.','bob',now()-n*interval '1 day'
                FROM generate_series(1,81) n;
                INSERT INTO marks SELECT 'alice','bookmark','saved'||n FROM generate_series(1,80) n;
                INSERT INTO knowledge_rules(owner,connection_id,model,grant_version,policy_revision)
                  SELECT id,'demo','model','grant',model_policy_revision FROM users WHERE id='alice';
                INSERT INTO marks VALUES ('alice','bookmark','saved81');
                INSERT INTO items(id,title,body,author) VALUES ('later','Later','Later result.','alice');
            "#).execute(&pool).await.unwrap();
            let (a,b)=tokio::join!(claim(&pool),claim(&pool));
            let (a,b)=(a.unwrap(),b.unwrap());
            assert!(a.is_none() ^ b.is_none());
            let first = a.or(b).unwrap();
            assert_eq!(first["target"],"saved81");
            let snapshot = ||sqlx::query_scalar::<_,Value>(home_insights::INSIGHTS)
                .bind("alice").bind(true).fetch_one(&pool);
            let data=snapshot().await.unwrap();
            assert_eq!(data["pending"],2);
            let inputs=batch(&data,&first).unwrap();
            assert_eq!(inputs[0]["id"],"saved81");
            sqlx::query("UPDATE knowledge_jobs SET lease_until=now()-interval '1 day' WHERE status='running'")
                .execute(&pool).await.unwrap();
            let retried=claim(&pool).await.unwrap().unwrap();
            assert_eq!(retried["target"],"saved81");
            assert_ne!(retried["id"],first["id"]);
            let response = json!({"groups":[{"statement":"An older result.","conditions":"",
                "evidence":[{"index":1,"stance":"support","excerpt":"An older result."}]}]});
            let keys=[raw(&inputs[0],"fingerprint").to_owned()];
            super::super::tests::receipt(&pool,raw(&retried,"id"),"demo").await;
            persist(&pool,raw(&retried,"id"),"alice",&inputs,&keys,response).await.unwrap();
            let mut after=snapshot().await.unwrap();
            project(&mut after,"alice");
            assert_eq!(after["knowledge"]["groups"][0]["evidence"][0]["item"],"saved81");
            let later=claim(&pool).await.unwrap().unwrap();
            assert_eq!(later["target"],"later");
            sqlx::query("UPDATE knowledge_jobs SET debit='sent',lease_until=now()-interval '1 day' WHERE status='running'")
                .execute(&pool).await.unwrap();
            assert!(claim(&pool).await.unwrap().is_none());
            assert_eq!(sqlx::query_scalar::<_,String>("SELECT status FROM knowledge_jobs WHERE debit='sent'")
                .fetch_one(&pool).await.unwrap(),"uncertain");
        }).await;
    }

    #[tokio::test]
    #[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
    async fn first_opt_in_is_atomic_and_not_limited_by_the_feed_or_monthly_allowance() {
        use symbia_identity::{Auth, User};
        support::isolated(|pool| async move {
            symbia_postgres::migrate(&pool).await.unwrap();
            symbia_postgres::seed(&pool,true).await.unwrap();
            let auth=Auth::new(pool.clone(),"http://localhost:3000",true).unwrap();
            let member=Identity{
                user:User{id:"alice".into(),name:"Alice".into(),role:"admin".into(),avatar:None,banned:false},
                scopes:None,token_id:None,space:"personal".into(),
            };
            sqlx::raw_sql(r#"
                INSERT INTO items(id,title,body,author,version)
                    SELECT 'own'||n,'Post','Published','alice',2 FROM generate_series(1,121) n;
                INSERT INTO items(id,title,body,author)
                    SELECT 'saved'||n,'Other','Published','bob' FROM generate_series(1,82) n;
                INSERT INTO items(id,title,body,author,status,agent) VALUES
                    ('draft','Title','Body','alice','draft',NULL),
                    ('hidden','Title','Body','bob','withdrawn',NULL),
                    ('agent','Title','Body','alice','published','curator');
                INSERT INTO marks SELECT 'alice','bookmark','saved'||n FROM generate_series(1,81) n;
                INSERT INTO marks VALUES ('alice','bookmark','own1'),('alice','bookmark','hidden'),
                    ('alice','like','saved82'),('bob','bookmark','saved82');
                INSERT INTO experiences(id,owner,title,summary,conditions,outcome,origin,fingerprint,space,revision)
                    SELECT 'note'||n,CASE WHEN n=82 THEN 'bob' ELSE 'alice' END,
                    'Note','Old measurement','','success','manual',n::text,'personal',3 FROM generate_series(1,82) n;
            "#).execute(&pool).await.unwrap();
            let connection=json!({"id":"demo"});
            let start=||symbia_personal::authorize_knowledge(&pool,&auth,&member,&connection,"openai/gpt-4.1-mini");
            let (one,two)=tokio::join!(start(),start());
            one.unwrap();
            two.unwrap();
            let counts=sqlx::query_as::<_,(i64,i64,i64,i64)>("SELECT count(*),
                count(*) FILTER (WHERE kind='post' AND version=2),
                count(*) FILTER (WHERE kind='bookmark' AND version=1),
                count(*) FILTER (WHERE kind='experience' AND version=3)
                FROM knowledge_jobs WHERE is_history").fetch_one(&pool).await.unwrap();
            assert_eq!(counts,(283,121,81,81));
            let job=claim(&pool).await.unwrap().unwrap();
            let id=raw(&job,"id");
            assert!(pause_for_budget(&pool,id).await.unwrap());
            assert!(claim(&pool).await.unwrap().is_none());
            let paused:Value=sqlx::query_scalar(home_insights::INSIGHTS).bind("alice").bind(true)
                .fetch_one(&pool).await.unwrap();
            assert_eq!(paused["pausedForBudget"],true);
            assert_eq!(paused["pending"],0);
            sqlx::query("UPDATE knowledge_rules SET resume_at=now()-interval '1 minute' WHERE owner='alice'")
                .execute(&pool).await.unwrap();
            assert_eq!(claim(&pool).await.unwrap().unwrap()["id"],id);
            sqlx::query("UPDATE knowledge_jobs SET debit='sent' WHERE id=$1").bind(id)
                .execute(&pool).await.unwrap();
            assert!(!pause_for_budget(&pool,id).await.unwrap());
            sqlx::query("DELETE FROM knowledge_rules WHERE owner='alice'").execute(&pool).await.unwrap();
            start().await.unwrap();
            assert_eq!(sqlx::query_scalar::<_,i64>("SELECT count(*) FROM knowledge_jobs")
                .fetch_one(&pool).await.unwrap(),0);
        }).await;
    }
}
