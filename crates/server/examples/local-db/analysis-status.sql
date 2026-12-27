-- Only the current public revision and generation count. No authored text,
-- credentials, private data or model output appears in the report.
, jobs AS MATERIALIZED (
    SELECT p.id AS item, j.id, j.stage, j.strategy, j.status, j.result,
        j.attempts, u.failure_code, u.provider, u.run_status,
        j.stage IN ('extract','reassess','backfill') AS extraction,
        j.strategy=2 AND u.provider='gateway' AND u.event=j.id
          AND u.run_status='succeeded' AND u.status='charged' AS real
    FROM posts p JOIN graph_jobs j ON j.source_ref=p.ref AND j.generation=p.generation
    LEFT JOIN usage_ledger u ON u.id=j.debit AND u.payer='official'
), usage_by_post AS MATERIALIZED (
    -- A job's debit only identifies its last attempt. The ledger event
    -- references that same job on every attempt, including paid retries.
    SELECT j.item, count(*) AS calls,
        count(*) FILTER (WHERE u.run_status IN ('failed','discarded')) AS retries,
        sum(coalesce(u.total_tokens,u.token_amount,0)) FILTER (WHERE u.status='charged') AS tokens,
        sum(u.prompt_tokens) AS prompt, sum(u.completion_tokens) AS completion,
        sum(u.token_reserved) FILTER (WHERE u.status IN ('reserved','uncertain')) AS outstanding
    FROM jobs j JOIN usage_ledger u ON u.event=j.id
    WHERE j.strategy=2 AND u.payer='official' AND u.provider='gateway'
    GROUP BY j.item
), points AS MATERIALIZED (
    SELECT p.id AS item, c.id, c.kind, f.features->>'proposition' AS proposition,
        length(trim(f.features->>'resultQuote')) >= 2
            AND strpos(c.excerpt, trim(f.features->>'resultQuote')) > 0
            AND strpos(i.body, c.excerpt) > 0 AS quoted,
        (SELECT count(*) FROM fragment_features x WHERE x.claim=c.id AND x.channel='semantic') >= 2 AS indexed
    FROM posts p JOIN live_claims c ON c.source_ref=p.ref AND c.generation=p.generation
    JOIN items i ON i.id=p.id AND i.version=p.version
    JOIN search_fragments f ON f.claim=c.id AND f.generation=p.generation AND f.strategy=2
    WHERE EXISTS(SELECT FROM jobs j WHERE j.item=p.id AND j.extraction AND j.status='done' AND j.real)
), progress AS MATERIALIZED (
    SELECT p.id AS item,r.summary,r.sources->0->'terms' AS terms
    FROM posts p JOIN jobs j ON j.item=p.id AND j.real AND j.extraction AND j.status='done'
    JOIN progress_revisions r ON r.event=j.id AND r.item=p.id AND r.item_version=p.version
    WHERE NOT r.invalidated
), labels AS MATERIALIZED (
    SELECT c.item,trim(m.label) AS label FROM points c JOIN mentions m ON m.claim=c.id
    UNION
    SELECT r.item,trim(term->>'label') FROM progress r
    CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(r.terms)='array' THEN r.terms ELSE '[]'::jsonb END
    ) term
), edges AS MATERIALIZED (
    SELECT r.id, a.item AS lhs, b.item AS rhs
    FROM live_relations r JOIN points a ON a.id=r.left_claim JOIN points b ON b.id=r.right_claim
    WHERE a.item<>b.item
), links AS MATERIALIZED (
    SELECT DISTINCT least(lhs,rhs) AS lhs, greatest(lhs,rhs) AS rhs FROM edges
), counts AS (
    SELECT p.id,p.version,p.generation,p.action,
        (SELECT count(*) FROM jobs j WHERE j.item=p.id AND j.extraction AND j.status='done' AND j.real) AS extracts,
        (SELECT count(*) FROM progress r WHERE r.item=p.id AND trim(r.summary)<>'') AS summaries,
        (SELECT count(*) FROM points c WHERE c.item=p.id) AS points,
        (SELECT count(*) FROM points c WHERE c.item=p.id AND c.kind IN ('report','method','observation')
          AND trim(c.proposition)<>'') AS propositions,
        (SELECT count(*) FROM points c WHERE c.item=p.id AND trim(c.proposition)<>'' AND c.quoted) AS "quotedResults",
        (SELECT count(*) FROM points c WHERE c.item=p.id AND c.indexed) AS "indexedPoints",
        (SELECT count(*) FROM labels l WHERE l.item=p.id AND l.label<>'') AS concepts,
        (SELECT count(*) FROM links l WHERE p.id IN (l.lhs,l.rhs)) AS relations,
        coalesce(max(u.calls),0) AS calls, coalesce(max(u.tokens),0) AS tokens,
        coalesce(max(u.outstanding),0) AS "outstandingTokens",
        count(*) FILTER (WHERE j.status='done' AND j.provider='demo' AND j.extraction) AS demo,
        count(*) FILTER (WHERE j.status='pending') AS pending,
        count(*) FILTER (WHERE j.status='running') AS running,
        count(*) FILTER (WHERE j.status IN ('failed','uncertain')) AS failed,
        count(*) FILTER (WHERE j.status='no_candidate') AS unmatched,
        count(*) FILTER (WHERE j.status='checked' AND j.strategy=2) AS checked,
        jsonb_agg(jsonb_build_object('stage',j.stage,'attempts',j.attempts,
          'code',coalesce(j.failure_code,j.result,j.status))) FILTER (
            WHERE j.status IN ('failed','uncertain') OR (j.attempts>0 AND j.status='pending')) AS failures
    FROM posts p LEFT JOIN jobs j ON j.item=p.id LEFT JOIN usage_by_post u ON u.item=p.id
    GROUP BY p.id,p.version,p.generation,p.action
)
SELECT jsonb_build_object(
    'posts',count(*),'analyzed',count(*) FILTER (WHERE extracts>0),'summarized',count(*) FILTER (WHERE summaries>0),
    'points',coalesce(sum(points),0),'propositions',coalesce(sum(propositions),0),
    'quotedResults',coalesce(sum("quotedResults"),0),'indexedPoints',coalesce(sum("indexedPoints"),0),
    'concepts',coalesce(sum(concepts),0),'relations',(SELECT count(*) FROM links),'edges',(SELECT count(*) FROM edges),
    'calls',coalesce(sum(calls),0),'tokens',coalesce(sum(tokens),0),
    'promptTokens',(SELECT coalesce(sum(prompt),0) FROM usage_by_post),
    'completionTokens',(SELECT coalesce(sum(completion),0) FROM usage_by_post),
    'failedAttempts',(SELECT coalesce(sum(retries),0) FROM usage_by_post),
    'outstandingTokens',coalesce(sum("outstandingTokens"),0),
    'publicTokensToday',coalesce((SELECT charged FROM budget_counters WHERE scope='daily'
        AND unit='tokens' AND bucket=date_trunc('day',now(),'UTC')),0),
    'publicTokensReserved',coalesce((SELECT outstanding FROM budget_counters WHERE scope='daily'
        AND unit='tokens' AND bucket=date_trunc('day',now(),'UTC')),0),
    'pending',coalesce(sum(pending),0),'running',coalesce(sum(running),0),'failed',coalesce(sum(failed),0),
    'eligible',count(*) FILTER (WHERE action IN ('new','replace_demo')),
    'upgradeEligible',count(*) FILTER (WHERE action='upgrade'),
    'skipped',count(*) FILTER (WHERE action IN ('protected','unknown','missing_source','incomplete')),
    'items',coalesce(jsonb_agg(jsonb_strip_nulls(to_jsonb(c)) ORDER BY id),'[]'::jsonb))
FROM counts c
