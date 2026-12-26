-- Resolve a query only if active public evidence identifies one concept.
-- Stop at the second meaning and cap the number of mentions on a hub.
WITH candidates AS (
    SELECT m.concept FROM mentions m JOIN live_claims c ON c.id=m.claim
    WHERE lower(m.label)=lower($1)
    UNION ALL
    SELECT k.id FROM concepts k WHERE lower(k.name)=lower($1) AND EXISTS (
        SELECT FROM mentions m JOIN live_claims c ON c.id=m.claim WHERE m.concept=k.id
    )
), meanings AS (
    SELECT DISTINCT concept FROM candidates
    LIMIT 2
), hits AS (
    SELECT s.item FROM mentions m JOIN live_claims c ON c.id=m.claim
    JOIN source_refs s ON s.id=c.source_ref JOIN items i ON i.id=s.item
    WHERE m.concept=(SELECT min(concept) FROM meanings HAVING count(*)=1)
      AND i.status NOT IN ('withdrawn','draft')
    ORDER BY m.claim LIMIT 40
)
SELECT DISTINCT item FROM hits ORDER BY item LIMIT 20
