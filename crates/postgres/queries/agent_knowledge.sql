-- A shortlist, never a complete evidentiary record. Read the live article before relying on it.
SELECT jsonb_build_object(
  'id',i.id,'version',i.version,'title',i.title,'excerpt',left(i.body,360),
  'conditions',left(i.conditions,240),'url','/i/'||i.id,
  'claims',coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id',c.id,'version',c.version,'kind',c.kind,'status',c.status,
      'body',left(c.body,280),'conditions',left(c.conditions,220),
      'sourceKind',c.source_kind,'sourceId',c.source_id,'sourceVersion',c.source_version,
      'hasConflict',EXISTS(SELECT FROM live_relations r WHERE r.kind='conflicts'
          AND c.id IN (r.left_claim,r.right_claim))
    ) ORDER BY c.rank DESC,c.id)
    FROM (
       SELECT p.*,s.kind AS source_kind,s.version AS source_version,s.source_id,
          (SELECT count(*) FROM unnest($2::text[]) term
             WHERE strpos(lower(p.body||' '||p.conditions),term)>0) AS rank
       FROM source_refs s JOIN live_claims p ON p.source_ref=s.id
       WHERE s.item=i.id AND s.active
       ORDER BY rank DESC, p.id LIMIT 3
    ) c
  ),'[]'::jsonb),
  'counterexamples',coalesce((
    SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM (
      SELECT id,outcome,claim_id AS "claimId",left(body,220) AS excerpt,used_version AS "usedVersion"
      FROM evidence WHERE item=i.id AND outcome IN ('failure','challenge')
      ORDER BY created_at DESC,id LIMIT 2
    ) e
  ),'[]'::jsonb),
  'failedPractices',coalesce((
    SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM (
      SELECT p.id,l.claim_id AS "claimId",left(p.entry->>'summary',220) AS excerpt,l.used_version AS "usedVersion"
      FROM practice_links l JOIN practices p ON p.id=l.practice
      WHERE l.item=i.id AND NOT p.withdrawn AND l.evidence_id IS NULL AND p.entry->>'outcome'='failure'
      ORDER BY p.created_at DESC,p.id LIMIT 2
    ) e
  ),'[]'::jsonb)
)
FROM unnest($1::text[]) WITH ORDINALITY picks(id,pos) JOIN items i ON i.id=picks.id
WHERE i.status='published'
ORDER BY picks.pos
