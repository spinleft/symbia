-- The WebView owns the persistent device session. Its in-memory API session
-- is replaced on restore and is revoked when the device session is deleted.
ALTER TABLE auth_sessions
  ADD COLUMN parent_digest text REFERENCES auth_sessions(digest) ON DELETE CASCADE,
  ADD COLUMN native_device boolean NOT NULL DEFAULT false,
  ADD CHECK (parent_digest IS NULL OR (NOT native_device AND parent_digest <> digest));
CREATE UNIQUE INDEX auth_session_device_child ON auth_sessions(parent_digest)
  WHERE parent_digest IS NOT NULL;

-- Only the public request ID is carried across the GitHub redirect.
ALTER TABLE auth_pending ADD COLUMN native_request text;
CREATE TABLE native_logins (
  id text PRIMARY KEY,
  proof_hash text UNIQUE NOT NULL,
  bind_hash text UNIQUE NOT NULL,
  code_hash text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  expires_at timestamptz NOT NULL,
  approved_session text REFERENCES auth_sessions(digest) ON DELETE CASCADE,
  device_session text REFERENCES auth_sessions(digest) ON DELETE CASCADE,
  first_login boolean NOT NULL DEFAULT false,
  first_login_owner text,
  denied boolean NOT NULL DEFAULT false
);
CREATE INDEX native_login_expiry ON native_logins(expires_at);
CREATE INDEX native_login_approval ON native_logins(approved_session)
  WHERE approved_session IS NOT NULL;
CREATE INDEX native_login_device ON native_logins(device_session)
  WHERE device_session IS NOT NULL;
