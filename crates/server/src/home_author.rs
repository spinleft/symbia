//! Public author profiles. A session can open its own empty profile, but
//! never changes which fields, publications or citations are returned.
use super::*;
use axum::extract::Query;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ProfileQuery {
    id: String,
    #[serde(default)]
    insights: u8,
}

pub(super) async fn handle(
    State(site): State<Site>,
    Query(query): Query<ProfileQuery>,
    headers: HeaderMap,
) -> Result<Response> {
    // Mirror authorHref, whose path segments are encoded with encodeURIComponent.
    check(
        !query.id.trim().is_empty()
            && query.id.encode_utf16().count() <= 100
            && !matches!(query.id.as_str(), "." | ".." | "symbia")
            && !query
                .id
                .bytes()
                .any(|b| matches!(b, 0..=31 | 127 | b'/' | b'\\'))
            && query.insights <= 1,
        400,
        "Invalid author query",
    )?;
    let owner = !site.readonly
        && !headers.contains_key(header::AUTHORIZATION)
        && header_value(&headers, "sec-fetch-site").is_none_or(|v| v == "same-origin")
        && site.auth.resolve(&headers).await?.is_some_and(|member| {
            member.scopes.is_none() && !member.user.banned && member.user.id == query.id
        });
    let data = profile(&site.pool, &query.id, owner, query.insights == 1).await?;
    Ok(([(header::CACHE_CONTROL, "private, no-store")], Json(data)).into_response())
}

// The creator mark accepts posts, comments and published practices. Other
// public contributions can make a profile visible without enabling follows.
const AUTHOR: &str = r#"
    WITH author AS MATERIALIZED (
        SELECT u.id,u.name,u.avatar,u.bio,(
           EXISTS(SELECT FROM items WHERE author=u.id AND status='published')
        OR EXISTS(SELECT FROM comments c JOIN items i ON i.id=c.item
                  WHERE c.author=u.id AND i.status='published')
        OR EXISTS(SELECT FROM practices WHERE author=u.id AND NOT withdrawn)
        ) AS can_follow
        FROM users u WHERE u.id=$1 AND NOT u.banned
    )
    SELECT jsonb_strip_nulls(jsonb_build_object(
        'id',u.id,'name',u.name,'avatar',u.avatar,'bio',nullif(u.bio,''))),u.can_follow
    FROM author u WHERE $2 OR u.can_follow
        OR EXISTS(SELECT FROM evidence e JOIN items i ON i.id=e.item
                  WHERE e.author=u.id AND i.status='published')
        OR EXISTS(SELECT FROM visible_answers WHERE "requestedBy"=u.id)
"#;

const PRACTICES: &str = r#"
    SELECT jsonb_strip_nulls(jsonb_build_object(
        'id',p.id,'title',coalesce(p.entry->>'title',''),'summary',coalesce(p.entry->>'summary',''),
        'conditions',coalesce(p.entry->>'conditions',''),'outcome',coalesce(p.entry->>'outcome',''),
        'createdAt',p.created_at,'item',link.id,'itemTitle',link.title))
    FROM practices p LEFT JOIN LATERAL (
        SELECT i.id,i.title FROM practice_links l JOIN items i ON i.id=l.item
        WHERE l.practice=p.id AND i.status='published'
        ORDER BY l.cited,i.created_at DESC,i.id DESC LIMIT 1
    ) link ON true
    WHERE p.author=$1 AND NOT p.withdrawn ORDER BY p.created_at DESC,p.id DESC
"#;

