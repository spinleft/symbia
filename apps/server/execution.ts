import { createHash } from 'node:crypto'
import {
  ask,
  analyze,
  draftAutomation,
  publicReply,
  ModelCallError,
  UnsentRequest,
  type TokenUsage,
} from '../../packages/agents/index.ts'
import { openRouter } from '../../packages/agents/providers.ts'
import type {
  AskOptions,
  AnalysisOptions,
  AutomationInput,
} from '../../packages/agents/contracts.ts'
import type { DB } from '../../packages/database/index.ts'
import { check, Problem } from '../../packages/domain/index.ts'
import { lockOwner } from './account.ts'
import { identity, type Member } from './actions.ts'
import type { Auth } from './auth.ts'
import { connectionBudget, type Connection } from './connections.ts'
import {
  reserveOfficial,
  reservePersonal,
  settle,
  type Runtime,
  type PersonalUse,
  type BudgetUnit,
} from './budget.ts'

type Purpose = PersonalUse | 'answer' | 'maintenance'
type Metered = { cost?: number; costKnown?: boolean; tokens?: TokenUsage }
type Apply<T, A, R> = (tx: DB, result: T, authority: A) => Promise<R>
type Execution<T, A> = { run<R>(db: DB, apply: Apply<T, A, R>): Promise<R> }
type Sources = {
  items: { id: string; version: number }[]
  practices: string[]
}

// Lock in withdrawal order. A practice can disappear without changing an item
// revision. Check both before spending and before returning any generated text.
async function verifySources(tx: DB, input: Sources, official = false) {
  const ids = [...new Set(input.practices)]
  if (ids.length) {
    const reports = await tx.rows(
      'SELECT id FROM practices WHERE id=ANY($1::text[]) AND NOT withdrawn ORDER BY id FOR SHARE',
      [ids],
    )
    check(reports.length === ids.length, 409, 'Practice withdrawn')
  }
  if (!input.items.length) return
  const rows = await tx.rows(
    `SELECT id, version FROM items WHERE id=ANY($1::text[]) AND status NOT IN ('draft','withdrawn')
     AND (NOT $2::boolean OR (status!='superseded' AND (type!='post' OR analyze_post)))
     ORDER BY id FOR SHARE`,
    [input.items.map((i) => i.id), official],
  )
  const current = new Map(rows.map((row) => [row.id, row.version]))
  check(
    input.items.every((i) => current.get(i.id) === i.version),
    409,
    'Sources changed',
  )
}

// Preparation runs inside the caller's transaction, including any business
// claim. The returned single-use closure is the only holder of provider keys.
async function prepare<T extends Metered, A = void>(
  t: DB,
  debit: string,
  purpose: Purpose,
  provider: string,
  model: string,
  invoke: () => Promise<T>,
  authorize: (tx: DB) => Promise<A>,
): Promise<Execution<T, A>> {
  await t.rows("UPDATE usage_ledger SET provider=$2,model=$3,run_status='running' WHERE id=$1", [
    debit,
    provider,
    model,
  ])
  let started = false
  return {
    async run<R>(db: DB, apply: Apply<T, A, R>) {
      check(!started, 409, 'Execution already started')
      started = true
      const start = performance.now()
      const finish = (tx: DB, state: 'succeeded' | 'discarded' | 'failed', code?: string) =>
        tx.one(
          `UPDATE usage_ledger SET run_status=$2,failure_code=$3,finished_at=clock_timestamp(),
           duration_ms=$4 WHERE id=$1 AND run_status='running' RETURNING id`,
          [debit, state, code ?? null, Math.round(performance.now() - start)],
        )
      let result: T
      try {
        // No row lock or database transaction is held during inference.
        result = await invoke()
      } catch (error) {
        const unsent = error instanceof UnsentRequest
        const failure = error instanceof ModelCallError ? error : undefined
        await db.tx(async (tx) => {
          await settle(
            tx,
            debit,
            purpose,
            unsent ? 0 : failure?.cost,
            unsent ? { total: 0 } : failure?.tokens,
          )
          await finish(tx, 'failed', unsent ? 'unsent' : (failure?.kind ?? 'provider'))
        })
        if (unsent) throw new Problem(400, 'Model request too large')
        throw new Problem(502, 'Model unavailable. Check authorization and credits.')
      }
      // A response can be billed even when validation or a domain write fails.
      // Persist the charge independently of the transaction applying the result.
      await settle(
        db,
        debit,
        purpose,
        result.costKnown === false ? undefined : result.cost,
        result.tokens,
      )
      try {
        return await db.tx(async (tx) => {
          const authority = await authorize(tx)
          const value = await apply(tx, result, authority)
          check(await finish(tx, 'succeeded'), 409, 'Execution expired')
          return value
        })
      } catch (error) {
        const rejected = error instanceof Problem
        await finish(
          db,
          rejected ? 'discarded' : 'failed',
          !rejected
            ? 'write'
            : error.status === 502
              ? 'invalid_output'
              : error.status === 403
                ? 'revoked'
                : 'stale',
        )
        throw error
      }
    },
  }
}

