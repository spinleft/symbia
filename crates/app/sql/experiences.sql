SELECT id,title,summary,conditions,outcome,origin,details,space,revision,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt" FROM (WITH candidates AS (SELECT id,title,created_at,conditions,summary || ' ' || conditions || ' ' || details::text AS document FROM experiences WHERE owner=$1 AND ($5::text IS NULL OR space=$5)), scored AS (
    SELECT id,created_at,
      (SELECT COALESCE(sum(CASE WHEN strpos(lower(title),word)>0 THEN 4
         WHEN strpos(lower(document),word)>0 THEN 1 ELSE 0 END),0) FROM unnest($2::text[]) word) AS score,
      (SELECT count(*) FROM unnest($3::text[]) word
        WHERE strpos(lower(conditions),word)>0) AS env
    FROM candidates
  ) SELECT id FROM scored WHERE (score>0 OR cardinality($2::text[])=0)
    AND (score>0 OR env>0 OR cardinality($3::text[])=0)
    ORDER BY env DESC,score DESC,created_at DESC,id DESC LIMIT 21 OFFSET $4) ranked JOIN experiences USING(id)
