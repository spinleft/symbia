// Migration 004. The billing record survives deletion of a project or rule.
// Project membership points to existing notes, never a second copy of them.
export const automationDDL = `
ALTER TABLE usage_ledger ADD COLUMN automation_rule text;
CREATE INDEX usage_automation ON usage_ledger(payer,automation_rule,created_at)
 WHERE automation_rule IS NOT NULL;

CREATE TABLE automation_projects(
 id text PRIMARY KEY, owner text NOT NULL REFERENCES users ON DELETE CASCADE,
 name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(owner,id)
);
CREATE TABLE automation_sources(
 id text PRIMARY KEY, owner text NOT NULL, project_id text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('experience','chat','step')),
 experience_id text REFERENCES experiences ON DELETE CASCADE,
 title text, body text, expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(owner,project_id) REFERENCES automation_projects(owner,id) ON DELETE CASCADE,
 UNIQUE(project_id,experience_id),
 CHECK((kind='experience' AND experience_id IS NOT NULL AND title IS NULL AND body IS NULL AND expires_at IS NULL)
    OR (kind!='experience' AND experience_id IS NULL AND title IS NOT NULL AND body IS NOT NULL AND expires_at IS NOT NULL))
);
CREATE INDEX automation_expiry ON automation_sources(expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX automation_notes ON automation_sources(experience_id);
CREATE TABLE automation_previews(
 id text PRIMARY KEY, owner text NOT NULL, project_id text NOT NULL, signature text NOT NULL,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '15 minutes',
 FOREIGN KEY(owner,project_id) REFERENCES automation_projects(owner,id) ON DELETE CASCADE
);
CREATE INDEX automation_preview_expiry ON automation_previews(expires_at);
CREATE TABLE automation_rules(
 id text PRIMARY KEY, owner text NOT NULL, project_id text NOT NULL,
 action text NOT NULL CHECK(action IN ('merge','summary','post','weekly')),
 connection_id text NOT NULL, grant_version text NOT NULL, model text NOT NULL,
 monthly_limit numeric(14,8) NOT NULL CHECK(monthly_limit>=0), time_zone text NOT NULL,
 expires_at timestamptz NOT NULL, next_run_at timestamptz, reason text,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(owner,id),
 FOREIGN KEY(owner,project_id) REFERENCES automation_projects(owner,id) ON DELETE CASCADE
);
CREATE INDEX automation_due ON automation_rules(next_run_at) WHERE reason IS NULL;
CREATE TABLE automation_jobs(
 id text PRIMARY KEY, owner text NOT NULL, rule_id text NOT NULL, trigger text NOT NULL,
 source_ids text[] NOT NULL, source_hash text NOT NULL, event_key text NOT NULL,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN
   ('queued','running','blocked','failed','done','cancelled','uncertain')),
 attempts integer NOT NULL DEFAULT 0, error text, lease_until timestamptz,
 debit text REFERENCES usage_ledger, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(owner,rule_id) REFERENCES automation_rules(owner,id) ON DELETE CASCADE,
 UNIQUE(rule_id,event_key), UNIQUE(owner,id)
);
CREATE INDEX automation_queue ON automation_jobs(status,created_at);
CREATE TABLE automation_drafts(
 id text PRIMARY KEY, owner text NOT NULL, job_id text NOT NULL UNIQUE,
 action text NOT NULL CHECK(action IN ('merge','summary','post','weekly')),
 title text NOT NULL, body text NOT NULL, original_title text NOT NULL, original_body text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','ignored')),
 revision integer NOT NULL DEFAULT 1, item_id text, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(owner,job_id) REFERENCES automation_jobs(owner,id) ON DELETE CASCADE
);

-- Also covers expiry and cascading note deletion. No orphaned draft text.
CREATE FUNCTION forget_automation_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 DELETE FROM automation_jobs WHERE owner=OLD.owner AND OLD.id=ANY(source_ids);
 RETURN OLD;
END $$;
CREATE TRIGGER forget_source AFTER DELETE ON automation_sources
 FOR EACH ROW EXECUTE FUNCTION forget_automation_source();
`
