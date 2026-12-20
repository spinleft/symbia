import type { DB } from '../../packages/database/index.ts'
import { check, Problem, uid } from '../../packages/domain/index.ts'
import type { Auth } from './auth.ts'
import {
  enqueue,
  nextWeekly,
  pauseRules,
  validSources,
  verifyDraftSources,
} from './automation-data.ts'
import { prepareAutomation } from './execution.ts'

export type WorkerMode = 'off' | 'wake' | 'resident'

// No reservation exists outside the transaction that claims a job. A crash
// after commit is indistinguishable from a lost response. Never auto-resend it.
async function recover(t: DB) {
  const lost =
    await t.rows(`UPDATE automation_jobs SET status='uncertain',error='interrupted',lease_until=NULL
    WHERE status='running' AND lease_until<=clock_timestamp() RETURNING debit`)
  if (lost.length)
    await t.rows(
      `UPDATE usage_ledger SET run_status='failed',failure_code='interrupted',
    status=CASE WHEN status='reserved' THEN 'uncertain' ELSE status END,finished_at=clock_timestamp()
    WHERE id=ANY($1::text[]) AND run_status='running'`,
      [lost.map((j) => j.debit)],
    )
}

export async function expireSources(t: DB, owner?: string) {
  // An inbox read already holds its owner's lock. During a background sweep,
  // lock affected accounts first, before cascading to jobs and their drafts.
  const owners = owner
    ? [owner]
    : (
        await t.rows(`SELECT id FROM users WHERE id IN
    (SELECT owner FROM automation_sources WHERE expires_at<=now())
    ORDER BY id LIMIT 100 FOR NO KEY UPDATE SKIP LOCKED`)
      ).map((row) => row.id)
  if (owners.length)
    await t.rows(
      'DELETE FROM automation_sources WHERE expires_at<=now() AND owner=ANY($1::text[])',
      [owners],
    )
  await t.rows(
    'DELETE FROM automation_previews WHERE expires_at<=now() AND ($1::text IS NULL OR owner=$1)',
    [owner ?? null],
  )
}

async function scheduled(t: DB) {
  const rules = await t.rows(`SELECT r.id,r.owner,r.project_id,r.time_zone FROM automation_rules r
    JOIN users u ON u.id=r.owner WHERE r.reason IS NULL AND r.next_run_at<=now()
    AND r.expires_at>now() AND NOT u.banned AND u.experience_mode!='off'
    ORDER BY r.next_run_at,r.id LIMIT 10 FOR NO KEY UPDATE OF u,r SKIP LOCKED`)
  for (const r of rules) {
    await enqueue(t, r.owner, r.project_id, 'weekly', r.id)
    await t.rows('UPDATE automation_rules SET next_run_at=$2 WHERE id=$1', [
      r.id,
      await nextWeekly(t, r.time_zone),
    ])
  }
}