type PersonalPlan = {
  member: Member
  connections: Auth['connections']
  connectionId?: string
  settingsVersion?: string
  model?: string
  requestKey?: string
  claim?: { id: string; revision: string }
  sources: Sources
  noteIds: string[]
  answerId?: string
  input: Omit<AskOptions, 'key' | 'provider' | 'model' | 'demo' | 'summarize'>
  allowCapture: boolean
}

export async function preparePersonal(t: DB, plan: PersonalPlan) {
  const owner = plan.member.user.id
  const { claim, connections, input } = plan
  check(plan.member.scopes === null, 403, 'Browser session required')
  check(Boolean(claim) === Boolean(input.task), 400, 'Incompatible task context')
  check(
    !claim || !(input.history?.length || input.privateNotes?.length || input.publicAnswer),
    400,
    'Private task context',
  )
  const purpose = claim ? 'volunteer' : 'interactive'
  const role = claim ? 'volunteer' : 'personal'
  const notes = input.privateNotes ?? []
  check(
    plan.noteIds.length === notes.length && Boolean(plan.answerId) === Boolean(input.publicAnswer),
  )
  const verify = async (tx: DB) => {
    const user = await lockOwner(tx, owner)
    await identity(tx, owner, role)
    await verifySources(tx, plan.sources)
    if (notes.length) {
      const matches = await tx.rows(
        `SELECT id FROM experiences e WHERE owner=$1 AND id=ANY($2::text[])
         AND jsonb_build_object('title',title,'summary',summary,'conditions',conditions,
           'outcome',outcome,'details',details) = ($3::jsonb -> (array_position($2::text[],id)-1))
         ORDER BY id FOR SHARE`,
        [owner, plan.noteIds, JSON.stringify(notes)],
      )
      check(matches.length === notes.length, 409, 'Private experience changed')
    }
    if (plan.answerId) {
      const visible = await tx.one(
        `SELECT a.id FROM public_answers a JOIN visible_answers v ON v.id=a.id
         WHERE a.id=$1 AND a.status='published' FOR SHARE OF a`,
        [plan.answerId],
      )
      check(visible, 409, 'Public answer changed')
    }
    if (claim) {
      const valid = await tx.one(
        `SELECT id FROM tasks WHERE id=$1 AND owner=$2 AND claim_revision=$3
         AND status='claimed' FOR SHARE`,
        [claim.id, owner, claim.revision],
      )
      check(valid, 409, 'Task claim changed')
    }
    return user
  }
  const user = await verify(t)
  const grant = await connections.load(t, owner, plan.connectionId, true)
  check(grant, 409, 'Personal model unavailable. Check your connection in settings.')
  check(
    plan.settingsVersion === grant.settingsVersion,
    409,
    'Personal connection changed. Refresh and try again.',
  )
  const model = plan.model ?? grant.provider.models[0]
  check(grant.provider.models.includes(model), 400, 'Unsupported model')
  const { unit, reservation } = connectionBudget(grant)
  const debit = await reservePersonal(
    t,
    owner,
    grant.id,
    purpose,
    reservation,
    grant.monthlyLimit,
    plan.requestKey,
    unit,
  )
  const capture = plan.allowCapture && !claim && !input.privateNotes?.length && !input.publicAnswer
  const mode = capture ? user.mode : 'off'
  const execution = await prepare(
    t,
    debit,
    purpose,
    grant.provider.id,
    model,
    () =>
      ask({
        ...input,
        key: grant.key,
        provider: grant.provider,
        model,
        demo: grant.provider.id === 'demo',
        summarize: mode === 'private',
      }),
    async (tx) => {
      const active = await verify(tx)
      check(active.revision === user.revision, 409, 'Privacy settings changed')
      const current = await connections.load(tx, owner, grant.id, true)
      check(current?.revision === grant.revision, 409, 'Personal model disconnected')
    },
  )
  return { execution, mode }
}

