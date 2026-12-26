SELECT a.id,a.item AS "itemId",a.used_version AS "usedVersion",a.revision,a.status,
       a.conditions,a.expected,a.control,a.steps,a.outcome,a.track_after IS NOT NULL AS tracking,
       to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",to_char(a.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "updatedAt",
       i.version AS "currentVersion",COALESCE(r.title,'') AS title,
       COALESCE(r.body,'') AS "usedBody",COALESCE(r.conditions,'') AS "usedConditions"
     FROM attempts a
     LEFT JOIN items i ON i.id=a.item AND i.status NOT IN ('withdrawn','draft')
     LEFT JOIN revisions r ON r.item=i.id AND r.version=a.used_version
       AND r.status NOT IN ('withdrawn','draft')
     WHERE a.owner=$1 AND ($2::text IS NULL OR a.id=$2) AND ($3::text IS NULL OR a.item=$3)
       AND ($4::text='' OR strpos(lower(concat_ws(' ',r.title,a.conditions,a.expected,
         a.control,a.steps::text)),lower($4))>0)
     ORDER BY a.updated_at DESC,a.id LIMIT 21 OFFSET $5
