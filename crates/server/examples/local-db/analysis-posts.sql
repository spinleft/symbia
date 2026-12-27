-- Shared read-only plan. Keep paid, ambiguous, corrected and manually
-- reviewed generations out of automatic retries, including partial runs.
WITH quality AS MATERIALIZED (
    -- v2 was the first workflow with a review marker. Only exact earlier
    -- markers may be upgraded, never untagged or future versions.
    SELECT 'post-quality-v'||n||':' AS prefix, 'reviewed_v'||n AS current_tag,
           ARRAY(SELECT 'reviewed_v'||v FROM generate_series(2,n-1) v) AS supported
    FROM (VALUES ($2::integer)) AS target(n)
), candidates AS MATERIALIZED (
    SELECT i.id, i.version, s.id AS ref, s.generation,
      CASE
        WHEN s.id IS NULL OR i.author='symbia' THEN 'missing_source'
        WHEN s.correction<>'' OR NOT source_supported(s,NULL) OR EXISTS(
            SELECT FROM block_inputs b JOIN answer_blocks a ON a.id=b.block
            JOIN public_answers pa ON pa.id=a.answer
            WHERE b.source_ref=s.id AND b.generation=s.generation AND pa.status IN ('running','published')
        ) OR EXISTS(
            SELECT FROM claims c WHERE c.source_ref=s.id AND (
                c.status<>'candidate' OR EXISTS(SELECT FROM corrections x WHERE x.claim=c.id)
                OR EXISTS(SELECT FROM claim_reviews x WHERE x.claim=c.id)
                OR EXISTS(SELECT FROM mentions m WHERE m.claim=c.id AND m.locked)
                OR EXISTS(SELECT FROM concept_history h WHERE h.claim=c.id AND h.actor<>'symbia')
                OR EXISTS(SELECT FROM evidence e WHERE e.claim_id=c.id)
                OR EXISTS(SELECT FROM practice_links l WHERE l.claim_id=c.id)
            )
        ) THEN 'protected'
        WHEN EXISTS(SELECT FROM local_fixture WHERE id=q.prefix||'done:'||s.id) THEN 'upgraded'
        -- The root identifies the review version, even for zero-point posts.
        -- Each chunk must share that exact version and have its own receipt.
        WHEN root.result=q.current_tag OR root.result=ANY(q.supported) THEN CASE
            WHEN EXISTS(
                SELECT FROM graph_jobs j LEFT JOIN usage_ledger u ON u.id=j.debit
                WHERE j.source_ref=s.id AND j.generation=s.generation AND j.status<>'obsolete'
                  -- A fully settled rejected v1 link is not a failed extraction.
                  -- Preserve its receipt. Do not revive or retry the old job.
                  AND (j.status IN ('pending','running','uncertain') OR
                    (j.status='failed' AND (j.stage='first' AND j.strategy=2
                       AND u.status='charged' AND u.run_status='failed' AND u.event=j.id
                       AND u.failure_code='output_rejected' AND u.provider='gateway'
                       AND EXISTS(SELECT FROM local_fixture WHERE id='post-quality-v1:done:'||s.id)
                    ) IS NOT TRUE) OR
                    (j.stage IN ('extract','reassess','backfill') AND
                     (j.stage<>'extract' OR j.status<>'done' OR j.strategy<>2 OR j.claim IS NOT NULL OR j.input_key<>''
                      OR j.result IS DISTINCT FROM root.result OR u.event IS DISTINCT FROM j.id
                      OR u.payer IS DISTINCT FROM 'official' OR u.provider IS DISTINCT FROM 'gateway'
                      OR u.run_status IS DISTINCT FROM 'succeeded' OR u.status IS DISTINCT FROM 'charged')))
            ) OR EXISTS(
                SELECT FROM graph_jobs j JOIN usage_ledger u ON u.event=j.id
                WHERE j.source_ref=s.id AND j.generation=s.generation AND u.payer='official'
                  AND (u.status IS DISTINCT FROM 'charged' OR u.run_status='running')
            ) THEN 'incomplete'
            WHEN root.result=q.current_tag THEN 'current_quality'
            ELSE 'upgrade'
        END
        WHEN EXISTS(SELECT FROM graph_jobs j LEFT JOIN usage_ledger u ON u.id=j.debit
            WHERE j.source_ref=s.id AND j.generation=s.generation AND
              (j.strategy<>1 OR j.status IN ('running','uncertain')
               OR (j.debit IS NOT NULL AND u.provider IS DISTINCT FROM 'demo'))
        ) THEN 'existing_or_in_flight'
        WHEN EXISTS(SELECT FROM graph_jobs j JOIN usage_ledger u ON u.id=j.debit
            WHERE j.source_ref=s.id AND j.generation=s.generation AND j.stage IN ('extract','reassess','backfill')
              AND u.provider='demo' AND u.payer='official'
        ) THEN 'replace_demo'
        WHEN EXISTS(SELECT FROM graph_jobs j WHERE j.source_ref=s.id AND j.generation=s.generation
            AND j.status='pending' AND j.stage IN ('extract','reassess') AND j.part=0
            AND j.input_key='' AND j.claim IS NULL AND j.debit IS NULL AND j.attempts=0)
            AND NOT EXISTS(SELECT FROM claims c WHERE c.source_ref=s.id AND c.generation=s.generation)
            THEN 'new'
        ELSE 'unknown'
      END AS action
    FROM items i LEFT JOIN source_refs s
      ON s.kind='item' AND s.active AND s.item=i.id AND s.version=i.version
    LEFT JOIN graph_jobs root ON root.source_ref=s.id AND root.generation=s.generation
      AND root.stage='extract' AND root.strategy=2 AND root.part=0
      AND root.claim IS NULL AND root.input_key='' AND root.status='done'
    CROSS JOIN quality q
    WHERE i.status='published' AND ($1::text IS NULL OR i.id=$1)
), posts AS MATERIALIZED (
    SELECT id,version,ref,generation,
      CASE WHEN action='upgrade'
            AND EXISTS(SELECT FROM local_fixture WHERE id=q.prefix||'snapshot')
            AND NOT EXISTS(SELECT FROM local_fixture WHERE id=q.prefix||'source:'||ref||':'||generation)
          THEN 'outside_batch'
          ELSE action END AS action
    FROM candidates CROSS JOIN quality q
)
