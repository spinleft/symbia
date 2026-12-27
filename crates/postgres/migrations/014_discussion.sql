-- Use this projection for both the model input and the public citation checks.
-- A corrected interpretation must not silently reuse the uncorrected text.
CREATE VIEW discussion_comments AS
SELECT c.item,c.id,c.parent,c.body,c.created_at,c.author
FROM comments c JOIN items i ON i.id=c.item AND i.status='published'
WHERE c.author<>'symbia' AND c.body ~ '[^[:space:]]'
  AND EXISTS (
    SELECT FROM source_refs s
    WHERE s.kind='comment' AND s.active AND s.item=c.item AND s.source_id=c.id
      AND s.author=c.author AND s.body=c.body AND s.correction=''
  );

-- One current event per thread. Replacing its ID fences out in-flight results.
-- Previous calls retain their own official ledger entries, even after withdrawal.
CREATE TABLE discussion_jobs (
    item text PRIMARY KEY REFERENCES items ON DELETE CASCADE,
    id text UNIQUE NOT NULL DEFAULT gen_random_uuid()::text,
    status text NOT NULL DEFAULT 'pending'
      CHECK(status IN ('pending','running','done','failed','uncertain')),
    debit text REFERENCES usage_ledger,
    attempts integer NOT NULL DEFAULT 0,
    run_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    first_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    lease_until timestamptz,
    blocks jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(blocks)='array'),
    total integer NOT NULL DEFAULT 0,
    included integer NOT NULL DEFAULT 0 CHECK(included BETWEEN 0 AND total),
    partial boolean NOT NULL DEFAULT false
);
CREATE INDEX discussion_due ON discussion_jobs(run_at,first_at,id) WHERE status='pending';
CREATE INDEX discussion_running ON discussion_jobs(lease_until) WHERE status='running';

CREATE FUNCTION queue_discussion(target text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    -- Serialize changes even before the first job exists and when two changes
    -- together remove the last eligible comments. Never lock the article here.
    PERFORM pg_advisory_xact_lock(hashtext('symbia.discussion'),hashtext(target));
    IF NOT EXISTS(SELECT FROM discussion_comments WHERE item=target) THEN
        DELETE FROM discussion_jobs WHERE item=target;
        RETURN;
    END IF;
    INSERT INTO discussion_jobs AS j(item,run_at)
    VALUES(target,clock_timestamp()+interval '3 seconds')
    ON CONFLICT(item) DO UPDATE SET
        id=excluded.id,status='pending',debit=NULL,attempts=0,lease_until=NULL,
        blocks='[]',total=0,included=0,partial=false,
        first_at=CASE WHEN j.status='pending' THEN j.first_at ELSE excluded.first_at END,
        run_at=CASE WHEN j.status='pending'
                    THEN least(excluded.run_at,j.first_at+interval '30 seconds')
                    ELSE excluded.run_at END;
END $$;

CREATE FUNCTION discussion_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME='items' THEN
        PERFORM queue_discussion(NEW.id);
        RETURN NULL;
    END IF;
    IF TG_TABLE_NAME='source_refs' THEN
        IF OLD.kind IS DISTINCT FROM 'comment' AND NEW.kind IS DISTINCT FROM 'comment' THEN
            RETURN NULL;
        END IF;
    END IF;
    IF TG_OP<>'INSERT' AND (TG_OP='DELETE' OR OLD.item IS DISTINCT FROM NEW.item) THEN
        PERFORM queue_discussion(OLD.item);
    END IF;
    IF TG_OP<>'DELETE' THEN PERFORM queue_discussion(NEW.item); END IF;
    RETURN NULL;
END $$;

-- Withdrawing an article deactivates all its sources in one statement. Never
-- rescan its thread once per comment. The topic trigger owns hidden articles.
CREATE FUNCTION discussion_sources_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target text;
BEGIN
    FOR target IN
        SELECT DISTINCT d.item
        FROM previous_refs p FULL JOIN current_refs c ON c.id=p.id
        CROSS JOIN LATERAL (VALUES(p.item,p.kind,p.active),(c.item,c.kind,c.active))
            AS d(item,kind,active)
        JOIN items i ON i.id=d.item AND i.status='published'
        WHERE d.kind='comment' AND d.active AND p IS DISTINCT FROM c
        ORDER BY d.item
    LOOP
        PERFORM queue_discussion(target);
    END LOOP;
    RETURN NULL;
END $$;

-- capture_comment already registers every newly published comment, including
-- replies, question answers and accepted reviews. Queue once via that source.
CREATE TRIGGER discussion_source AFTER INSERT OR DELETE ON source_refs
    FOR EACH ROW EXECUTE FUNCTION discussion_changed();
CREATE TRIGGER discussion_source_update AFTER UPDATE ON source_refs
    REFERENCING OLD TABLE AS previous_refs NEW TABLE AS current_refs
    FOR EACH STATEMENT EXECUTE FUNCTION discussion_sources_changed();
CREATE TRIGGER discussion_text AFTER UPDATE OF id,item,parent,author,body,created_at ON comments
    FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION discussion_changed();
CREATE TRIGGER discussion_remove AFTER DELETE ON comments
    FOR EACH ROW EXECUTE FUNCTION discussion_changed();
-- Corrections lock the source before invalidating the discussion. Follow the
-- same order on withdrawal, after the revision has retired its source rows.
CREATE CONSTRAINT TRIGGER discussion_topic AFTER UPDATE OF title,status ON items
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW WHEN (OLD.title IS DISTINCT FROM NEW.title OR OLD.status IS DISTINCT FROM NEW.status)
    EXECUTE FUNCTION discussion_changed();

INSERT INTO discussion_jobs(item) SELECT DISTINCT item FROM discussion_comments;
