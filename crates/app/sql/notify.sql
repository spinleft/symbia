INSERT INTO notices(id,owner,item,message,question_id,comment_id)
 SELECT gen_random_uuid()::text,owner,$1,$2,$4,$5 FROM (
   SELECT owner FROM marks WHERE kind='subscribe' AND
   target IN (
      SELECT $1::text
      UNION ALL
      SELECT l.target FROM item_links l JOIN items i ON i.id=l.item AND i.version=l.version
       WHERE l.item=$1 AND l.purpose='evidence'
      UNION ALL
      SELECT l.item FROM item_links l JOIN items i ON i.id=l.item AND i.version=l.version
       WHERE l.target=$1 AND l.purpose='evidence' AND i.status NOT IN ('withdrawn','draft'))
   UNION SELECT author FROM items WHERE id=$1 AND $3::text IS NOT NULL
   UNION SELECT author FROM demands WHERE question=$4
   UNION SELECT c.author FROM comments c JOIN comments r ON r.parent=c.id WHERE r.id=$5 AND c.item=$1
 ) recipients WHERE owner IS DISTINCT FROM $3::text
