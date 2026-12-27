-- Restrict postings before scoring. Rank signals are never evidence.
WITH seed AS MATERIALIZED (
    SELECT * FROM source_refs WHERE id=$1 AND active
), keys AS MATERIALIZED (
    SELECT DISTINCT channel,feature FROM (
        SELECT f.channel,f.feature FROM live_claims c
        INNER JOIN fragment_features f ON f.claim=c.id
        WHERE c.source_ref=$1 AND ($2='' OR c.id=$2)
        UNION ALL SELECT 'word',unnest($3::text[])
    ) k ORDER BY channel,feature LIMIT 76
), postings AS MATERIALIZED (
    SELECT k.channel,k.feature,x.claim FROM keys k
    CROSS JOIN LATERAL (
        -- An ordered lower-bound seek also bounds work for an extremely hot
        -- term. Equality outside the window removes neighboring index keys.
        SELECT f.channel,f.feature,f.claim FROM fragment_features f
        WHERE (f.channel,f.feature)>=(k.channel,k.feature) AND f.claim<>$2
        ORDER BY f.channel,f.feature,f.indexed_at DESC,f.claim LIMIT 50
    ) x
    WHERE (x.channel,x.feature)=(k.channel,k.feature)
), linked_items AS MATERIALIZED (
    SELECT item FROM seed WHERE item IS NOT NULL
    UNION SELECT l.target FROM seed s JOIN items i ON i.id=s.item
        JOIN link_status l ON l.item=i.id AND l.version=i.version
        WHERE l.purpose='evidence' AND l.state='current'
    LIMIT 14
), direct AS MATERIALIZED (
    SELECT x.id FROM linked_items i CROSS JOIN LATERAL (
        SELECT r.id FROM source_refs r WHERE r.item=i.item AND r.active AND r.id<>$1
        ORDER BY r.kind,r.created_at DESC LIMIT 50
    ) x LIMIT 50
), hints AS (
    SELECT channel,claim,
           1.0/count(*) OVER (PARTITION BY channel,feature) AS weight FROM postings
    UNION ALL
    SELECT 'direct',x.id,1 FROM direct d
    CROSS JOIN LATERAL (
        SELECT c.id FROM live_claims c WHERE c.source_ref=d.id
           AND c.status<>'superseded' AND c.kind NOT IN ('question','plan')
           ORDER BY (c.status='reviewed') DESC,c.id LIMIT 3
    ) x
    UNION ALL
    SELECT 'neighbor',x.claim,1 FROM (
        SELECT right_claim claim FROM live_relations WHERE left_claim=$2
        UNION ALL SELECT left_claim FROM live_relations WHERE right_claim=$2
        LIMIT 50
    ) x
    UNION ALL
    SELECT 'alias',x.claim,1 FROM mentions m
    CROSS JOIN LATERAL (
        SELECT claim FROM mentions WHERE concept=m.concept AND claim<>$2 LIMIT 50
    ) x WHERE m.claim=$2
), eligible AS (
    -- Apply the thread boundary to every retrieval channel before awarding
    -- rank slots. Graph maintenance ($4 IS NULL) remains cross-question.
    SELECT h.* FROM hints h
    WHERE $4::text IS NULL OR NOT EXISTS (
        SELECT 1 FROM claims c JOIN source_refs r ON r.id=c.source_ref
        JOIN comments m ON m.id=r.source_id AND m.item=r.item
        WHERE c.id=h.claim AND r.kind='comment' AND r.item=(SELECT item FROM seed)
          AND m.question_id IS NOT NULL AND m.question_id<>$4
    )
), ranked AS (
    SELECT channel,claim,count(*) AS hits,
       rank() OVER (PARTITION BY channel ORDER BY sum(weight) DESC) AS n,
       row_number() OVER (PARTITION BY channel ORDER BY sum(weight) DESC,claim) AS slot
    FROM eligible GROUP BY channel,claim
    -- One shared character pair alone is too weak to earn a ranking slot.
    HAVING channel NOT IN ('zh_pair','semantic') OR count(*)>=2
), fused AS (
    -- Score binary semantic facets by cosine similarity. Probe only the 50
    -- highest-ranked matches, never a cross product of the corpus.
    SELECT k.claim,sum(CASE WHEN channel='semantic' THEN
          0.12 * hits / sqrt(greatest(1,
            (SELECT count(*) FROM keys WHERE channel='semantic')
            * (SELECT count(*) FROM fragment_features f WHERE f.claim=k.claim AND f.channel='semantic'))::numeric)
        ELSE (CASE WHEN channel='zh_pair' THEN 2.0 ELSE 1.0 END)/(60+n) END) AS score
    FROM ranked k WHERE slot<=50 GROUP BY k.claim
), dedup AS (
    SELECT c.id claim,c.version AS claim_version,c.body AS point,c.kind point_kind,
        c.status point_status,c.excerpt,c.conditions,
        r.id,r.kind,r.source_id,r.item,r.author,r.version,r.generation,
        coalesce((SELECT features->>'correction' FROM search_fragments WHERE claim=c.id),'') AS correction,
        (SELECT features->>'proposition' FROM search_fragments WHERE claim=c.id AND generation=c.generation) proposition,
        COALESCE(l.practice,r.practice_id,r.id) AS trial,f.score,
        first_value(r.id) OVER (PARTITION BY COALESCE(l.practice,r.practice_id,r.id)
            ORDER BY f.score DESC,c.id) AS representative,
        row_number() OVER (PARTITION BY r.id ORDER BY f.score DESC,(c.status='reviewed') DESC,c.id) AS n
    FROM fused f CROSS JOIN LATERAL (
        SELECT c.* FROM live_claims c WHERE c.id=f.claim AND c.status<>'superseded' LIMIT 1
    ) c JOIN source_refs r ON r.id=c.source_ref
    LEFT JOIN LATERAL (SELECT practice FROM practice_links
        WHERE r.kind='evidence' AND evidence_id=r.source_id LIMIT 1) l ON true
    -- The parent text is context. Its individual non-question points can
    -- supply precise evidence. Explicit questions never support an answer.
    WHERE ($2='' OR r.id<>$1)
      AND r.kind<>'question' AND c.kind NOT IN ('question','plan')
      AND ($2<>'' OR NOT EXISTS (
          SELECT 1 FROM evidence e WHERE e.id=r.evidence_id AND e.outcome IN ('failure','challenge')
      ))
      AND NOT EXISTS(
        SELECT FROM seed s JOIN practice_links p ON
            (p.practice=s.practice_id AND p.evidence_id=r.evidence_id)
            OR (p.practice=r.practice_id AND p.evidence_id=s.evidence_id)
    )
)
SELECT * FROM dedup WHERE representative=id AND n<=CASE WHEN $2='' THEN 3 ELSE 1 END
ORDER BY score DESC,(point_status='reviewed') DESC,n,source_id,claim LIMIT 10
