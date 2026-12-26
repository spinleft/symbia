NOT r.invalidated AND NOT EXISTS (
  SELECT FROM jsonb_array_elements(r.sources) AS refs(s)
  WHERE NOT EXISTS (
    SELECT FROM source_refs src
    WHERE src.id=s->>'sourceRef' AND source_supported(src,NULL)
      AND src.generation::text=s->>'generation' AND src.version::text=s->>'version'
      AND src.kind=s->>'kind' AND src.source_id=s->>'id'
      AND (src.item=r.item OR (src.kind='practice' AND EXISTS (
        SELECT FROM practices p JOIN practice_links l ON l.practice=p.id
        WHERE p.id=src.source_id AND l.item=r.item AND NOT p.withdrawn)))
  )
)
