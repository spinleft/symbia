SELECT a.id AS "attemptId",a.item AS "itemId",a.used_version AS "usedVersion",
       i.version AS "currentVersion",coalesce(i.title,'') AS title,
       coalesce(i.conditions,'') AS conditions, a.conditions AS mine, a.control, a.steps,
       alerts.cursor,alerts.reasons
     FROM attempts a
     JOIN users u ON u.id=a.owner AND u.experience_mode!='off'
     LEFT JOIN items i ON i.id=a.item AND i.status NOT IN ('withdrawn','draft')
     JOIN LATERAL (
       SELECT max(seq)::text AS cursor,array_agg(DISTINCT reason ORDER BY reason) AS reasons
       FROM (
         SELECT c.seq,
           CASE WHEN c.status='withdrawn' THEN 'withdrawal'
                WHEN c.status='invalidated' THEN 'review'
                WHEN c.kind='item' THEN 'revision'
                WHEN c.kind='feedback' THEN 'feedback'
                ELSE 'practice' END AS reason
         FROM public_changes c
         WHERE c.item=a.item AND c.seq>a.track_after AND (
           (c.kind='item' AND c.version>=a.used_version)
           OR (c.kind IN ('feedback','link') AND coalesce(c.used_version,c.version)=a.used_version
             AND (c.kind!='link' OR EXISTS (
               SELECT FROM practices p WHERE p.id=c.object_id AND NOT p.withdrawn
             )))
         )
         UNION ALL
         SELECT c.seq,'withdrawal'
         FROM practice_links l JOIN public_changes c ON c.object_id=l.practice AND c.kind='practice'
         WHERE l.item=a.item AND coalesce(l.used_version,l.version)=a.used_version
           AND c.status='withdrawn' AND c.seq>a.track_after
       ) changes
     ) alerts ON alerts.cursor IS NOT NULL
     WHERE a.owner=$1 AND a.track_after IS NOT NULL AND a.status!='cancelled' AND a.id>$2
     ORDER BY a.id LIMIT $3
