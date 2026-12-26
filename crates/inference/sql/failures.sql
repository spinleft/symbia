-- Failure reports are an independent lane, not a cutoff in the positive ranking.
-- Keep the target source of each conflict so unrelated conclusions survive.
WITH targets AS (
    SELECT coalesce(t.claim,t.id) id,t.claim,r.item,r.practice_id
    FROM jsonb_to_recordset($1::jsonb) t(id text,claim text)
    JOIN source_refs r ON r.id=t.id
), parents AS (
    SELECT id,claim,item FROM targets
    UNION SELECT t.id,t.claim,l.item FROM targets t JOIN practice_links l ON l.practice=t.practice_id
), negatives AS (
    SELECT p.id AS target,x.* FROM parents p CROSS JOIN LATERAL (
        SELECT r.id,e.used_version AS tested_version FROM evidence e
        JOIN source_refs r ON r.kind='evidence' AND r.source_id=e.id AND r.active
        WHERE e.item=p.item AND (e.claim_id IS NULL OR e.claim_id=p.claim)
            AND e.outcome IN ('failure','challenge')
        ORDER BY e.created_at DESC LIMIT 7
    ) x
    UNION ALL
    SELECT p.id,x.* FROM parents p CROSS JOIN LATERAL (
        SELECT r.id,l.used_version FROM practice_links l
        JOIN practices pr ON pr.id=l.practice AND pr.entry->>'outcome'='failure'
        JOIN source_refs r ON r.kind='practice' AND r.source_id=pr.id AND r.active
        WHERE l.item=p.item AND l.evidence_id IS NULL AND NOT pr.withdrawn
          AND (l.claim_id IS NULL OR l.claim_id=p.claim) LIMIT 7
    ) x
    UNION ALL
    SELECT t.id,x.source_ref,NULL::int FROM targets t CROSS JOIN LATERAL (
        SELECT c.source_ref FROM live_relations rel
        JOIN live_claims c ON c.id=CASE WHEN rel.left_claim=t.claim THEN rel.right_claim ELSE rel.left_claim END
        WHERE (rel.left_claim=t.claim OR rel.right_claim=t.claim) AND rel.kind='conflicts'
        LIMIT 7
    ) x
)
SELECT r.id,r.kind,r.source_id,r.item,r.version,r.generation,r.correction,left(r.body,300) excerpt,
       n.tested_version,true AS counterexample,n.targets,
       (r.kind='comment' AND r.item=($1::jsonb->0->>'item') AND EXISTS(
          SELECT FROM comments m WHERE m.id=r.source_id AND m.item=r.item
          AND m.question_id IS NOT NULL AND m.question_id<>($1::jsonb->0->>'question_id')
       )) AS other_thread,
       (SELECT practice FROM practice_links WHERE evidence_id=r.evidence_id LIMIT 1) AS linked_trial
FROM (SELECT id,min(tested_version) AS tested_version,array_agg(DISTINCT target ORDER BY target) targets
      FROM negatives GROUP BY id) n
JOIN source_refs r ON r.id=n.id WHERE r.active ORDER BY r.id LIMIT 7