// Keep the same source checks for both ends of an edge. Never substitute a
// question, a search fragment or the AI's description for a missing statement.
const CLAIMS: &str = r#"
    WITH published AS NOT MATERIALIZED (
        SELECT c.id,c.body,c.excerpt,c.conditions,c.source_ref,c.generation,c.created_at,
               i.id AS item,i.author,i.title
        FROM live_claims c JOIN source_refs s ON s.id=c.source_ref AND s.kind='item'
        JOIN items i ON i.id=s.item AND i.version=s.version AND i.author=s.author
        WHERE i.status='published' AND i.agent IS NULL
          AND c.kind IN ('method','observation','report')
          AND btrim(c.excerpt,E' \t\r\n')<>'' AND strpos(s.body,c.excerpt)>0
    ), statements AS (
        SELECT p.*,btrim(CASE
            WHEN coalesce(f.features->>'correction','')<>'' THEN p.body
            WHEN jsonb_typeof(f.features->'proposition')='string' THEN f.features->>'proposition'
        END,E' \t\r\n') AS proposition
        FROM published p JOIN search_fragments f
          ON f.claim=p.id AND f.source_ref=p.source_ref AND f.generation=p.generation
        WHERE p.author=$1
    )
    SELECT jsonb_build_object(
        'id',p.id,'item',p.item,'proposition',p.proposition,'conditions',p.conditions,'excerpt',p.excerpt,
        'concepts',ARRAY(SELECT DISTINCT k.name FROM mentions m JOIN concepts k ON m.concept=k.id
                         WHERE m.claim=p.id ORDER BY k.name),
        'support',coalesce(links.support,'[]'::jsonb),'refute',coalesce(links.refute,'[]'::jsonb))
    FROM statements p CROSS JOIN LATERAL (
        SELECT jsonb_agg(entry ORDER BY created_at DESC,id) FILTER (WHERE kind='supports') AS support,
               jsonb_agg(entry ORDER BY created_at DESC,id) FILTER (WHERE kind='conflicts') AS refute
        FROM (
            SELECT DISTINCT ON (r.kind,q.item,q.excerpt) r.id,r.created_at,r.kind,
                   jsonb_build_object('item',q.item,'title',q.title,'excerpt',q.excerpt,'reason',r.reason) AS entry
            FROM relations r JOIN published q
                ON q.id=CASE WHEN r.left_claim=p.id THEN r.right_claim ELSE r.left_claim END
            WHERE r.active AND (r.left_claim=p.id OR r.right_claim=p.id)
                AND r.kind IN ('supports','conflicts') AND q.item<>p.item
            ORDER BY r.kind,q.item,q.excerpt,r.created_at DESC,r.id
        ) evidence
    ) links
    WHERE length(p.proposition) BETWEEN 1 AND 240 AND p.proposition !~ E'[\r\n]|[?？]$'
    ORDER BY p.created_at DESC,p.id
"#;

