SELECT i.id,i.title,i.body,i.status,i.author,i.agent,i.conditions,
 i.tags,i.version,i.invite,i.created_at AS "createdAt",i.updated_at AS "updatedAt",
 COALESCE((SELECT json_agg(json_build_object('id',im.id,'caption',im.caption) ORDER BY im.position)
    FROM item_images im WHERE im.item=i.id),'[]'::json) AS images,
 (SELECT json_build_object(
    'sources',count(DISTINCT source),'total',count(*),
    'success',count(*) FILTER(WHERE outcome='success'),
    'partial',count(*) FILTER(WHERE outcome='partial'),
    'failure',count(*) FILTER(WHERE outcome='failure'),
    'challenge',count(*) FILTER(WHERE outcome='challenge'),
    'unverified',count(*) FILTER(WHERE outcome='unverified')
  ) FROM (
    SELECT e.source,e.outcome FROM evidence e WHERE e.item=i.id
    UNION ALL SELECT p.source,p.entry->>'outcome' FROM practice_links l JOIN practices p ON p.id=l.practice
      WHERE l.item=i.id AND NOT p.withdrawn AND l.evidence_id IS NULL
  ) reports) AS "reports",
 (SELECT count(*)::int FROM marks WHERE target=i.id AND kind='like') AS likes,
 (SELECT count(*)::int FROM comments WHERE item=i.id) AS comments,
 (SELECT count(*)::int FROM marks WHERE target=i.id AND kind='bookmark') AS bookmarks,
 (SELECT count(distinct source)::int FROM evidence WHERE item=i.id) AS evidence,
 COALESCE((SELECT json_agg(q ORDER BY q."createdAt",q.id)
    FROM public_questions q WHERE q."itemId"=i.id),'[]'::json) AS questions
 FROM items i WHERE i.status NOT IN ('withdrawn','draft')
