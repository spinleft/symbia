-- Attachments belong to a single, private, versioned review. They never enter
-- item_images (the public image endpoint) before the owner approves publication.
ALTER TABLE automation_drafts ADD COLUMN links jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(links)='array' AND (action='post' OR links='[]'));

CREATE TABLE pending_images (
    id text PRIMARY KEY,
    draft_id text REFERENCES automation_drafts(id) ON DELETE CASCADE,
    proposal_id text REFERENCES agent_proposals(id) ON DELETE CASCADE,
    position integer NOT NULL,
    caption text NOT NULL,
    data bytea NOT NULL,
    CHECK (num_nonnulls(draft_id,proposal_id)=1),
    UNIQUE(draft_id,position),
    UNIQUE(proposal_id,position)
);

CREATE FUNCTION pending_image_list(draft text, proposal text) RETURNS jsonb
LANGUAGE sql STABLE AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'caption',caption) ORDER BY position),'[]')
    FROM pending_images WHERE draft_id=draft OR proposal_id=proposal
$$;

-- Also covers the expiry sweep and cascade deletion of private source notes.
CREATE FUNCTION forget_pending_images() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME='automation_drafts' THEN
        DELETE FROM pending_images WHERE draft_id=NEW.id;
    ELSE
        DELETE FROM pending_images WHERE proposal_id=NEW.id;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER clear_draft_images AFTER UPDATE OF status ON automation_drafts
    FOR EACH ROW WHEN (NEW.status<>'pending') EXECUTE FUNCTION forget_pending_images();
CREATE TRIGGER clear_proposal_images AFTER UPDATE OF status ON agent_proposals
    FOR EACH ROW WHEN (NEW.status<>'pending') EXECUTE FUNCTION forget_pending_images();
