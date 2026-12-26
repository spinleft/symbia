SELECT p.id,p.author,p.entry,p.source,p.created_at AS "createdAt",
   COALESCE((SELECT json_agg(json_build_object('id',i.id,'title',i.title,'claimId',l.claim_id,
     'version',i.version,'linkedVersion',l.version,'usedVersion',l.used_version,
     'cited',l.cited,'evidenceId',l.evidence_id,'status',i.status) ORDER BY i.created_at DESC)
     FROM practice_links l JOIN items i ON l.item=i.id
     WHERE l.practice=p.id AND i.status NOT IN ('withdrawn','draft')),'[]'::json) AS links
   FROM practices p WHERE NOT p.withdrawn
