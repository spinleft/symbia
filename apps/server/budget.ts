import { createHash } from 'node:crypto'
import type { DB } from '../../packages/database/index.ts'
import { check, uid } from '../../packages/domain/index.ts'
import type { ModelProvider } from '../../packages/agents/providers.ts'

export interface Runtime {
  demo: boolean
  publicKey: string
  publicProvider?: ModelProvider
  budget: number
  answerBudget?: number
}

export const officialReserve = 0.01
const period = "created_at >= date_trunc('month',now() at time zone 'UTC') at time zone 'UTC'"

async function hasCapacity(db: DB, config: Runtime, purpose: 'maintenance' | 'answer') {
  if (purpose === 'answer' && (config.answerBudget ?? (config.demo ? 1 : 0)) < officialReserve)
    return false
  if (config.demo) return true
  if (!config.publicKey) return false
  const allowed = await db.one(
    `SELECT COALESCE(sum(amount),0) + $1 <= $2 AND
      ($3::numeric IS NULL OR COALESCE(sum(amount) FILTER (WHERE purpose='answer'),0) + $1 <= $3) AS ok
     FROM usage_ledger WHERE payer='official' AND ${period}`,
    [officialReserve, config.budget, purpose === 'answer' ? config.answerBudget : null],
  )
  return !!allowed?.ok
}

// This is an advisory check for the UI. Recheck under the lock before a paid call.
export const answersReady = (db: DB, config: Runtime) => hasCapacity(db, config, 'answer')

// Existing rows are official maintenance. The amount includes unsettled reservations.
export async function spent(db: DB, purpose?: 'answer' | 'maintenance') {
  const result = await db.one(
    `SELECT COALESCE(sum(amount),0) AS usd FROM usage_ledger
     WHERE payer='official' AND ${period} AND ($1::text IS NULL OR purpose=$1)`,
    [purpose ?? null],
  )
  return Number(result?.usd)
}

// Both public purposes share one budget, independent of which agents exist or
// are enabled. Hold this schema-scoped lock only while claiming and reserving.
export async function reserveOfficial(
  t: DB,
  config: Runtime,
  event: string,
  purpose: 'maintenance' | 'answer',
): Promise<string | null> {
  await t.rows(
    "SELECT pg_advisory_xact_lock(hashtext('symbia.official_budget'),hashtext(current_schema()))",
  )
  if (!(await hasCapacity(t, config, purpose))) return null
  const reserve = config.demo ? 0 : officialReserve
  const id = uid()
  await t.rows(
    'INSERT INTO usage_ledger(id,event,purpose,amount,reserved) VALUES($1,$2,$3,$4,$4)',
    [id, event, purpose, reserve],
  )
  return id
}

export async function personalUsage(db: DB, owner: string) {
  const rows = await db.rows(
    `SELECT connection_id AS id,sum(amount) AS usd FROM usage_ledger
     WHERE payer=$1 AND ${period} GROUP BY connection_id`,
    [owner],
  )
  return new Map(rows.map((row) => [row.id, Number(row.usd)]))
}

export type PersonalUse = 'interactive' | 'volunteer'

// Caller holds the owner's connection row lock. No chat content or credentials
// reach the ledger, even on a retry. A replay cannot return a cached private reply.
export async function reservePersonal(
  t: DB,
  owner: string,
  connectionId: string,
  purpose: PersonalUse,
  reserve: number,
  limit: number | null,
  requestKey?: string,
) {
  const event = requestKey ? createHash('sha256').update(requestKey).digest('hex') : uid()
  if (limit !== null) {
    const available = await t.one(
      `SELECT COALESCE(sum(amount),0) + $3 <= $4 AS ok FROM usage_ledger
       WHERE payer=$1 AND connection_id=$2 AND ${period}`,
      [owner, connectionId, reserve, limit],
    )
    check(available?.ok, 409, 'Personal connection budget exhausted')
  }
  const id = uid()
  const row = await t.one(
    `INSERT INTO usage_ledger(id,event,payer,connection_id,purpose,amount,reserved)
     VALUES($1,$2,$3,$4,$5,$6,$6) ON CONFLICT DO NOTHING RETURNING id`,
    [id, event, owner, connectionId, purpose, reserve],
  )
  check(row, 409, 'Personal request already submitted')
  return id
}

// A missing cost is not zero. Retain the reservation until it can be reconciled.
export async function settle(
  t: DB,
  id: string,
  purpose: 'maintenance' | 'answer' | PersonalUse,
  cost: number | undefined,
) {
  await t.rows(
    `UPDATE usage_ledger SET amount=COALESCE($3::numeric,amount),
       status=CASE WHEN $3::numeric IS NULL THEN 'uncertain' ELSE 'charged' END
     WHERE id=$1 AND purpose=$2 AND (status='reserved'
       OR (status='uncertain' AND failure_code='interrupted' AND $3::numeric IS NOT NULL))`,
    [id, purpose, cost ?? null],
  )
}
