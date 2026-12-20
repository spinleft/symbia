// Migration 005. The managed endpoint and credentials stay on the server.
// No existing user is opted in, and revocation leaves the month's ledger intact.
export const personalTokenBudgetDDL = `
CREATE TABLE personal_token_settings(
  owner text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  monthly_limit bigint NOT NULL CHECK(monthly_limit BETWEEN 1 AND 9007199254740991),
  enabled boolean NOT NULL,
  settings_revision bigint NOT NULL DEFAULT 1 CHECK(settings_revision > 0),
  revision bigint NOT NULL DEFAULT 1 CHECK(revision > 0)
);

ALTER TABLE automation_rules
  ADD COLUMN unit text NOT NULL DEFAULT 'usd',
  ALTER COLUMN monthly_limit TYPE numeric(24,8),
  ADD CONSTRAINT automation_budget_unit CHECK (
    (unit='usd' AND monthly_limit < 1000000)
    OR (unit='tokens' AND connection_id='personal-deepseek'
        AND monthly_limit BETWEEN 1 AND 9007199254740991 AND monthly_limit=trunc(monthly_limit))
  );

ALTER TABLE usage_ledger
  DROP CONSTRAINT usage_budget_unit,
  ADD CONSTRAINT usage_budget_unit CHECK (
    (unit='usd' AND token_amount IS NULL AND token_reserved IS NULL)
    OR (unit='tokens' AND amount IS NULL AND reserved IS NULL
        AND token_amount IS NOT NULL AND token_reserved IS NOT NULL AND (
          (payer='official' AND purpose IN ('maintenance','answer') AND connection_id IS NULL)
          OR (payer<>'official' AND connection_id IS NOT NULL AND connection_id='personal-deepseek'
              AND ((purpose IN ('interactive','volunteer') AND automation_rule IS NULL)
                OR (purpose='automation' AND automation_rule IS NOT NULL)))
        ))
  );
`
