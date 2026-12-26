SELECT id,name,avatar,role,CASE WHEN $2 THEN banned ELSE false END AS banned
           FROM users u WHERE $2 OR u.id=$1 OR u.id='symbia' OR $3 OR u.id IN (
             SELECT author FROM items WHERE status NOT IN ('withdrawn','draft')
             UNION SELECT c.author FROM comments c JOIN items i ON c.item=i.id WHERE i.status NOT IN ('withdrawn','draft')
             UNION SELECT e.author FROM evidence e JOIN items i ON e.item=i.id WHERE i.status NOT IN ('withdrawn','draft')
             UNION SELECT author FROM practices WHERE NOT withdrawn
             UNION SELECT "requestedBy" FROM visible_answers
           ) ORDER BY id LIMIT 1000
