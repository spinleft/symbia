-- One private library per account. Keep the original 'personal' identifier
-- for older clients and for source checks in previously installed triggers.
LOCK TABLE experiences, auth_tokens, mcp_codes, mcp_grants, mcp_consent
    IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE library_owners ON COMMIT DROP AS
    SELECT DISTINCT owner FROM experiences WHERE space <> 'personal';

-- Neither an old space-specific credential nor a reader of the original
-- personal library has consent to read the combined collection. Revoking
-- grants cascades to refresh receipts. Unaffected accounts keep their grants.
DELETE FROM auth_tokens WHERE space <> 'personal'
    OR ('experience:read'=ANY(scopes) AND owner_id IN (SELECT owner FROM library_owners));
DELETE FROM mcp_codes WHERE space <> 'personal'
    OR ('experience:read'=ANY(scopes) AND owner_id IN (SELECT owner FROM library_owners));
DELETE FROM mcp_grants WHERE space <> 'personal'
    OR ('experience:read'=ANY(scopes) AND owner_id IN (SELECT owner FROM library_owners));
DELETE FROM mcp_consent WHERE 'experience:read'=ANY(scopes)
    AND session_hash IN (SELECT digest FROM auth_sessions WHERE owner_id IN (SELECT owner FROM library_owners));

-- The existing policy trigger cancels knowledge jobs before moving any
-- source. Changing the library must never dispatch a model call by itself.
UPDATE users SET model_policy_revision=model_policy_revision+1
    WHERE id IN (SELECT owner FROM library_owners);

-- Prefer the original personal id (including its knowledge citations).
-- Preserve project source ids and their associated drafts, including the
-- rare case where a project references both copies of the same observation.
CREATE TEMP TABLE library_duplicates ON COMMIT DROP AS
    SELECT id, keep FROM (
        SELECT id, first_value(id) OVER (
            PARTITION BY owner, fingerprint
            ORDER BY (space='personal') DESC, created_at, id
        ) AS keep
        FROM experiences WHERE owner IN (SELECT owner FROM library_owners)
    ) ranked WHERE id<>keep;
DELETE FROM library_duplicates d USING experiences e, experiences k
    WHERE e.id=d.id AND k.id=d.keep AND (
        (e.title,e.summary,e.conditions,e.outcome,e.details)
            IS DISTINCT FROM (k.title,k.summary,k.conditions,k.outcome,k.details)
        OR EXISTS (SELECT FROM automation_sources WHERE experience_id=e.id)
    );
UPDATE experience_events r SET experience=d.keep FROM library_duplicates d WHERE r.experience=d.id;
DELETE FROM experiences e USING library_duplicates d WHERE e.id=d.id;

-- A linked copy or a pre-existing inconsistent fingerprint must remain
-- separately editable. A later edit will compute its ordinary fingerprint.
WITH copies AS (
    SELECT id, row_number() OVER (PARTITION BY owner,fingerprint
        ORDER BY (space='personal') DESC,created_at,id) AS ordinal
    FROM experiences WHERE owner IN (SELECT owner FROM library_owners)
)
UPDATE experiences e SET fingerprint='legacy:'||e.id FROM copies c
    WHERE c.id=e.id AND c.ordinal>1;
UPDATE experiences SET space='personal' WHERE space<>'personal';

-- The former space on an event/proposal is part of its immutable retry key.
-- Keep historical receipts separate, but reject new non-personal grants.
ALTER TABLE experiences ADD CONSTRAINT experiences_personal CHECK (space='personal');
ALTER TABLE auth_tokens ADD CONSTRAINT auth_tokens_personal CHECK (space='personal');
ALTER TABLE mcp_codes ADD CONSTRAINT mcp_codes_personal CHECK (space='personal');
ALTER TABLE mcp_grants ADD CONSTRAINT mcp_grants_personal CHECK (space='personal');