// Store a fingerprint of the reviewed connection, never its encrypted key.
// Re-authorizing the same id must not silently renew a background grant.
export function grantVersion({
  id,
  revision,
  provider,
  monthlyLimit,
  credentialVersion,
}: Connection): string {
  // Managed rules retain the originally reviewed destination and model. Changes
  // to the outer account cap are enforced separately on each new reservation.
  if (credentialVersion) return credentialVersion
  return createHash('sha256')
    .update(
      JSON.stringify([
        id,
        revision,
        provider.id,
        provider.endpoint,
        provider.maxCost,
        monthlyLimit,
      ]),
    )
    .digest('hex')
}

type AutomationPlan = AutomationInput & {
  owner: string
  connections: Auth['connections']
  connectionId: string
  grantVersion: string
  model: string
  ruleId: string
  unit?: BudgetUnit
  monthlyLimit: number
  jobId: string
  verify: (tx: DB) => Promise<void>
}

export async function prepareAutomation(t: DB, plan: AutomationPlan) {
  const { owner, connections, connectionId, model, ruleId, monthlyLimit, action } = plan
  const verify = async (tx: DB) => {
    const user = await lockOwner(tx, owner)
    check(user.mode !== 'off', 403, 'Experience saving disabled')
    await identity(tx, owner, 'personal')
    const grant = await connections.load(tx, owner, connectionId, true)
    check(grant && grantVersion(grant) === plan.grantVersion, 409, 'Personal connection changed')
    check(
      connectionBudget(grant).unit === (plan.unit ?? 'usd'),
      409,
      'Connection budget unit changed',
    )
    check(grant.provider.models.includes(model), 409, 'Connection model unavailable')
    // The worker owns the job lease, rule expiration and source revisions.
    await plan.verify(tx)
    return { grant, revision: user.revision }
  }
  const { grant, revision } = await verify(t)
  const sources = plan.sources.map(({ title, body }) => ({ title, body }))
  // A deliberate retry after a known failure gets its own bill. The job's
  // private id is never used as a public event or a personal request key.
  const debit = await reservePersonal(
    t,
    owner,
    grant.id,
    { ruleId, monthlyLimit },
    connectionBudget(grant).reservation,
    grant.monthlyLimit,
    undefined,
    plan.unit,
  )
  const execution = await prepare(
    t,
    debit,
    'automation',
    grant.provider.id,
    model,
    () => draftAutomation({ key: grant.key, provider: grant.provider, model, action, sources }),
    async (tx) => {
      const active = await verify(tx)
      check(active.grant.revision === grant.revision, 409, 'Personal connection changed')
      check(active.revision === revision, 409, 'Privacy settings changed')
    },
  )
  return { debit, execution }
}

type AnswerPlan = {
  owner: string
  event: string
  question: string
  sources: Sources
  excerpts: { index: number; text: string }[]
  demoReply: () => string
}
type AnswerResult = Awaited<ReturnType<typeof publicReply>>

