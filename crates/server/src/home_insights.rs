//! The user's writing, bookmarks, personal experiences and public discussions.
//! Keep these account-scoped results out of both public HTML and shared caches.
use super::*;

pub(super) async fn account(site: &Site, headers: &HeaderMap) -> Result<Identity> {
    check(
        !site.readonly
            && !headers.contains_key(header::AUTHORIZATION)
            && header_value(headers, "sec-fetch-site").is_none_or(|v| v == "same-origin"),
        403,
        "Browser session required",
    )?;
    let member = site
        .auth
        .resolve(headers)
        .await?
        .ok_or_else(|| Problem::new(401, "Please sign in"))?;
    check(
        member.scopes.is_none() && !member.user.banned,
        403,
        "Browser session required",
    )?;
    check(
        header_value(headers, "x-symbia-account") == Some(member.user.id.as_str()),
        409,
        "Account changed",
    )?;
    Ok(member)
}

pub(super) async fn handle(site: &Site, headers: &HeaderMap) -> Result<Response> {
    let member = account(site, headers).await?;
    let library = header_value(headers, "x-symbia-library") == Some("knowledge");
    let mut data: Value = sqlx::query_scalar(INSIGHTS)
        .bind(&member.user.id)
        .bind(library)
        .fetch_one(&site.pool)
        .await?;
    if library {
        if site.personal == jobs::Mode::Off {
            data["pending"] = json!(0);
        }
        home_knowledge::project(&mut data, &member.user.id);
    }
    Ok(([(header::CACHE_CONTROL, "private, no-store")], Json(data)).into_response())
}

