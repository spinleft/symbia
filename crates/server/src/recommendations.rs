//! Rank only already-public candidates. Nothing in this module persists
//! personal data, returns the matching terms, or contacts a model.
mod ranking;
use crate::content::raw;
use ranking::related;
use serde_json::Value;
use sqlx::PgPool;
use symbia_contracts::Result;

// Only rehydrate the originals cited by recent groups. Use the same source
// fields as the knowledge reader, without loading discussions, jobs or edges.
const LIBRARY: &str = r#"
WITH stored AS MATERIALIZED (
    SELECT payload FROM attributed_knowledge WHERE owner=$1 ORDER BY updated_at DESC,key LIMIT 80
), refs AS MATERIALIZED (
    SELECT DISTINCT e->>'source' AS source,e->>'id' AS id,e->>'item' AS item
    FROM stored CROSS JOIN LATERAL jsonb_array_elements(payload->'evidence') e
), catalog AS MATERIALIZED (
    SELECT i.id,i.title,i.author,i.version,m.target IS NOT NULL AS bookmarked,
           CASE WHEN i.id IN (SELECT id FROM refs WHERE source='item') THEN left(i.body,4000) END AS body,
           length(i.body)>4000 AS "bodyTruncated"
    FROM items i LEFT JOIN marks m ON m.owner=$1 AND m.kind='bookmark' AND m.target=i.id
    WHERE i.id IN (SELECT item FROM refs) AND i.status='published'
      AND ((i.author=$1 AND i.agent IS NULL) OR (i.author<>$1 AND m.target IS NOT NULL))
), points AS (
    SELECT c.id,s.item,s.author,s.version AS "sourceVersion",c.version,c.body,c.excerpt,c.conditions,
           coalesce(f.features->>'correction','')<>'' AS corrected,
           CASE WHEN jsonb_typeof(f.features->'proposition')='string' THEN f.features->>'proposition' END AS proposition
    FROM catalog i JOIN source_refs s ON s.item=i.id AND s.version=i.version
       AND s.kind='item' AND s.author=i.author
    JOIN live_claims c ON c.source_ref=s.id
    LEFT JOIN search_fragments f ON f.claim=c.id AND f.generation=c.generation
    WHERE c.id IN (SELECT id FROM refs WHERE source='claim') AND c.kind IN ('method','observation','report')
), personal AS (
    SELECT id,owner,title,summary,conditions,details,outcome,revision FROM experiences
    WHERE owner=$1 AND space='personal' AND id IN (SELECT id FROM refs WHERE source='experience')
)
SELECT jsonb_build_object(
    'groups',(SELECT jsonb_agg(payload) FROM stored),
    'items',(SELECT jsonb_agg(i) FROM catalog i),
    'claims',(SELECT jsonb_agg(p) FROM points p),
    'experiences',(SELECT jsonb_agg(e) FROM personal e))
FROM users WHERE id=$1 AND NOT banned AND experience_mode<>'off'
"#;

// Start with the exact public feed window. Older or already familiar posts
// should not consume any of the slots reserved for discovery.
const CANDIDATES: &str = r#"
WITH recent AS (
    SELECT id,author,agent,title,body,created_at FROM items WHERE status='published'
    ORDER BY created_at DESC,id DESC LIMIT 150
)
SELECT jsonb_build_object('id',i.id,'author',i.author,'title',i.title,'body',left(i.body,800),
   'questions',(SELECT jsonb_agg(jsonb_build_object('body',q.body) ORDER BY q."createdAt",q.id)
                FROM public_questions q WHERE q."itemId"=i.id))
FROM recent i WHERE i.author<>$1 AND i.agent IS NULL
    AND NOT EXISTS (SELECT FROM marks WHERE owner=$1 AND kind='bookmark' AND target=i.id)
ORDER BY i.created_at DESC,i.id DESC
"#;

pub(super) async fn for_member(pool: &PgPool, owner: &str) -> Result<Vec<String>> {
    let mut tx = pool
        .begin_with("BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .await?;
    let Some(mut library) = sqlx::query_scalar::<_, Value>(LIBRARY)
        .bind(owner)
        .fetch_optional(&mut *tx)
        .await?
    else {
        tx.commit().await?;
        return Ok(vec![]);
    };
    let groups = crate::home_knowledge::valid_groups(&mut library, owner);
    let statements: Vec<_> = groups
        .as_array()
        .into_iter()
        .flatten()
        .filter(|g| !raw(g, "statement").trim().is_empty())
        .map(|g| {
            (
                raw(g, "statement").to_owned(),
                raw(g, "conditions").to_owned(),
            )
        })
        .collect();
    let mut candidates = None;
    let mut ids = vec![];
    if !statements.is_empty() {
        let posts = sqlx::query_scalar::<_, Value>(CANDIDATES)
            .bind(owner)
            .fetch_all(&mut *tx)
            .await?;
        ids = related(&posts, &statements);
        candidates = Some(posts);
    }
    if ids.is_empty() {
        let notes = sqlx::query_as(
            "SELECT left(title,180),left(summary,600) FROM experiences
             WHERE owner=$1 AND space='personal' ORDER BY created_at DESC,id DESC LIMIT 80",
        )
        .bind(owner)
        .fetch_all(&mut *tx)
        .await?;
        if !notes.is_empty() {
            let posts = match candidates {
                Some(posts) => posts,
                None => {
                    sqlx::query_scalar(CANDIDATES)
                        .bind(owner)
                        .fetch_all(&mut *tx)
                        .await?
                }
            };
            ids = related(&posts, &notes);
        }
    }
    tx.commit().await?;
    Ok(ids)
}
