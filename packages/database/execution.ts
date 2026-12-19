// Migration 002. One ledger entry per actual reservation. Existing billing
// rows retain their old purpose and status without inventing execution data.
export const executionDDL = `
ALTER TABLE usage_ledger ADD COLUMN provider text;
ALTER TABLE usage_ledger ADD COLUMN model text;
ALTER TABLE usage_ledger ADD COLUMN run_status text
  CHECK (run_status IN ('running','succeeded','failed','discarded'));
ALTER TABLE usage_ledger ADD COLUMN failure_code text;
ALTER TABLE usage_ledger ADD COLUMN finished_at timestamptz;
ALTER TABLE usage_ledger ADD COLUMN duration_ms integer;
ALTER TABLE users ADD COLUMN model_policy_revision bigint NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN claim_revision bigint NOT NULL DEFAULT 0;
`