async fn profile(pool: &PgPool, id: &str, owner: bool, insights: bool) -> Result<Value> {
    let mut tx = pool
        .begin_with("BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .await?;
    let (author, can_follow): (Value, bool) = sqlx::query_as(AUTHOR)
        .bind(id)
        .bind(owner)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| Problem::new(404, "Author unavailable"))?;
    let data = if insights {
        let claims: Vec<Value> = sqlx::query_scalar(CLAIMS)
            .bind(id)
            .fetch_all(&mut *tx)
            .await?;
        json!({"claims":claims})
    } else {
        let ids: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM items WHERE author=$1 AND agent IS NULL AND status='published'
             ORDER BY created_at DESC,id DESC",
        )
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
        let mut items = Vec::with_capacity(ids.len());
        // Reuse the public post shape, including image order and interaction
        // counts. Bound array_position work without truncating the profile.
        for chunk in ids.chunks(150) {
            items.extend(symbia_postgres::items(&mut tx, Some(chunk)).await?);
        }
        let followers: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM marks m JOIN users u ON u.id=m.owner
             WHERE m.kind='creator' AND m.target=$1 AND m.owner<>$1 AND NOT u.banned",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        let practices: Vec<Value> = sqlx::query_scalar(PRACTICES)
            .bind(id)
            .fetch_all(&mut *tx)
            .await?;
        json!({"author":author,"items":items,"followers":followers,"canFollow":can_follow,
            "practices":practices,"claims":[]})
    };
    tx.commit().await?;
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;

    mod support {
        include!("../../postgres/tests/support/mod.rs");
    }

    #[tokio::test]
    #[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
    async fn public_profile_matches_the_feed_without_private_records_or_followers_identities() {
        support::isolated(|pool| async move {
            symbia_postgres::migrate(&pool).await.unwrap();
            symbia_postgres::seed(&pool, true).await.unwrap();
            sqlx::raw_sql(r#"
                INSERT INTO items(id,title,body,author,status) VALUES
                  ('draft','Private draft','Hidden','alice','draft'),
                  ('gone','Private withdrawn','Hidden','alice','withdrawn'),
                  ('saved','Private bookmark','Other post','bob','published');
                INSERT INTO marks VALUES ('alice','bookmark','saved');
                INSERT INTO experiences(id,owner,title,summary,conditions,outcome,origin,fingerprint)
                  VALUES ('mine','alice','Private note','Secret result','','partial','manual','1');
                INSERT INTO personal_knowledge(owner,key,payload)
                  VALUES ('alice','mine','{"statement":"Private conclusion","evidence":[{"id":"mine"}]}');
            "#).execute(&pool).await.unwrap();
            for insights in [false,true] {
                for id in ["alice","missing"] {
                    assert_eq!(profile(&pool,id,false,insights).await.unwrap_err().status,404);
                }
            }
            let own=profile(&pool,"alice",true,false).await.unwrap();
            assert_eq!(own["items"],json!([]));
            assert_eq!(own["canFollow"],false);
            assert!(!own.to_string().contains("Private"));
            sqlx::raw_sql(r#"
                UPDATE users SET avatar='https://avatars.githubusercontent.com/u/123' WHERE id='alice';
                INSERT INTO items(id,title,body,author,agent) VALUES
                  ('post','Article','Published text','alice',NULL),
                  ('bot','Private agent label','Robot text','alice','curator');
                INSERT INTO marks VALUES
                  ('bob','creator','alice'),('carol','bookmark','post'),('bob','like','post');
                INSERT INTO comments(id,item,author,body) VALUES ('reply','post','carol','Response');
                INSERT INTO item_images(id,item,position,caption,data) VALUES
                  ('image','post',0,'Cover','bytes');
                INSERT INTO practices(id,author,entry,source,withdrawn) VALUES
                  ('use','alice','{"title":"Trial","summary":"Worked","conditions":"Warm","outcome":"success","details":"Private field"}','Private source',false),
                  ('separate','alice','{"title":"Independent"}','Private source',false),
                  ('withdrawn','alice','{"title":"Private withdrawn trial"}','Private source',true);
                INSERT INTO practice_links(practice,item,version)
                  VALUES ('use','post',1),('use','draft',1),('separate','gone',1);
            "#).execute(&pool).await.unwrap();
            let page=profile(&pool,"alice",false,false).await.unwrap();
            assert_eq!(page,profile(&pool,"alice",true,false).await.unwrap());
            assert_eq!(page["author"],json!({"id":"alice","name":"林屿","avatar":"https://avatars.githubusercontent.com/u/123"}));
            assert_eq!(page["followers"],1);
            assert_eq!(page["canFollow"],true);
            assert_eq!(page["claims"],json!([]));
            let items=symbia_postgres::items(&mut pool.acquire().await.unwrap(),Some(&["post".to_owned()])).await.unwrap();
            assert_eq!(page["items"],json!(items));
            assert_eq!(page["items"][0]["images"][0]["id"],"image");
            for key in ["likes","comments","bookmarks"] {
                assert_eq!(page["items"][0][key],1);
            }
            let records=page["practices"].as_array().unwrap();
            assert_eq!(records.len(),2);
            let trial=records.iter().find(|p| p["id"]=="use").unwrap();
            assert_eq!(trial["summary"],"Worked");
            assert_eq!(trial["item"],"post");
            assert_eq!(trial["itemTitle"],"Article");
            assert!(records.iter().find(|p| p["id"]=="separate").unwrap().get("item").is_none());
            for hidden in ["Private","bob","carol","Secret result","experience_mode","model_policy_revision"] {
                assert!(!page.to_string().contains(hidden),"{hidden}");
            }
            sqlx::query("UPDATE users SET banned=true WHERE id='alice'").execute(&pool).await.unwrap();
            assert_eq!(profile(&pool,"alice",false,false).await.unwrap_err().status,404);
        }).await;
    }

    #[tokio::test]
    #[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
    async fn public_claims_need_current_quotes_and_explicit_supported_or_corrected_wording() {
        support::isolated(|pool| async move {
            symbia_postgres::migrate(&pool).await.unwrap();
            symbia_postgres::seed(&pool, true).await.unwrap();
            sqlx::raw_sql(r#"
                INSERT INTO items(id,title,body,author) VALUES
                  ('main','First','Time fell.','alice'),('edited','Edited','A different observation.','alice'),
                  ('yes','Trial A','It fell again.','bob'),('no','Trial B','It took longer.','carol'),
                  ('unrelated','Unrelated','No comparison.','bob');
                INSERT INTO revisions(item,version,title,body,status,actor)
                  SELECT id,version,title,body,status,author FROM items;
                INSERT INTO claims(id,source_ref,generation,body,excerpt,kind)
                  SELECT item,id,generation,CASE WHEN item='edited' THEN '更正后的书名是《为什么？》。' ELSE 'Model description.' END,
                         split_part(body,E'\n',2),'observation'
                  FROM source_refs WHERE kind='item';
                INSERT INTO claims(id,source_ref,generation,body,excerpt,kind)
                  SELECT bad.id,s.id,s.generation,'Other description.',bad.excerpt,bad.kind
                  FROM source_refs s CROSS JOIN (VALUES
                    ('speculation','Time fell.','hypothesis'), ('q','Time fell.','question'),
                    ('plan','Time fell.','plan'), ('forged','Never written.','report'),
                    ('inquiring','Time fell.','method'), ('empty','Time fell.','method')
                  ) bad(id,excerpt,kind) WHERE s.item='main' AND s.kind='item';
                INSERT INTO search_fragments(claim,source_ref,generation,position,strategy,features)
                  SELECT id,source_ref,generation,row_number() OVER (PARTITION BY source_ref ORDER BY id),1,
                    CASE id
                      WHEN 'edited' THEN '{"proposition":"Old wording.","correction":"yes"}'::jsonb
                      WHEN 'inquiring' THEN '{"proposition":"What changed?"}'::jsonb
                      WHEN 'empty' THEN '{}'::jsonb
                      ELSE '{"proposition":"The second run of “What changed?” took less time."}'::jsonb END
                  FROM claims;
                INSERT INTO concepts(id,name) VALUES ('timing','Timing');
                INSERT INTO mentions(claim,concept,label) VALUES ('main','timing','Time');
                INSERT INTO relations(left_claim,right_claim,kind,reason) VALUES
                  ('main','yes','supports','Repeated the result.'),
                  ('no','main','conflicts','Measured an increase.'),
                  ('main','unrelated','related','Different subject.');
            "#).execute(&pool).await.unwrap();

            let data=profile(&pool,"alice",false,true).await.unwrap();
            assert_eq!(data.as_object().unwrap().len(),1);
            let claims=data["claims"].as_array().unwrap();
            assert_eq!(claims.len(),2);
            let main=claims.iter().find(|p| p["item"]=="main").unwrap();
            assert_eq!(main["proposition"],"The second run of “What changed?” took less time.");
            assert_eq!(main["excerpt"],"Time fell.");
            assert_eq!(main["concepts"],json!(["Timing"]));
            assert_eq!(main["support"],json!([{"item":"yes","title":"Trial A",
                "excerpt":"It fell again.","reason":"Repeated the result."}]));
            assert_eq!(main["refute"],json!([{"item":"no","title":"Trial B",
                "excerpt":"It took longer.","reason":"Measured an increase."}]));
            assert_eq!(claims.iter().find(|p| p["id"]=="edited").unwrap()["proposition"],"更正后的书名是《为什么？》。");
            sqlx::raw_sql("
                UPDATE items SET version=2 WHERE id='yes';
                UPDATE items SET status='withdrawn' WHERE id='no';
                UPDATE claims SET status='superseded' WHERE id='edited';
            ").execute(&pool).await.unwrap();
            let after=profile(&pool,"alice",false,true).await.unwrap();
            assert_eq!(after["claims"].as_array().unwrap().len(),1);
            assert_eq!(after["claims"][0]["support"],json!([]));
            assert_eq!(after["claims"][0]["refute"],json!([]));
            sqlx::query("UPDATE items SET version=2 WHERE id='main'").execute(&pool).await.unwrap();
            assert_eq!(profile(&pool,"alice",false,true).await.unwrap(),json!({"claims":[]}));
        }).await;
    }
}
