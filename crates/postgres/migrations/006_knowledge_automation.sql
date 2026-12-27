-- Opt-in is a revision-scoped capability. Replace it by deleting and
-- inserting a new rule. Never carry queued work over to a new grant.
CREATE TABLE knowledge_rules (
  owner text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  revision text NOT NULL DEFAULT gen_random_uuid()::text,
  connection_id text NOT NULL,
  model text NOT NULL,
  grant_version text NOT NULL,
  policy_revision bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner,revision)
);

-- Persist source identities only. The worker re-reads the current source,
-- model grant and policy before sending and before accepting a result.
CREATE TABLE knowledge_jobs (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  owner text NOT NULL,
  rule_revision text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('post','bookmark','experience')),
  target text NOT NULL,
  version int NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','running','succeeded','failed','uncertain')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz,
  error text,
  debit text,
  finished_at timestamptz,
  UNIQUE (owner,rule_revision,kind,target,version),
  FOREIGN KEY (owner,rule_revision) REFERENCES knowledge_rules(owner,revision) ON DELETE CASCADE
);
CREATE UNIQUE INDEX knowledge_job_running ON knowledge_jobs(owner) WHERE status='running';
CREATE INDEX knowledge_job_pending ON knowledge_jobs(created_at,id) WHERE status='pending';
CREATE INDEX knowledge_job_leases ON knowledge_jobs(lease_until) WHERE status='running';
CREATE INDEX knowledge_job_source ON knowledge_jobs(target,kind,owner);

CREATE FUNCTION revoke_knowledge_policy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM knowledge_rules WHERE owner=NEW.id;
  RETURN NULL;
END $$;
CREATE TRIGGER revoke_knowledge_policy
  AFTER UPDATE OF model_policy_revision,banned,experience_mode ON users
  FOR EACH ROW WHEN (NEW.model_policy_revision<>OLD.model_policy_revision
                     OR NEW.banned OR NEW.experience_mode='off')
  EXECUTE FUNCTION revoke_knowledge_policy();

CREATE FUNCTION queue_knowledge_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  member_id text;
  authorization_id text;
  source_kind text;
  source_id text;
  source_version int;
BEGIN
  IF TG_TABLE_NAME='items' THEN
    IF TG_OP='UPDATE' AND OLD.version=NEW.version AND OLD.status=NEW.status THEN
      RETURN NULL;
    END IF;
    IF TG_OP<>'INSERT' THEN
      -- An edit invalidates every reader's old work. It must never cause
      -- charges to a reader who only bookmarked an earlier version.
      DELETE FROM knowledge_jobs WHERE target=OLD.id AND kind IN ('post','bookmark');
    END IF;
    IF TG_OP='DELETE' OR NEW.status<>'published' OR NEW.agent IS NOT NULL THEN
      RETURN NULL;
    END IF;
    member_id := NEW.author;
    source_kind := 'post';
    source_id := NEW.id;
    source_version := NEW.version;
  ELSIF TG_TABLE_NAME='marks' THEN
    IF TG_OP='DELETE' THEN
      IF OLD.kind='bookmark' THEN
        DELETE FROM knowledge_jobs WHERE owner=OLD.owner AND kind='bookmark' AND target=OLD.target;
      END IF;
      RETURN NULL;
    END IF;
    IF NEW.kind<>'bookmark' THEN
      RETURN NULL;
    END IF;
    member_id := NEW.owner;
    source_kind := 'bookmark';
    source_id := NEW.target;
    -- Serialize with edits so a concurrent revision cannot leave an old
    -- bookmark job behind. Publication time does not restrict eligibility.
    SELECT version INTO source_version FROM items
      WHERE id=NEW.target AND status='published' FOR SHARE;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
  ELSE
    IF TG_OP<>'INSERT' AND OLD.space='personal' THEN
      DELETE FROM knowledge_jobs WHERE owner=OLD.owner AND kind='experience' AND target=OLD.id;
    END IF;
    IF TG_OP='DELETE' OR NEW.space<>'personal' THEN
      RETURN NULL;
    END IF;
    member_id := NEW.owner;
    source_kind := 'experience';
    source_id := NEW.id;
    source_version := NEW.revision;
  END IF;

  SELECT r.revision INTO authorization_id
    FROM knowledge_rules r JOIN users u ON u.id=r.owner
    WHERE r.owner=member_id AND NOT u.banned AND u.experience_mode<>'off'
      AND r.policy_revision=u.model_policy_revision
    FOR KEY SHARE OF r;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  -- A bookmark can import one's pre-authorization post, but do not pay
  -- twice when the same version already has an author job.
  IF source_kind='bookmark' AND EXISTS (
    SELECT FROM knowledge_jobs WHERE owner=member_id AND rule_revision=authorization_id
      AND kind='post' AND target=source_id AND version=source_version
  ) THEN
    RETURN NULL;
  END IF;
  INSERT INTO knowledge_jobs(owner,rule_revision,kind,target,version)
    VALUES (member_id,authorization_id,source_kind,source_id,source_version)
    ON CONFLICT (owner,rule_revision,kind,target,version) DO NOTHING;
  RETURN NULL;
END $$;

CREATE TRIGGER queue_knowledge_item AFTER INSERT OR UPDATE OF version,status OR DELETE ON items
  FOR EACH ROW EXECUTE FUNCTION queue_knowledge_source();
CREATE TRIGGER queue_knowledge_mark AFTER INSERT OR DELETE ON marks
  FOR EACH ROW EXECUTE FUNCTION queue_knowledge_source();
CREATE TRIGGER queue_knowledge_experience AFTER INSERT OR UPDATE OR DELETE ON experiences
  FOR EACH ROW EXECUTE FUNCTION queue_knowledge_source();
