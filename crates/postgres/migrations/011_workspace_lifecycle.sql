CREATE INDEX tasks_by_owner ON tasks(owner,created_at DESC,id DESC) WHERE owner IS NOT NULL;

-- A private working copy must not outlive its source (including a cascaded
-- deletion of an automation draft when a source experience is removed).
CREATE FUNCTION forget_working_copy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    member text;
    target text;
BEGIN
    IF TG_TABLE_NAME='items' THEN
        member := OLD.author;
        target := 'post:' || OLD.id || '/' || OLD.version;
    ELSE
        member := OLD.owner;
        target := CASE WHEN TG_TABLE_NAME='automation_drafts' THEN 'draft/' ELSE 'proposal/' END
            || OLD.id || '/' || OLD.revision;
        DELETE FROM deferred_reviews WHERE owner=member AND slot=target;
        target := 'pending:' || target;
    END IF;
    DELETE FROM composer_drafts WHERE owner=member AND slot=target;
    RETURN NULL;
END $$;
CREATE TRIGGER remove_post_copy AFTER DELETE ON items
    FOR EACH ROW EXECUTE FUNCTION forget_working_copy();
CREATE TRIGGER expire_post_copy AFTER UPDATE OF status,version ON items
    FOR EACH ROW WHEN (NEW.version<>OLD.version OR NEW.status<>OLD.status)
    EXECUTE FUNCTION forget_working_copy();
CREATE TRIGGER remove_proposal_copy AFTER DELETE ON agent_proposals
    FOR EACH ROW EXECUTE FUNCTION forget_working_copy();
CREATE TRIGGER expire_proposal_copy AFTER UPDATE OF status,revision ON agent_proposals
    FOR EACH ROW WHEN (NEW.revision<>OLD.revision OR NEW.status<>OLD.status)
    EXECUTE FUNCTION forget_working_copy();
CREATE TRIGGER remove_automation_copy AFTER DELETE ON automation_drafts
    FOR EACH ROW EXECUTE FUNCTION forget_working_copy();
CREATE TRIGGER expire_automation_copy AFTER UPDATE OF status,revision ON automation_drafts
    FOR EACH ROW WHEN (NEW.revision<>OLD.revision OR NEW.status<>OLD.status)
    EXECUTE FUNCTION forget_working_copy();