// The library pages through all validated groups on the client. Bound the
// additional, uncited material independently of the user's stored evidence.
pub(super) const INSIGHTS: &str = r#"
WITH stored AS MATERIALIZED (
    SELECT payload,updated_at,key FROM attributed_knowledge WHERE $2 AND owner=$1
), running AS MATERIALIZED (
    SELECT CASE WHEN kind='experience' THEN 'experience' ELSE 'item' END kind,
           target,NULL::text AS point
    FROM knowledge_jobs WHERE $2 AND owner=$1 AND status='running'
), pinned AS MATERIALIZED (
    -- One source can support many statements. Expand the references once,
    -- then load each original only once, independent of its citation count.
    SELECT * FROM running
    UNION
    SELECT CASE WHEN e->>'source'='experience' THEN 'experience' ELSE 'item' END,
           coalesce(e->>'item',e->>'id'),CASE WHEN e->>'source'='claim' THEN e->>'id' END
    FROM stored CROSS JOIN LATERAL jsonb_array_elements(payload->'evidence') e
), mine AS MATERIALIZED (
    SELECT i.id,i.title,i.author,i.version,i.created_at AS "createdAt",
           EXISTS(SELECT FROM marks m WHERE m.owner=$1 AND m.kind='bookmark' AND m.target=i.id) AS bookmarked
    FROM items i WHERE i.author=$1 AND i.status='published' AND i.agent IS NULL
    ORDER BY created_at DESC,id DESC LIMIT 120
), recent AS MATERIALIZED (
    SELECT * FROM mine
    UNION ALL
    (SELECT i.id,i.title,i.author,i.version,i.created_at,true
     FROM marks m JOIN items i ON i.id=m.target
     WHERE m.owner=$1 AND m.kind='bookmark' AND i.author<>$1 AND i.status='published'
     ORDER BY i.created_at DESC,i.id DESC LIMIT 80)
), catalog AS MATERIALIZED (
    SELECT * FROM recent
    UNION
    SELECT i.id,i.title,i.author,i.version,i.created_at,m.target IS NOT NULL
    FROM items i LEFT JOIN marks m ON m.owner=$1 AND m.kind='bookmark' AND m.target=i.id
    WHERE i.id IN (SELECT target FROM pinned WHERE kind='item') AND i.status='published'
      AND ((i.author=$1 AND i.agent IS NULL) OR (i.author<>$1 AND m.target IS NOT NULL))
), originals AS (
    -- A historical claim needs its own verified excerpt, not the entire post.
    SELECT c.*,left(i.body,4000) AS body,coalesce(length(i.body)>4000,false) AS "bodyTruncated"
    FROM catalog c LEFT JOIN items i ON i.id=c.id AND $2 AND (
      c.id IN (SELECT id FROM recent) OR
      c.id IN (SELECT target FROM pinned WHERE kind='item' AND point IS NULL))
), note_ids AS (
    (SELECT id
    FROM experiences WHERE $2 AND owner=$1 AND space='personal'
    ORDER BY created_at DESC,id DESC LIMIT 80)
    UNION
    SELECT target FROM pinned WHERE kind='experience'
), personal AS (
    SELECT id,owner,title,summary,conditions,details,outcome,revision,created_at AS "createdAt"
    FROM experiences WHERE owner=$1 AND space='personal' AND id IN (SELECT id FROM note_ids)
), points AS MATERIALIZED (
    -- Keep at least one slot per eligible source before filling the remaining
    -- budget. A prolific author must not crowd out all bookmarked propositions.
    SELECT c.*,s.item,s.author,s.version AS "sourceVersion",
           c.id IN (SELECT point FROM pinned WHERE point IS NOT NULL) AS cited,
           i.id IN (SELECT target FROM running WHERE kind='item') AS active_source,
           row_number() OVER (PARTITION BY s.item ORDER BY c.created_at DESC,c.id) AS slot
    FROM catalog i JOIN source_refs s ON s.item=i.id AND s.version=i.version
       AND s.kind='item' AND s.author=i.author
    JOIN live_claims c ON c.source_ref=s.id
    WHERE c.kind IN ('method','observation','report')
      AND (i.id IN (SELECT id FROM recent) OR i.id IN (SELECT target FROM running WHERE kind='item')
           OR c.id IN (SELECT point FROM pinned WHERE point IS NOT NULL))
    ORDER BY cited DESC,active_source DESC,slot,c.created_at DESC,c.id
    LIMIT 1000 + (SELECT count(point) FROM pinned)
), selected_points AS (
    SELECT p.id,p.item,p.author,'item'::text AS "sourceKind",p."sourceVersion",
           receipt.provider,receipt.model,
           CASE receipt.provider WHEN 'demo' THEN 'demo' WHEN 'gateway' THEN 'live' ELSE 'unknown' END AS mode,
           p.version,p.kind,p.body,p.excerpt,p.conditions,p.status,p.created_at AS "createdAt",
           coalesce(f.features->>'correction','')<>'' AS corrected,
           CASE WHEN coalesce(f.features->>'correction','')=''
                     AND jsonb_typeof(f.features->'proposition')='string'
                THEN nullif(btrim(f.features->>'proposition',E' \t\r\n'),'') END AS proposition,
           coalesce((SELECT jsonb_agg(jsonb_build_object(
               'id',k.id,'name',k.name,'label',m.label,
               'description',CASE WHEN m.locked OR k.description=p.body THEN k.description ELSE p.body END
           ) ORDER BY k.name,k.id) FROM mentions m JOIN concepts k ON k.id=m.concept
           WHERE m.claim=p.id),'[]') AS concepts
    FROM points p LEFT JOIN search_fragments f ON f.claim=p.id AND f.generation=p.generation
    JOIN claims origin ON origin.id=p.id
    LEFT JOIN usage_ledger receipt ON receipt.id=origin.inference_debit
        AND receipt.payer='official' AND receipt.purpose='maintenance' AND receipt.run_status='succeeded'
        AND receipt.workload IN ('extract','reassess','backfill')
    ORDER BY p.cited DESC,p.active_source DESC,p.slot,p.created_at DESC,p.id
    LIMIT 240 + (SELECT count(point) FROM pinned)
), connected AS (
    SELECT DISTINCT edge.id,edge.created_at
    FROM points p CROSS JOIN LATERAL (
        SELECT r.id,r.created_at FROM relations r
        WHERE (r.left_claim=p.id OR r.right_claim=p.id) AND r.active
        ORDER BY r.created_at DESC,r.id LIMIT 20
    ) edge ORDER BY edge.created_at DESC,edge.id LIMIT 320
), links AS (
    SELECT r.id,base.same_proposition AS "sameProposition",r.left_claim AS "leftClaim",r.right_claim AS "rightClaim",
           x.version AS "leftVersion", y.version AS "rightVersion", receipt.provider,receipt.model,
           CASE receipt.provider WHEN 'demo' THEN 'demo' WHEN 'gateway' THEN 'live' ELSE 'unknown' END AS mode,
           a.id AS "leftItem",b.id AS "rightItem",a.title AS "leftTitle",b.title AS "rightTitle",
           CASE WHEN r.kind IN ('supports','conflicts') THEN l.excerpt END AS "leftExcerpt",
           CASE WHEN r.kind IN ('supports','conflicts') THEN h.excerpt END AS "rightExcerpt",
           r.kind,r.reason,r.conditions,r.uncertainty,r.created_at AS "createdAt",
           (r.disputed OR r.kind='conflicts' OR l.status='disputed' OR h.status='disputed'
            OR EXISTS(SELECT FROM evidence e WHERE e.item IN (a.id,b.id)
                AND (e.claim_id IS NULL OR e.claim_id IN (l.id,h.id)) AND e.outcome IN ('failure','challenge'))
            OR EXISTS(SELECT FROM practice_links pl JOIN practices pr ON pr.id=pl.practice
                WHERE pl.item IN (a.id,b.id) AND (pl.claim_id IS NULL OR pl.claim_id IN (l.id,h.id))
                AND NOT pr.withdrawn AND pr.entry->>'outcome'='failure')) AS disputed
    FROM connected d JOIN live_relations r ON r.id=d.id
    JOIN relations base ON base.id=r.id
    LEFT JOIN usage_ledger receipt ON receipt.id=base.inference_debit
        AND receipt.payer='official' AND receipt.purpose='maintenance' AND receipt.run_status='succeeded'
        AND receipt.workload IN ('first','extra')
    JOIN claims l ON l.id=r.left_claim JOIN claims h ON h.id=r.right_claim
    JOIN source_refs x ON x.id=l.source_ref JOIN source_refs y ON y.id=h.source_ref
    JOIN items a ON a.id=x.item JOIN items b ON b.id=y.item
    WHERE x.kind='item' AND y.kind='item' AND a.id<>b.id
    ORDER BY r.created_at DESC,r.id LIMIT 160
), feedback AS (
    SELECT e.id,e.item,e.author,e.outcome,e.body,e.created_at AS "createdAt",e.used_version AS "usedVersion"
    FROM mine i JOIN evidence e ON e.item=i.id
    UNION ALL
    SELECT p.id,l.item,p.author,p.entry->>'outcome',coalesce(p.entry->>'summary',p.entry->>'title'),
           p.created_at,l.used_version
    FROM mine i JOIN practice_links l ON l.item=i.id JOIN practices p ON p.id=l.practice
    WHERE NOT p.withdrawn AND l.evidence_id IS NULL
    ORDER BY "createdAt" DESC,id LIMIT 120
), requests AS MATERIALIZED (
    -- A member can ask under any public post. Its title belongs on the
    -- question, without adding the post to the member's knowledge sources.
    SELECT q.id,q."itemId" AS item,i.title,q.author,q.body,q.status,q.demands,q."createdAt"
    FROM public_questions q JOIN items i ON i.id=q."itemId"
    WHERE q.author=$1 ORDER BY q."createdAt" DESC,q.id LIMIT 80
), answered AS (
    -- The author controls the question status independently of public replies.
    -- visible_answers checks the parent version and drops unsupported blocks.
    SELECT q.*,reply.answer,human.response,coalesce(human.total,0) AS "responseCount"
    FROM requests q LEFT JOIN LATERAL (
        SELECT jsonb_build_object('id',a.id,'body',a.answer,'version',a.version,
                                  'createdAt',a."createdAt") AS answer
        FROM visible_answers a
        WHERE a."questionId"=q.id AND a."itemId"=q.item AND btrim(a.answer)<>''
        ORDER BY a."createdAt" DESC,a.id LIMIT 1
    ) reply ON true
    LEFT JOIN LATERAL (
        -- Nested comments inherit question_id but only top-level answers
        -- count. Keep the latest excerpt and link back to the full thread.
        SELECT count(*) OVER () AS total,
               jsonb_build_object('id',c.id,'author',c.author,'createdAt',c.created_at,
                 'body',CASE WHEN length(c.body)>240 THEN left(c.body,240)||'…' ELSE c.body END) AS response
        FROM comments c
        WHERE c.item=q.item AND c.question_id=q.id AND c.parent IS NULL
              AND c.agent IS NULL AND c.author<>'symbia'
        ORDER BY c.created_at DESC,c.id DESC LIMIT 1
    ) human ON true
)
SELECT jsonb_build_object(
    'owner',$1::text,
    'items',coalesce((SELECT jsonb_agg(i ORDER BY i."createdAt" DESC,i.id) FROM originals i),'[]'),
    'pending',(SELECT count(*) FROM knowledge_jobs j JOIN knowledge_rules r ON r.owner=j.owner
               WHERE $2 AND j.owner=$1 AND j.status IN ('pending','running')
                 AND (r.resume_at IS NULL OR r.resume_at<=now())),
    'pausedForBudget',EXISTS(SELECT FROM knowledge_rules r WHERE $2 AND r.owner=$1 AND r.resume_at>now()
                             AND EXISTS(SELECT FROM knowledge_jobs j WHERE j.owner=r.owner AND j.status='pending')),
    'groups',coalesce((SELECT jsonb_agg(payload ORDER BY updated_at DESC,key) FROM stored),'[]'),
    'experiences',coalesce((SELECT jsonb_agg(e ORDER BY e."createdAt" DESC,e.id DESC) FROM personal e),'[]'),
    'claims',coalesce((SELECT jsonb_agg(p) FROM selected_points p WHERE $2),'[]'),
    'relations',coalesce((SELECT jsonb_agg(l) FROM links l),'[]'),
    'evidence',coalesce((SELECT jsonb_agg(e) FROM feedback e),'[]'),
    'questions',coalesce((SELECT jsonb_agg(jsonb_strip_nulls(to_jsonb(q))
        ORDER BY q."createdAt" DESC,q.id) FROM answered q),'[]')
)
"#;

