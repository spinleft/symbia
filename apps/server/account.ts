import type { DB } from '../../packages/database/index.ts'
import { check } from '../../packages/domain/index.ts'
import type { ExperienceMode } from '../../packages/protocol/index.ts'

// Serialize claims and writeback with owner-initiated changes to permissions.
export async function lockOwner(t: DB, owner: string) {
  const row = await t.one<{ revision: string; mode: ExperienceMode }>(
    `SELECT model_policy_revision::text AS revision,experience_mode AS mode
      FROM users WHERE id=$1 AND NOT banned FOR NO KEY UPDATE`,
    [owner],
  )
  check(row, 403, 'Account unavailable')
  return row
}
