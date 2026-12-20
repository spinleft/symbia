import { createHash } from 'node:crypto'
import type { DB } from '../../packages/database/index.ts'
import { check, uid } from '../../packages/domain/index.ts'
import { publicTokenReserve, type TokenUsage } from '../../packages/agents/index.ts'
import type { ModelProvider } from '../../packages/agents/providers.ts'

export type BudgetUnit = 'usd' | 'tokens'
export interface Runtime {
  demo: boolean
  publicKey: string
  publicProvider?: ModelProvider
  budgetUnit?: BudgetUnit
  budget: number
  answerBudget?: number
}

export const officialReserve = 0.01
const period = `created_at >= date_trunc('month',now() at time zone 'UTC') at time zone 'UTC'
 AND created_at < (date_trunc('month',now() at time zone 'UTC') + interval '1 month') at time zone 'UTC'`

export function publicBudget(
  env: Record<string, string | undefined>,
): Pick<Runtime, 'budgetUnit' | 'budget' | 'answerBudget'> {
  const budgetUnit = env.PUBLIC_BUDGET_UNIT?.trim().toLowerCase() || 'usd'
  if (budgetUnit !== 'tokens' && budgetUnit !== 'usd')
    throw Error('PUBLIC_BUDGET_UNIT must be tokens or usd')
  const tokens = budgetUnit === 'tokens'
  function limit(name: string) {
    const raw = env[name]?.trim()
    if (raw === undefined) return undefined
    if (!raw) return 0
    const n = Number(raw)
    if (tokens ? !/^\d+$/.test(raw) || !Number.isSafeInteger(n) : !Number.isFinite(n) || n < 0)
      throw Error('Invalid nonnegative ' + (tokens ? 'integer ' : '') + 'limit in ' + name)
    return n
  }
  // Never reinterpret an existing dollar limit as tokens (or vice versa).
  return {
    budgetUnit,
    budget: tokens ? (limit('PUBLIC_BUDGET_TOKENS') ?? 0) : (limit('PUBLIC_BUDGET_USD') ?? 2),
    answerBudget: limit(tokens ? 'PUBLIC_ANSWER_BUDGET_TOKENS' : 'PUBLIC_ANSWER_BUDGET_USD'),
  }
}

function publicMinimum(config: Runtime) {
  return config.budgetUnit === 'tokens' ? publicTokenReserve : officialReserve
}

export function reservation(config: Runtime) {
  return config.demo ? 0 : publicMinimum(config)
}

// Each ledger row uses exactly one unit. The unit filter is part of every
// spending query so changing the active policy never revalues older records.
const counted = 'COALESCE(token_amount,amount)'
async function hasCapacity(db: DB, config: Runtime, purpose: 'maintenance' | 'answer') {
  const reserve = publicMinimum(config)
  // An explicit sub-limit also controls availability in the zero-usage demo.
  const answerLimit =
    purpose === 'answer' ? (config.answerBudget ?? (config.demo ? reserve : 0)) : null
  if (answerLimit !== null && answerLimit < reserve) return false
  if (config.demo) return true
  if (!config.publicKey || config.budget < reserve) return false
  const allowed = await db.one(
    `SELECT COALESCE(sum(${counted}),0) + $1 <= $2 AND
      ($3::numeric IS NULL OR COALESCE(sum(${counted}) FILTER (WHERE purpose='answer'),0) + $1 <= $3) AS ok
     FROM usage_ledger WHERE payer='official' AND unit=$4 AND ${period}`,
    [reserve, config.budget, answerLimit, config.budgetUnit ?? 'usd'],
  )
  return !!allowed?.ok
}

// This is an advisory check for the UI. Recheck under the lock before dispatch.
export const answersReady = (db: DB, config: Runtime) => hasCapacity(db, config, 'answer')

// Read both figures from one snapshot. A concurrent settlement cannot leave
// the answer subtotal larger than the total displayed alongside it.
export async function publicUsage(db: DB, unit: BudgetUnit) {
  const row = await db.one(
    `SELECT COALESCE(sum(${counted}),0) AS total,
            COALESCE(sum(${counted}) FILTER (WHERE purpose='answer'),0) AS answer,
            COALESCE(sum(${counted}) FILTER (WHERE purpose='maintenance'),0) AS maintenance
     FROM usage_ledger WHERE payer='official' AND unit=$1 AND ${period}`,
    [unit],
  )
  return {
    total: Number(row?.total),
    answer: Number(row?.answer),
    maintenance: Number(row?.maintenance),
  }
}