#[cfg(test)]
mod tests {
    use super::*;
    mod support {
        include!("../../postgres/tests/support/mod.rs");
    }

    #[tokio::test]
    #[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
    async fn bookmarks_preserve_attribution_and_only_current_public_excerpts() {
        support::isolated(|pool| async move {
            symbia_postgres::migrate(&pool).await.unwrap();
            symbia_postgres::seed(&pool, true).await.unwrap();
            sqlx::raw_sql(
                r#"
                INSERT INTO items(id,title,body,author,status) VALUES
                    ('a','A','first','alice','published'),('b','B','second','bob','published'),
                    ('c','C','third','carol','published'),('d','D','draft','alice','draft');
                INSERT INTO revisions(item,version,title,body,status,actor)
                    SELECT id,version,title,body,status,author FROM items;
                INSERT INTO marks VALUES('alice','bookmark','b');
                INSERT INTO claims(id,source_ref,generation,body,excerpt,kind)
                    SELECT item,id,generation,body,body,'method' FROM source_refs WHERE kind='item';
                INSERT INTO search_fragments(claim,source_ref,generation,position,strategy,features)
                    SELECT id,source_ref,generation,0,1,'{"proposition":"  Both trials had the same result.  "}'::jsonb
                    FROM claims WHERE id IN ('a','b');
                INSERT INTO relations(left_claim,right_claim,kind,reason) VALUES ('b','c','supports','result');
                INSERT INTO usage_ledger(id,provider,model,workload,run_status,status,actor) VALUES
                    ('read','gateway','extract-model','extract','succeeded','charged','bob'),
                    ('compare','demo','simulation','first','succeeded','charged','bob');
                UPDATE claims SET inference_debit='read' WHERE id='b';
                UPDATE relations SET inference_debit='compare' WHERE left_claim='b';
                INSERT INTO questions(id,item,author,body) VALUES ('ask','a','alice','Why?'),('other','a','bob','When?');
                INSERT INTO evidence(id,item,author,source,outcome,body) VALUES ('e','a','bob','self:bob','failure','retry');
                INSERT INTO practices(id,author,entry,source) VALUES ('p','bob','{"outcome":"failure"}','self:bob');
                INSERT INTO practice_links(practice,item,version,evidence_id) VALUES ('p','a',1,'e');
                "#,
            )
            .execute(&pool)
            .await
            .unwrap();
            let load = || sqlx::query_scalar::<_, Value>(INSIGHTS).bind("alice").bind(true).fetch_one(&pool);
            let data = load().await.unwrap();
            let posts = data["items"].as_array().unwrap();
            assert_eq!(posts.len(), 2);
            let own = posts.iter().find(|p| p["id"] == "a").unwrap();
            let saved = posts.iter().find(|p| p["id"] == "b").unwrap();
            assert_eq!(own["bookmarked"], false);
            assert_eq!(own["body"], "first");
            assert_eq!(saved["bookmarked"], true);
            assert_eq!(saved["author"], "bob");
            assert_eq!(saved["body"], "second");
            assert_eq!(saved["bodyTruncated"], false);
            let claims = data["claims"].as_array().unwrap();
            assert_eq!(claims.len(), 2);
            let saved_claim = claims.iter().find(|p| p["item"] == "b").unwrap();
            assert_eq!(saved_claim["mode"],"live");
            assert_eq!(saved_claim["model"],"extract-model");
            assert_eq!(claims.iter().find(|p|p["item"]=="a").unwrap()["mode"],"unknown");
            assert_eq!(data["relations"][0]["mode"],"demo");
            assert_eq!(data["relations"][0]["leftVersion"],1);
            assert_eq!(data["relations"][0]["rightVersion"],1);
            assert!(!data.to_string().contains("inference_debit"));
            assert_eq!(saved_claim["author"], "bob");
            assert_eq!(saved_claim["proposition"], "Both trials had the same result.");
            assert_eq!(saved_claim["corrected"], false);
            assert_eq!(data["relations"][0]["rightItem"], "c");
            assert_eq!(data["relations"][0]["leftExcerpt"], "B\nsecond");
            assert_eq!(data["relations"][0]["rightExcerpt"], "C\nthird");
            assert_eq!(data["questions"].as_array().unwrap().len(), 1);
            assert!(data["questions"][0].get("answer").is_none());
            assert_eq!(data["evidence"].as_array().unwrap().len(), 1);
            // Reassessment invalidates old relation excerpts immediately, even
            // while the linked post itself is still public.
            sqlx::query("UPDATE source_refs SET generation=generation+1 WHERE item='c' AND kind='item'")
                .execute(&pool)
                .await
                .unwrap();
            assert_eq!(load().await.unwrap()["relations"], json!([]));
            sqlx::query("UPDATE search_fragments SET features=features||jsonb_build_object('correction','first') WHERE claim='a'")
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query("UPDATE items SET status='withdrawn' WHERE id='b'")
                .execute(&pool)
                .await
                .unwrap();
            let updated = load().await.unwrap();
            assert_eq!(updated["items"].as_array().unwrap().len(), 1);
            assert_eq!(updated["relations"], json!([]));
            assert_eq!(updated["claims"].as_array().unwrap().len(), 1);
            assert_eq!(updated["claims"][0]["author"], "alice");
            assert_eq!(updated["claims"][0]["corrected"], true);
            assert_eq!(updated["claims"][0]["proposition"], Value::Null);
        }).await;
    }

