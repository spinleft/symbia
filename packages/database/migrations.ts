import { createHash } from 'node:crypto'
import type { DB } from './driver.ts'
import { ddl } from './schema.ts'
import { executionDDL } from './execution.ts'
import { tokenBudgetDDL } from './token-budget.ts'
import { automationDDL } from './automation.ts'
import { personalTokenBudgetDDL } from './personal-token-budget.ts'

export type Migration = Readonly<{ version: number; name: string; sql: string }>

// Append only. Each script runs inside the runner's transaction, including
// on databases created before Symbia kept a migration history.
export const migrations: readonly Migration[] = [
  { version: 1, name: 'baseline', sql: ddl },
  { version: 2, name: 'execution', sql: executionDDL },
  { version: 3, name: 'token_budget', sql: tokenBudgetDDL },
  { version: 4, name: 'automation', sql: automationDDL },
  { version: 5, name: 'personal_token_budget', sql: personalTokenBudgetDDL },
]

function plan(steps: readonly Migration[]) {
  const names = new Set<string>()
  return steps.map(({ version, name, sql }, i) => {
    if (version !== i + 1 || !name.trim() || names.has(name) || !sql.trim())
      throw new Error('Invalid migration definition at position ' + (i + 1))
    names.add(name)
    const normalized = sql.replace(/\r\n?/g, '\n')
    const checksum = createHash('sha256').update(normalized).digest('hex')
    return { version, name, sql: normalized, checksum }
  })
}

export async function migrate(db: DB, steps: readonly Migration[] = migrations) {
  const manifest = plan(steps)
  await db.tx(async (t) => {
    // Even if the server default is repeatable read, a waiting starter must
    // see the previous starter's committed history after acquiring the lock.
    await t.rows('SET TRANSACTION ISOLATION LEVEL READ COMMITTED')
    // A table lock alone cannot serialize two cold starts before the table
    // exists. Scope this transaction lock to the database and active schema.
    await t.rows(
      "SELECT pg_advisory_xact_lock(hashtext('symbia.schema_migrations'),hashtext(current_schema()))",
    )
    await t.rows(`CREATE TABLE IF NOT EXISTS schema_migrations(
      version integer PRIMARY KEY CHECK(version > 0),
      name text NOT NULL UNIQUE,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )`)
    const applied = await t.rows<{ version: number; name: string; checksum: string }>(
      'SELECT version,name,checksum FROM schema_migrations ORDER BY version',
    )
    // Verify the entire prefix before applying any new changes.
    for (const [i, row] of applied.entries()) {
      const step = manifest[i]
      if (!step || step.version !== row.version)
        throw new Error('Unknown or out-of-order database migration ' + row.version)
      if (step.name !== row.name || step.checksum !== row.checksum)
        throw new Error('Database migration drift at version ' + row.version)
    }
    for (const { version, name, checksum, sql } of manifest.slice(applied.length)) {
      try {
        await t.exec(sql)
        await t.rows('INSERT INTO schema_migrations(version,name,checksum) VALUES($1,$2,$3)', [
          version,
          name,
          checksum,
        ])
      } catch (cause) {
        throw new Error('Database migration ' + version + ' (' + name + ') failed', { cause })
      }
    }
  })
}