export async function spent(db: DB, purpose?: 'answer' | 'maintenance', unit: BudgetUnit = 'usd') {
  return (await publicUsage(db, unit))[purpose ?? 'total']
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
  const reserve = reservation(config)
  const unit = config.budgetUnit ?? 'usd'
  const id = uid()
  await t.rows(
    `INSERT INTO usage_ledger(id,event,purpose,unit,amount,reserved,token_amount,token_reserved)
     VALUES($1,$2,$3,$4,$5,$5,$6,$6)`,
    [id, event, purpose, unit, unit === 'usd' ? reserve : null, unit === 'tokens' ? reserve : null],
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

export type PersonalUse = 'interactive' | 'volunteer' | 'automation'
type PersonalReservation =
  Exclude<PersonalUse, 'automation'> | { ruleId: string; monthlyLimit: number }

const ruleUsage = `FROM usage_ledger WHERE payer=$1 AND automation_rule=$2 AND ${period}`
export async function automationSpent(db: DB, owner: string, ruleId: string): Promise<number> {
  const row = await db.one(`SELECT COALESCE(sum(amount),0) AS usd ${ruleUsage}`, [owner, ruleId])
  return Number(row?.usd)
}
export async function automationUsage(db: DB, owner: string) {
  const rows = await db.rows(
    `SELECT automation_rule AS id,sum(amount) AS usd FROM usage_ledger
    WHERE payer=$1 AND automation_rule IS NOT NULL AND ${period} GROUP BY automation_rule`,
    [owner],
  )
  return new Map(rows.map((row) => [row.id, Number(row.usd)]))
}

// Caller holds the owner's connection row lock. No chat content or credentials
// reach the ledger, even on a retry. A replay cannot return a cached private reply.
export async function reservePersonal(
  t: DB,
  owner: string,
  connectionId: string,
  use: PersonalReservation,
  reserve: number,
  limit: number | null,
  requestKey?: string,
) {
  const event = requestKey ? createHash('sha256').update(requestKey).digest('hex') : uid()
  const purpose = typeof use === 'string' ? use : 'automation'
  const rule = typeof use === 'string' ? null : use
  if (limit !== null) {
    const available = await t.one(
      `SELECT COALESCE(sum(amount),0) + $3 <= $4 AS ok FROM usage_ledger
       WHERE payer=$1 AND connection_id=$2 AND ${period}`,
      [owner, connectionId, reserve, limit],
    )
    check(available?.ok, 409, 'Personal connection budget exhausted')
  }
  // All personal calls count against the connection. An automation also has
  // its own ceiling, even on a legacy connection without a monthly limit.
  if (rule) {
    const available = await t.one(`SELECT COALESCE(sum(amount),0) + $3 <= $4 AS ok ${ruleUsage}`, [
      owner,
      rule.ruleId,
      reserve,
      rule.monthlyLimit,
    ])
    check(available?.ok, 409, 'Automation rule budget exhausted')
  }
  const id = uid()
  const row = await t.one(
    `INSERT INTO usage_ledger(id,event,payer,connection_id,purpose,amount,reserved,automation_rule)
     VALUES($1,$2,$3,$4,$5,$6,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,
    [id, event, owner, connectionId, purpose, reserve, rule?.ruleId ?? null],
  )
  check(row, 409, 'Personal request already submitted')
  return id
}

// The reservation fixes the unit for the lifetime of this attempt, even
// across a policy change. A reported token count never settles a USD charge.
const known = "CASE WHEN unit='tokens' THEN $4::bigint IS NOT NULL ELSE $3::numeric IS NOT NULL END"
export async function settle(
  t: DB,
  id: string,
  purpose: 'maintenance' | 'answer' | PersonalUse,
  cost: number | undefined,
  tokens?: TokenUsage,
) {
  const usage = purpose === 'answer' || purpose === 'maintenance' ? tokens : undefined
  await t.rows(
    `UPDATE usage_ledger SET
       amount=CASE WHEN unit='usd' THEN COALESCE($3::numeric,amount) END,
       token_amount=CASE WHEN unit='tokens' THEN COALESCE($4::bigint,token_amount) END,
       total_tokens=$4, prompt_tokens=$5, completion_tokens=$6,
       status=CASE WHEN ${known} THEN 'charged' ELSE 'uncertain' END
     WHERE id=$1 AND purpose=$2 AND (status='reserved'
       OR (status='uncertain' AND failure_code='interrupted' AND (${known})))`,
    [
      id,
      purpose,
      cost ?? null,
      usage?.total ?? null,
      usage?.prompt ?? null,
      usage?.completion ?? null,
    ],
  )
}