    #[tokio::test]
    #[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
    async fn insights_only_include_the_owners_personal_experiences_and_bounded_originals() {
        support::isolated(|pool| async move {
            symbia_postgres::migrate(&pool).await.unwrap();
            symbia_postgres::seed(&pool, true).await.unwrap();
            sqlx::raw_sql(
                r#"
                INSERT INTO items(id,title,body,author)
                    VALUES ('a','A',repeat('字',4001),'alice'),('b','B','second','bob');
                INSERT INTO marks VALUES ('alice','bookmark','a'),('carol','bookmark','b');
                INSERT INTO experiences(id,owner,title,summary,conditions,details,outcome,origin,fingerprint)
                    SELECT 'e'||n,'alice','Trial','Observation','Daytime','{"problem":"heat"}','partial','manual','f'||n
                    FROM generate_series(1,81) n;
                INSERT INTO experiences(id,owner,space,title,summary,conditions,outcome,origin,fingerprint)
                    VALUES ('other','bob','personal','Private','Personal','Outside','success','manual','other');
                "#,
            )
            .execute(&pool)
            .await
            .unwrap();
            let load = |owner: &'static str| sqlx::query_scalar::<_, Value>(INSIGHTS).bind(owner).bind(true).fetch_one(&pool);
            let data = load("alice").await.unwrap();
            assert_eq!(data["items"].as_array().unwrap().len(), 1);
            assert_eq!(data["items"][0]["bookmarked"], true);
            assert_eq!(data["items"][0]["body"], "字".repeat(4000));
            assert_eq!(data["items"][0]["bodyTruncated"], true);
            let notes = data["experiences"].as_array().unwrap();
            assert_eq!(notes.len(), 80);
            for note in notes {
                assert_eq!(note.as_object().unwrap().len(), 9);
                assert_eq!(note["owner"], "alice");
                assert_eq!(note["title"], "Trial");
                assert_eq!(note["details"]["problem"], "heat");
                assert_eq!(note["revision"], 1);
            }
            let other = load("bob").await.unwrap();
            assert_eq!(other["experiences"].as_array().unwrap().len(), 1);
            assert_eq!(other["experiences"][0]["id"], "other");
            assert_eq!(load("carol").await.unwrap()["experiences"], json!([]));
        }).await;
    }

