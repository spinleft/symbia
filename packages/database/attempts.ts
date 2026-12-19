// Frozen part of migration 001. Append changes as new migrations.
// The legacy fingerprint is deliberately restricted to unversioned reports.
// New trials have distinct public IDs, even for matching text on one version.
export const attemptDDL = `
ALTER TABLE evidence ADD COLUMN IF NOT EXISTS used_version int;
ALTER TABLE evidence ADD COLUMN IF NOT EXISTS linked_version int;
CREATE UNIQUE INDEX IF NOT EXISTS evidence_legacy_once
 ON evidence(item,author,md5(source),outcome,md5(body)) WHERE used_version IS NULL;
DROP INDEX IF EXISTS evidence_once;
ALTER TABLE practice_links ADD COLUMN IF NOT EXISTS used_version int;
ALTER TABLE practice_links ADD COLUMN IF NOT EXISTS evidence_id text REFERENCES evidence(id);
CREATE INDEX IF NOT EXISTS linked_feedback ON practice_links(evidence_id) WHERE evidence_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS attempts(
 id text PRIMARY KEY, owner text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 item text NOT NULL, used_version int NOT NULL, revision int NOT NULL DEFAULT 1,
 status text NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','in_progress','recorded','cancelled')),
 conditions text NOT NULL, expected text NOT NULL, control text NOT NULL, steps jsonb NOT NULL,
 outcome text NOT NULL DEFAULT 'unverified' CHECK(outcome IN ('unverified','success','partial','failure')),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(item,used_version) REFERENCES revisions(item,version)
);
CREATE INDEX IF NOT EXISTS attempts_owner_recent ON attempts(owner,updated_at DESC,id);
CREATE TABLE IF NOT EXISTS attempt_requests(
 owner text REFERENCES users(id) ON DELETE CASCADE, key_hash text NOT NULL, signature text NOT NULL,
 attempt text REFERENCES attempts(id) ON DELETE SET NULL, revision int NOT NULL,
 PRIMARY KEY(owner,key_hash)
);
`
