SELECT i.version,
    EXISTS(SELECT FROM graph_jobs j JOIN source_refs s ON j.source_ref=s.id AND j.generation=s.generation
        WHERE s.active AND s.item=i.id AND j.stage IN ('extract','reassess') AND j.status IN ('pending','running')) AS pending,
    (SELECT max(version) FROM progress_revisions WHERE item=i.id) AS latest,
    (SELECT json_agg(cards ORDER BY version DESC) FROM (
      SELECT r.version,r.item_version AS "itemVersion",r.created_at AS "createdAt",
        r.summary,r.conditions,r.question,r.sources
      FROM progress_revisions r WHERE r.item=i.id AND /*visible*/
      ORDER BY r.version DESC LIMIT 11
    ) cards) AS cards
    FROM items i WHERE i.id=$1 AND i.status NOT IN ('withdrawn','draft')
