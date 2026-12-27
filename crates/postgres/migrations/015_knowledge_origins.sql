-- Record the actual producing call. Earlier rows cannot be attributed from
-- today's configured model or the latest job on the same article.
ALTER TABLE claims ADD COLUMN inference_debit text REFERENCES usage_ledger;
ALTER TABLE relations ADD COLUMN inference_debit text REFERENCES usage_ledger;

-- A completed private proposition survives revocation. Each citation may
-- have come from a different successful run, including a previous grant.
-- Ignore any self-reported model fields and keep receipt ids server-side.
CREATE FUNCTION knowledge_origin(member_id text, entry jsonb)
RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT (entry - 'provider' - 'mode' - 'model' - 'billing') ||
      CASE WHEN NOT (entry ? 'receipt') THEN '{"mode":"unknown"}'::jsonb
           WHEN l.id IS NULL THEN '{"mode":"invalid"}'::jsonb
           ELSE jsonb_build_object('provider',l.provider,'model',l.model,'billing',l.status,
                 'mode',CASE WHEN l.provider='demo' THEN 'demo' ELSE 'live' END) END
    FROM (SELECT entry->>'receipt' AS receipt) e
    LEFT JOIN usage_ledger l ON l.id=e.receipt AND l.payer=member_id
      AND l.purpose='automation' AND l.automation_rule IS NOT NULL
      AND l.run_status='succeeded' AND l.status IN ('charged','uncertain')
      AND coalesce(l.provider,'')<>'' AND coalesce(l.model,'')<>''
$$;

CREATE VIEW attributed_knowledge AS
SELECT owner,key,updated_at,
    knowledge_origin(owner,payload) || jsonb_build_object('evidence',(
        SELECT jsonb_agg(knowledge_origin(owner,e) ORDER BY n)
        FROM jsonb_array_elements(payload->'evidence') WITH ORDINALITY AS entries(e,n)
    )) AS payload
FROM personal_knowledge;
