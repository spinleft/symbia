SELECT id,name,role,enabled,owner FROM agents WHERE owner IS NULL OR owner=$1 OR $2
          OR id IN (SELECT agent FROM items WHERE status NOT IN ('withdrawn','draft')
          UNION SELECT c.agent FROM comments c JOIN items i ON i.id=c.item WHERE i.status NOT IN ('withdrawn','draft')) ORDER BY id