    #[tokio::test]
    #[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
    async fn discoveries_include_my_questions_on_others_posts_and_direct_replies_only() {
        support::isolated(|pool| async move {
            symbia_postgres::migrate(&pool).await.unwrap();
            symbia_postgres::seed(&pool, true).await.unwrap();
            sqlx::raw_sql(
                r#"
                INSERT INTO items(id,title,body,author,status) VALUES
                    ('other','A public post','Post text','bob','published'),
                    ('mine','My post','Post text','alice','published'),
                    ('draft','Draft','Not public','bob','draft');
                INSERT INTO questions(id,item,author,body) VALUES
                    ('ask','other','alice','What changed?'),
                    ('not-mine','mine','bob','Why?'),
                    ('hidden','draft','alice','Not public?');
                INSERT INTO comments(id,item,author,body,question_id,parent,created_at) VALUES
                    ('first','other','bob','First answer','ask',NULL,now()-interval '1 hour'),
                    ('second','other','carol',repeat('回',260),'ask',NULL,now()),
                    ('reply','other','alice','Thread reply','ask','second',now()+interval '1 hour'),
                    ('unrelated','other','bob','Not an answer',NULL,NULL,now()+interval '2 hours');
            "#,
            )
            .execute(&pool)
            .await
            .unwrap();
            let load = || {
                sqlx::query_scalar::<_, Value>(INSIGHTS)
                    .bind("alice")
                    .bind(false)
                    .fetch_one(&pool)
            };
            let data = load().await.unwrap();
            assert_eq!(data["items"].as_array().unwrap().len(), 1);
            assert_eq!(data["items"][0]["id"], "mine");
            assert_eq!(data["questions"].as_array().unwrap().len(), 1);
            let q = &data["questions"][0];
            assert_eq!(q["item"], "other");
            assert_eq!(q["title"], "A public post");
            assert_eq!(q["author"], "alice");
            assert_eq!(q["responseCount"], 2);
            assert_eq!(q["response"]["id"], "second");
            assert_eq!(q["response"]["author"], "carol");
            assert_eq!(q["response"]["body"], "回".repeat(240) + "…");
            assert!(q.get("answer").is_none());
            sqlx::query("UPDATE items SET status='withdrawn' WHERE id='other'")
                .execute(&pool)
                .await
                .unwrap();
            assert_eq!(load().await.unwrap()["questions"], json!([]));
        })
        .await;
    }