export async function prepareAnswer(t: DB, config: Runtime, plan: AnswerPlan) {
  const verify = async (tx: DB) => {
    await lockOwner(tx, plan.owner)
    await verifySources(tx, plan.sources, true)
  }
  await verify(t)
  const debit = await reserveOfficial(t, config, plan.event, 'answer')
  check(debit, 429, 'Public answer budget exhausted')
  const provider = config.publicProvider ?? openRouter
  return prepare<AnswerResult>(
    t,
    debit,
    'answer',
    config.demo ? 'demo' : provider.id,
    provider.models[0],
    async () =>
      config.demo
        ? { answer: plan.demoReply(), cost: 0, tokens: { total: 0 } }
        : publicReply(config.publicKey, plan.question, plan.excerpts, provider),
    verify,
  )
}

const maintenanceRoles = ['curator', 'connector', 'reviewer', 'moderator']

export async function prepareMaintenance(
  t: DB,
  config: Runtime,
  event: string,
  input: Omit<AnalysisOptions, 'key' | 'demo' | 'item' | 'provider'> & {
    item: AnalysisOptions['item'] & { version: number }
    practices: string[]
  },
) {
  const allowed = async (tx: DB, candidates: string[]) => {
    await verifySources(tx, { items: [input.item], practices: input.practices }, true)
    const rows = await tx.rows<{ id: string }>(
      'SELECT id FROM agents WHERE enabled AND owner IS NULL AND id=ANY($1::text[]) ORDER BY id FOR SHARE',
      [candidates],
    )
    return rows.map((r) => r.id)
  }
  const initial = await allowed(t, maintenanceRoles)
  if (!initial.length) return 'disabled' as const
  const debit = await reserveOfficial(t, config, event, 'maintenance')
  if (!debit) return null
  const provider = config.publicProvider ?? openRouter
  return prepare(
    t,
    debit,
    'maintenance',
    config.demo ? 'demo' : provider.id,
    provider.models[0],
    () =>
      analyze({
        item: input.item,
        boardIds: input.boardIds,
        comments: input.comments,
        key: config.publicKey || null,
        provider,
        demo: config.demo,
      }),
    async (tx) => {
      // A role enabled after dispatch cannot act on work it never authorized.
      const active = await allowed(tx, initial)
      check(active.length, 409, 'Public agent permissions changed')
      return new Set(active)
    },
  )
}

// A crashed process can leave either a reservation or an already settled bill.
// Recovery never retries a personal request or releases an unknown charge.
export async function expireInterruptedRuns(db: DB) {
  await db.rows(
    `UPDATE usage_ledger SET run_status='failed',failure_code='interrupted',
     status=CASE WHEN status='reserved' THEN 'uncertain' ELSE status END,
     finished_at=clock_timestamp()
     WHERE run_status='running' AND created_at < now()-interval '3 minutes'`,
  )
}

// Explicit projection. Do not expose owners, event IDs, provider replies,
// idempotency keys, credentials or any part of a prompt in usage history.
export async function recentRuns(db: DB, payer: string) {
  const rows = await db.rows(
    `SELECT id,purpose,provider,model,connection_id AS "connectionId",unit,
      prompt_tokens::float8 AS "promptTokens",completion_tokens::float8 AS "completionTokens",total_tokens::float8 AS "totalTokens",
      run_status AS "runStatus",status AS billing,COALESCE(token_amount,amount)::float8 AS amount,
      COALESCE(token_reserved,reserved)::float8 AS reserved,failure_code AS "failureCode",
      created_at AS "createdAt",finished_at AS "finishedAt",duration_ms AS "durationMs"
      FROM usage_ledger WHERE payer=$1 AND run_status IS NOT NULL
      ORDER BY created_at DESC,id LIMIT 30`,
    [payer],
  )
  if (payer === 'official') return rows
  // Older USD-only clients retain the original private history projection.
  return rows.map((row) => {
    if (row.unit === 'tokens') return row
    const { unit, promptTokens, completionTokens, totalTokens, ...legacy } = row
    return legacy
  })
}
