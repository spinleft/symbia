-- The public progress stream also contains comments, questions and evidence.
-- For the article guide, follow only this revision's own extraction jobs and
-- their receipts. A later discussion event must never replace its summary.
WITH work AS (
    SELECT j.id, j.part, j.stage, j.status, j.input_key, j.debit, s.id AS ref,
           s.generation, s.version, s.item
    FROM items i
    JOIN source_refs s ON s.item=i.id AND s.version=i.version AND s.kind='item' AND s.active
    JOIN graph_jobs j ON j.source_ref=s.id AND j.generation=s.generation
    WHERE i.id=$1 AND i.status='published' AND j.status<>'obsolete'
        -- A new revision starts in the ordinary queue until first claimed.
        AND (j.strategy=2 OR (j.stage IN ('extract','backfill','reassess')
              AND j.status IN ('pending','running')))
), parts AS (
    SELECT j.part, j.status, l.model, l.id AS receipt, r.summary, r.sources->0->'terms' AS terms
    FROM work j
    LEFT JOIN usage_ledger l ON l.id=j.debit AND l.event=j.id AND l.provider='gateway'
       AND l.payer='official' AND l.purpose='maintenance' AND l.run_status='succeeded'
    LEFT JOIN progress_revisions r ON r.event=j.id AND r.item=j.item
       AND r.item_version=j.version AND j.input_key=''
       AND r.sources @> jsonb_build_array(jsonb_build_object('sourceRef',j.ref,
               'kind','item','generation',j.generation,'version',j.version,'id',j.item))
       AND /*visible*/
    WHERE j.stage IN ('extract','backfill','reassess')
), article AS (
    SELECT CASE
        WHEN bool_or(status IN ('failed','uncertain')) THEN 'failed'
        WHEN bool_or(status='running') THEN 'running'
        WHEN bool_or(status='pending') THEN 'pending'
        WHEN bool_and(status='done' AND receipt IS NOT NULL) THEN 'done'
        ELSE 'unavailable'
    END AS status,
    max(model) AS model,
    CASE WHEN bool_and(summary IS NOT NULL)
         THEN string_agg(nullif(btrim(summary),''), E'\n\n' ORDER BY part) END AS summary
    FROM parts
)
SELECT jsonb_build_object(
    'status',status,
    'model',coalesce(model,''),
    'summary',CASE WHEN status='done' THEN coalesce(summary,'') ELSE '' END,
    'terms',CASE WHEN status='done' THEN (
        SELECT coalesce(jsonb_agg(term ORDER BY part,n),'[]'::jsonb) FROM (
            SELECT DISTINCT ON (lower(term->>'label')) term,part,n
            FROM parts CROSS JOIN LATERAL jsonb_array_elements(
                CASE WHEN jsonb_typeof(terms)='array' THEN terms ELSE '[]'::jsonb END
            ) WITH ORDINALITY AS t(term,n)
            ORDER BY lower(term->>'label'),part,n
        ) unique_terms
    ) ELSE '[]'::jsonb END,
    'relatedPending',EXISTS(
        SELECT FROM work WHERE stage IN ('first','extra') AND status IN ('pending','running')
    )
) FROM article
