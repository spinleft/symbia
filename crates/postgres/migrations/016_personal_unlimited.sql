-- Never reinterpret an existing number or the unbudgeted OAuth connection as
-- consent to an unlimited model. NULL on a new grant requires an explicit flag.
ALTER TABLE auth_connections
    ADD COLUMN monthly_unlimited boolean NOT NULL DEFAULT false,
    DROP CONSTRAINT auth_connections_check,
    ADD CONSTRAINT auth_connections_monthly CHECK (
        (id='openrouter' AND provider='openrouter' AND NOT monthly_unlimited AND monthly_limit IS NULL)
        OR (id<>'openrouter' AND monthly_unlimited=(monthly_limit IS NULL)
            AND (monthly_unlimited OR monthly_limit>0))
    );

-- The existing numeric range, unit, and whole-token checks remain in force
-- for bounded grants. Reserved and settled usage still use the same ledger.
ALTER TABLE personal_token_settings
    ADD COLUMN monthly_unlimited boolean NOT NULL DEFAULT false,
    ALTER COLUMN monthly_limit DROP NOT NULL,
    ADD CONSTRAINT personal_token_monthly CHECK (monthly_unlimited=(monthly_limit IS NULL));
ALTER TABLE automation_rules
    ADD COLUMN monthly_unlimited boolean NOT NULL DEFAULT false,
    ALTER COLUMN monthly_limit DROP NOT NULL,
    ADD CONSTRAINT automation_rules_monthly CHECK (monthly_unlimited=(monthly_limit IS NULL));
