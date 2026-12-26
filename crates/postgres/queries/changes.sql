WITH page AS (
       SELECT * FROM public_changes WHERE seq > $1::bigint ORDER BY seq LIMIT $2
     )
     SELECT instance.id AS "instanceId", clock.value < $1::bigint OR ($1::bigint>0 AND $3::text IS NULL) OR
         ($3::text IS NOT NULL AND $3<>instance.id) AS reset, c.seq::text AS cursor,
       c.kind,c.object_id AS id,c.item,c.version,c.used_version,
       CASE
         WHEN c.status != 'published' THEN c.status
         WHEN c.item IS NOT NULL AND (i.id IS NULL OR i.status IN ('withdrawn','draft')) THEN 'withdrawn'
         WHEN c.kind IN ('practice','link') AND NOT EXISTS (
           SELECT FROM practices p WHERE p.id=c.object_id AND NOT p.withdrawn) THEN 'withdrawn'
         WHEN c.kind='answer' AND NOT EXISTS (
           SELECT FROM visible_answers a WHERE a.id=c.object_id) THEN 'invalidated'
         WHEN c.kind='graph' AND NOT EXISTS (
           SELECT FROM source_refs s WHERE s.id=c.object_id AND source_visible(s)
             AND s.version=c.version AND s.generation=c.used_version) THEN 'invalidated'
         WHEN c.kind='progress' AND NOT EXISTS (
           SELECT FROM progress_revisions r WHERE r.item=c.item AND r.version=c.version AND /*visible*/
         ) THEN 'invalidated'
         ELSE 'published' END AS status
     FROM change_clock clock CROSS JOIN graph_instance instance
     LEFT JOIN page c ON true LEFT JOIN items i ON i.id=c.item
     ORDER BY c.seq
