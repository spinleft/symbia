-- Legacy public links express a relationship, not necessarily the same claim.
ALTER TABLE relations ADD COLUMN same_proposition boolean NOT NULL DEFAULT false;

-- Each row is one private proposition with the evidence used to write it.
-- Remove the whole group when one source disappears: its statement, conditions
-- and reasons may also contain information from that source.
CREATE TABLE personal_knowledge (
  owner text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key text NOT NULL,
  payload jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner,key),
  CHECK ((jsonb_typeof(payload->'evidence')='array'
          AND jsonb_array_length(payload->'evidence')>0) IS TRUE)
);

-- Index just the evidence rather than descriptions or the full payload.
-- A post revision can invalidate groups belonging to several readers.
CREATE INDEX personal_knowledge_sources ON personal_knowledge
  USING gin ((payload->'evidence') jsonb_path_ops);

CREATE FUNCTION forget_knowledge_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='experiences' THEN
    DELETE FROM personal_knowledge
    WHERE owner=OLD.owner AND (payload->'evidence') @>
          jsonb_build_array(jsonb_build_object('source','experience','id',OLD.id));
  ELSIF TG_TABLE_NAME='marks' THEN
    DELETE FROM personal_knowledge
    WHERE owner=OLD.owner AND (payload->'evidence') @>
          jsonb_build_array(jsonb_build_object('item',OLD.target));
  ELSIF TG_TABLE_NAME='items' THEN
    IF TG_OP='UPDATE' AND OLD.version=NEW.version AND OLD.status=NEW.status THEN
      RETURN NULL;
    END IF;
    DELETE FROM personal_knowledge
    WHERE (payload->'evidence') @> jsonb_build_array(jsonb_build_object('item',OLD.id));
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER forget_knowledge_experience AFTER UPDATE OR DELETE ON experiences
  FOR EACH ROW WHEN (OLD.space='personal') EXECUTE FUNCTION forget_knowledge_source();
CREATE TRIGGER forget_knowledge_bookmark AFTER DELETE ON marks
  FOR EACH ROW WHEN (OLD.kind='bookmark') EXECUTE FUNCTION forget_knowledge_source();
CREATE TRIGGER forget_knowledge_item AFTER UPDATE OF version,status OR DELETE ON items
  FOR EACH ROW EXECUTE FUNCTION forget_knowledge_source();