    #[tokio::test]
    #[ignore = "Requires TEST_DATABASE_URL pointing to an isolated *_test database"]
    async fn own_questions_only_include_current_supported_community_answers() {
        support::isolated(|pool| async move {
            symbia_postgres::migrate(&pool).await.unwrap();
            symbia_postgres::seed(&pool, true).await.unwrap();
            sqlx::raw_sql(
                r#"
                INSERT INTO items(id,title,body,author) VALUES
                    ('post','Two batches','The crust differs','alice'),
                    ('source','Measurements','The pan was hot','bob');
                INSERT INTO revisions(item,version,title,body,status,actor)
                    SELECT id,version,title,body,status,author FROM items;
                INSERT INTO questions(id,item,author,body) VALUES
                    ('mine','post','alice','What affected the comparison?'),
                    ('other','post','bob','Which flour?');
                INSERT INTO public_answers(id,question,version,requester,fingerprint,sources,status,created_at)
                VALUES ('old','mine',1,'alice','v1','[]','published',now()-interval '1 hour'),
                       ('latest','mine',1,'bob','v2','[]','published',now()),
                       ('pending','mine',1,'alice','v3','[]','running',now()+interval '1 hour'),
                       ('unrelated','other',1,'alice','v4','[]','published',now());
                INSERT INTO answer_blocks(id,answer,position,body) VALUES
                    ('old','old',1,'Review the recipe.'),
                    ('a','latest',1,'The same recipe can give different results.'),
                    ('b','latest',2,'The pan temperature differed.'),
                    ('other','unrelated',1,'Flour.'),
                    ('pending','pending',1,'Not published.');
                INSERT INTO block_inputs(block,source_ref,generation)
                    SELECT b.id,s.id,s.generation FROM answer_blocks b JOIN source_refs s
                    ON s.source_id=CASE b.id WHEN 'b' THEN 'source' ELSE 'post' END
                    WHERE s.kind='item';
                "#,
            )
            .execute(&pool)
            .await
            .unwrap();
            let load = || sqlx::query_scalar::<_, Value>(INSIGHTS).bind("alice").bind(true).fetch_one(&pool);
            let data = load().await.unwrap();
            assert_eq!(data["questions"].as_array().unwrap().len(), 1);
            let question = &data["questions"][0];
            assert_eq!(question["status"], "open");
            let answer = &question["answer"];
            assert_eq!(answer["id"], "latest");
            assert_eq!(answer["version"], 1);
            assert_eq!(answer["body"], "The same recipe can give different results.\n\nThe pan temperature differed.");
            assert_eq!(answer.as_object().unwrap().len(), 4);

            sqlx::query("UPDATE items SET status='withdrawn' WHERE id='source'")
                .execute(&pool).await.unwrap();
            let updated = load().await.unwrap();
            assert_eq!(updated["questions"][0]["answer"]["body"], "The same recipe can give different results.");

            sqlx::query("UPDATE items SET version=version+1 WHERE id='post'")
                .execute(&pool).await.unwrap();
            let changed = load().await.unwrap();
            assert_eq!(changed["questions"][0]["id"], "mine");
            assert!(changed["questions"][0].get("answer").is_none());
        }).await;
    }
}