async function claim(t: DB, connections: Auth['connections']) {
  // Owner first, as on edits, pause and review. Two processes may run different
  // jobs for one member, but can never reserve the same job or balance twice.
  // A simultaneous inbox read may briefly hold the owner lock. Skipping
  // that owner could lose the only wake-up on a sleeping host.
  const candidate = await t.one(`SELECT j.id,j.owner FROM automation_jobs j
    JOIN automation_rules r ON r.id=j.rule_id WHERE j.status='queued' AND r.reason IS NULL
    ORDER BY j.created_at,j.id LIMIT 1`)
  if (!candidate) return null
  await t.rows('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE', [candidate.owner])
  const job = await t.one(
    `SELECT j.id,j.owner,j.rule_id,j.attempts,r.action,r.connection_id,r.model,
    r.grant_version,r.monthly_limit,r.unit FROM automation_jobs j
    JOIN automation_rules r ON r.id=j.rule_id WHERE j.id=$1 AND j.status='queued' AND r.reason IS NULL
    FOR NO KEY UPDATE OF j SKIP LOCKED`,
    [candidate.id],
  )
  if (!job) return 'blocked' as const
  const attempt = job.attempts + 1
  await t.rows(
    `UPDATE automation_jobs SET status='running',attempts=$2,error=NULL,
    lease_until=clock_timestamp()+interval '3 minutes' WHERE id=$1`,
    [job.id, attempt],
  )
  const verify = async (tx: DB) => {
    const active = await tx.one(
      `SELECT j.id FROM automation_jobs j JOIN automation_rules r ON r.id=j.rule_id
      WHERE j.id=$1 AND j.status='running' AND j.attempts=$2 AND j.lease_until>clock_timestamp()
      AND r.reason IS NULL AND r.expires_at>clock_timestamp() FOR NO KEY UPDATE OF r,j`,
      [job.id, attempt],
    )
    check(active, 409, 'Automation expired')
    return verifyDraftSources(tx, job.owner, job.id)
  }
  try {
    const sources = await verify(t)
    validSources(job.action, sources)
    const { execution, debit } = await prepareAutomation(t, {
      owner: job.owner,
      connections,
      connectionId: job.connection_id,
      grantVersion: job.grant_version,
      model: job.model,
      ruleId: job.rule_id,
      monthlyLimit: Number(job.monthly_limit),
      unit: job.unit,
      jobId: job.id,
      action: job.action,
      sources,
      verify: async (tx) => {
        await verify(tx)
      },
    })
    await t.rows('UPDATE automation_jobs SET debit=$2 WHERE id=$1', [job.id, debit])
    return { job, execution, debit }
  } catch (error) {
    if (!(error instanceof Problem)) throw error
    const reason = /budget/i.test(error.message)
      ? 'budget'
      : /connection/i.test(error.message)
        ? 'connection'
        : /expired/i.test(error.message)
          ? 'expired'
          : /saving/i.test(error.message)
            ? 'privacy'
            : /source|sensitive/i.test(error.message)
              ? 'sources'
              : 'permission'
    await t.rows(
      `UPDATE automation_jobs SET status=$2,error=$3,lease_until=NULL,attempts=attempts-1
      WHERE id=$1`,
      [job.id, reason === 'budget' ? 'blocked' : 'cancelled', reason],
    )
    await pauseRules(t, job.owner, reason, job.rule_id)
    return 'blocked' as const
  }
}

async function step(db: DB, connections: Auth['connections']) {
  const claimed = await db.tx((t) => claim(t, connections))
  if (!claimed) return false
  if (claimed === 'blocked') return true
  const { execution, job, debit } = claimed
  try {
    await execution.run(db, async (t, result) => {
      const done = await t.one(
        `UPDATE automation_jobs SET status='done',lease_until=NULL
        WHERE id=$1 AND debit=$2 AND status='running' AND lease_until>clock_timestamp() RETURNING id`,
        [job.id, debit],
      )
      check(done, 409, 'Automation expired')
      await t.rows(
        `INSERT INTO automation_drafts(id,owner,job_id,action,title,body,original_title,original_body)
        VALUES($1,$2,$3,$4,$5,$6,$5,$6)`,
        [uid(), job.owner, job.id, job.action, result.title, result.body],
      )
    })
  } catch {
    // Never persist provider errors or prompts. A revoked lease cannot modify
    // a replacement job. Unknown-cost failures require operator reconciliation.
    await db.rows(
      `UPDATE automation_jobs j SET lease_until=NULL,
      status=CASE WHEN l.run_status='discarded' THEN 'cancelled'
                  WHEN l.status!='charged' THEN 'uncertain' ELSE 'failed' END,
      error=CASE WHEN l.run_status='discarded' THEN 'permission'
                 WHEN l.status!='charged' THEN 'uncertain'
                 WHEN l.failure_code='invalid_response' THEN 'invalid_output'
                 WHEN l.failure_code IN ('unsent','invalid_output') THEN l.failure_code ELSE 'provider' END
      FROM usage_ledger l WHERE j.id=$1 AND j.debit=l.id AND l.id=$2 AND j.status='running'`,
      [job.id, debit],
    )
  }
  return true
}

export function automationWorker(db: DB, connections: Auth['connections'], mode: WorkerMode) {
  let running: Promise<void> | undefined,
    again = false,
    stopped = false
  async function work() {
    do {
      again = false
      await db.tx((t) => expireSources(t))
      await db.tx(recover)
      if (mode !== 'off') await db.tx(scheduled)
      if (mode !== 'off')
        for (let i = 0; i < 10 && !stopped; i++) if (!(await step(db, connections))) break
    } while (again && !stopped)
  }
  function kick() {
    if (stopped) return
    if (running) {
      again = true
      return
    }
    running = work()
      .catch(() => console.error('Personal automation queue unavailable'))
      .finally(() => {
        running = undefined
      })
  }
  const timer = mode === 'resident' ? setInterval(kick, 60_000).unref() : undefined
  return {
    mode,
    kick,
    async drain() {
      while (running) await running
    },
    async stop() {
      stopped = true
      clearInterval(timer)
      await running
    },
  }
}
