SELECT t.id,t.item AS "itemId",t.title,t.status,t.owner,
 CASE WHEN t.status='accepted' OR t.owner=$1 OR $2 THEN t.result END AS result,t.created_at AS "createdAt",
 CASE WHEN t.status='accepted' OR t.owner=$1 OR $2 THEN t.challenge END AS challenge,
 CASE WHEN t.status='accepted' OR t.owner=$1 OR $2 THEN t.source END AS source
 FROM tasks t JOIN items i ON i.id=t.item WHERE i.status NOT IN ('draft','withdrawn') ORDER BY t.created_at DESC LIMIT 100
