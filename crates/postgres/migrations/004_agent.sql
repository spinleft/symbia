-- An external agent submits only an independently written public candidate.
-- No private experience identifier or conversation is needed to post a draft.
CREATE TABLE agent_proposals (
 id text PRIMARY KEY,
 owner text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 connection text NOT NULL,
 space text NOT NULL,
 event_hash text NOT NULL,
 signature text NOT NULL,
 target jsonb,
 public_payload jsonb,
 reason text,
 revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
 status text NOT NULL DEFAULT 'pending'
   CHECK (status IN ('pending','approved','ignored','expired')),
 result jsonb,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '7 days'),
 UNIQUE(owner,connection,space,event_hash),
 -- Terminal rows are replay receipts. Do not retain draft text or a private rationale.
 CHECK ((status='pending') = (target IS NOT NULL)),
 CHECK ((status='pending') = (public_payload IS NOT NULL)),
 CHECK (status='pending' OR reason IS NULL),
 CHECK ((status IN ('approved','ignored')) = (result IS NOT NULL))
);
CREATE INDEX agent_inbox ON agent_proposals(owner,created_at DESC,id) WHERE status='pending';
CREATE INDEX agent_expiry ON agent_proposals(expires_at) WHERE status='pending';
