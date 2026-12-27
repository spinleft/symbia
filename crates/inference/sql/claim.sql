-- Bound and order a small queue window before locking one row. In particular,
-- do not evaluate the live claim visibility function for every waiting job.
WITH due AS MATERIALIZED (
    SELECT j.id,j.source_ref,j.first_at,j.stage,j.claim FROM graph_jobs j
    WHERE j.status='pending' AND j.run_at<=now() AND j.stage=$1
      AND ($2::boolean OR j.strategy<>2)
      AND (j.stage<>'extra' OR EXISTS (SELECT 1 FROM graph_jobs f
        WHERE f.claim=j.claim AND f.stage='first' AND f.status='checked'))
    ORDER BY j.run_at,j.first_at,j.id LIMIT 256
), ordered AS MATERIALIZED (
    SELECT d.id FROM due d
    CROSS JOIN LATERAL (
        SELECT author,active FROM source_refs WHERE id=d.source_ref LIMIT 1
    ) r
    LEFT JOIN graph_turns a ON a.scope='author' AND a.target=r.author
    LEFT JOIN graph_turns t ON t.scope='source' AND t.target=d.source_ref
    WHERE r.active AND NOT EXISTS (SELECT 1 FROM graph_turns b WHERE b.scope='blocked-author'
        AND b.target=r.author AND b.served>now())
    ORDER BY a.served NULLS FIRST,t.served NULLS FIRST,d.first_at,d.id
), locked AS MATERIALIZED (
    SELECT j.* FROM ordered o CROSS JOIN LATERAL (
        SELECT * FROM graph_jobs WHERE id=o.id AND status='pending' AND run_at<=now()
        LIMIT 1 FOR UPDATE SKIP LOCKED
    ) j LIMIT 1
)
-- Keep byte positions in source_refs (title + LF + body + LF + conditions)
-- while exposing only the revision body as quotable article text.
SELECT j.*,r.kind,r.source_id,r.item,r.author,r.version,
       CASE WHEN r.kind='item' THEN rev.body ELSE r.body END body,
       rev.title,rev.conditions source_conditions,
       coalesce(octet_length(rev.title)+1,0) body_start,
       CASE WHEN j.claim IS NULL THEN r.correction ELSE coalesce((
           SELECT features->>'correction' FROM search_fragments WHERE claim=j.claim),'') END correction,
       (SELECT jsonb_build_object('excerpt',q.excerpt,'kind',q.kind,'body',a.body)
        FROM corrections a JOIN claims q ON q.id=a.claim
        WHERE a.id=j.input_key AND q.source_ref=j.source_ref) edit,
       (SELECT features->>'proposition' FROM search_fragments WHERE claim=c.id AND generation=c.generation) proposition,
       c.version claim_version,c.body AS point,c.kind point_kind,c.status point_status,c.excerpt,c.conditions
FROM locked j JOIN source_refs r ON r.id=j.source_ref AND r.active AND r.generation=j.generation
LEFT JOIN revisions rev ON rev.item=r.original AND rev.version=r.version
LEFT JOIN live_claims c ON c.id=j.claim
