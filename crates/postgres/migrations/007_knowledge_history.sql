-- Retain only the fact and size of the first import when a grant is
-- revoked. No original content, credentials or individual source ids.
CREATE TABLE knowledge_initializations (
    owner text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    first_revision text NOT NULL,
    total bigint NOT NULL DEFAULT 0 CHECK (total>=0)
);
ALTER TABLE knowledge_jobs ADD COLUMN is_history boolean NOT NULL DEFAULT false;
ALTER TABLE knowledge_rules ADD COLUMN resume_at timestamptz;
CREATE INDEX knowledge_jobs_owner_time ON knowledge_jobs(owner,created_at DESC,id DESC);
CREATE INDEX knowledge_history_posts ON items(author,id)
    WHERE status='published' AND agent IS NULL;

-- Both the consent screen and the transactional import use precisely this
-- account-scoped set, independent of feed, reader and search limits.
CREATE FUNCTION knowledge_history_sources(member_id text)
RETURNS TABLE(kind text, target text, version integer, created_at timestamptz)
LANGUAGE sql STABLE AS $$
    SELECT 'post'::text,i.id,i.version,i.created_at
      FROM items i
     WHERE i.author=member_id AND i.agent IS NULL AND i.status='published'
    UNION ALL
    SELECT 'bookmark',i.id,i.version,i.created_at
      FROM marks m JOIN items i ON i.id=m.target
     WHERE m.owner=member_id AND m.kind='bookmark'
       AND i.author<>member_id AND i.status='published'
    UNION ALL
    SELECT 'experience',e.id,e.revision,e.created_at
      FROM experiences e
     WHERE e.owner=member_id AND e.space='personal'
$$;
