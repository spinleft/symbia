SELECT
   (SELECT count(*)::int FROM items WHERE author!='symbia' AND agent IS NULL AND status!='withdrawn') AS originals,
   (SELECT count(*)::int FROM evidence WHERE outcome='success') AS successes,
   (SELECT count(*)::int FROM live_claims WHERE status='disputed') AS disputes,
   (SELECT count(*)::int FROM tasks WHERE status='accepted') AS accepted,
   (SELECT count(*)::int FROM live_claims WHERE status='reviewed') AS reviewed,
   (SELECT count(*)::int FROM (SELECT item FROM item_links GROUP BY item HAVING count(*)>1) b) AS crossposts,
   (SELECT count(*)::int FROM evidence) AS outcomes
