SELECT jsonb_strip_nulls(jsonb_build_object(
    'id',p.id,'status',p.status,'revision',p.revision,
    'target',p.target,'publicPayload',p.public_payload,'reason',p.reason,
    'images',pending_image_list(NULL,p.id),
    'editing',EXISTS(SELECT FROM composer_drafts WHERE owner=p.owner AND slot='pending:proposal/'||p.id||'/'||p.revision),
    'space',p.space,'client',coalesce(t.name,m.name,p.connection),
    'createdAt',p.created_at,'expiresAt',p.expires_at,
    'targetTitle',CASE p.target->>'action'
        WHEN 'answer' THEN q.body WHEN 'feedback' THEN c.body ELSE i.title END
))
FROM agent_proposals p
LEFT JOIN auth_tokens t ON t.owner_id=p.owner AND t.id=p.connection
LEFT JOIN mcp_grants g ON g.owner_id=p.owner AND g.id=p.connection
LEFT JOIN mcp_clients m ON m.id=g.client_id
LEFT JOIN items i ON i.id=p.target->>'itemId' AND i.status='published'
    AND i.version=(p.target->>'version')::integer
LEFT JOIN questions q ON q.id=p.target->>'questionId' AND q.item=i.id
LEFT JOIN live_claims c ON c.id=p.target->>'claimId' AND c.version=(p.target->>'claimVersion')::integer
    AND i.id IS NOT NULL
WHERE p.owner=$1 AND p.status='pending' AND p.expires_at>clock_timestamp()
ORDER BY p.created_at DESC,p.id LIMIT 100
