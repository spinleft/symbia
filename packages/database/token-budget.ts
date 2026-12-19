// Migration 003. Budget amounts use one unit per entry. Provider token counts
// are optional telemetry in either unit, independent of the amount reserved.
export const tokenBudgetDDL = `
ALTER TABLE usage_ledger
  ADD COLUMN unit text NOT NULL DEFAULT 'usd',
  ADD COLUMN token_amount bigint CHECK (token_amount BETWEEN 0 AND 9007199254740991),
  ADD COLUMN token_reserved bigint CHECK (token_reserved BETWEEN 0 AND 9007199254740991),
  ADD COLUMN prompt_tokens bigint CHECK (prompt_tokens BETWEEN 0 AND 9007199254740991),
  ADD COLUMN completion_tokens bigint CHECK (completion_tokens BETWEEN 0 AND 9007199254740991),
  ADD COLUMN total_tokens bigint CHECK (total_tokens BETWEEN 0 AND 9007199254740991),
  ADD CONSTRAINT usage_budget_unit CHECK (
    (unit='usd' AND token_amount IS NULL AND token_reserved IS NULL)
    OR (unit='tokens' AND payer='official' AND purpose IN ('maintenance','answer')
        AND connection_id IS NULL AND amount IS NULL AND reserved IS NULL
        AND token_amount IS NOT NULL AND token_reserved IS NOT NULL)
  ),
  ADD CONSTRAINT usage_token_breakdown CHECK (
    (prompt_tokens IS NULL AND completion_tokens IS NULL)
    OR (prompt_tokens IS NOT NULL AND completion_tokens IS NOT NULL
        AND total_tokens IS NOT NULL AND prompt_tokens + completion_tokens = total_tokens)
  );
CREATE INDEX usage_official_period ON usage_ledger(unit,created_at) WHERE payer='official';
`
