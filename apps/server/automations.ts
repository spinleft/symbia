import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { DB } from '../../packages/database/index.ts'
import { check, uid } from '../../packages/domain/index.ts'
import {
  automationPosts,
  automationDeletes,
  type AutomationState,
} from '../../packages/protocol/automation.ts'
import type { Auth } from './auth.ts'
import { lockOwner } from './account.ts'
import { automationUsage } from './budget.ts'
import { projectSources } from './automation-data.ts'
import { unsafeSummary } from '../../packages/protocol/experience-safety.ts'
import { reviewDraft } from './automation-review.ts'
import { activateRule, addSource, previewRule, retry, setPaused } from './automation-rules.ts'
import { automationWorker, expireSources, type WorkerMode } from './automation-worker.ts'

async function readState(t: DB, owner: string, mode: WorkerMode): Promise<AutomationState> {
  await lockOwner(t, owner)
  await expireSources(t, owner)
  const projects = await t.rows(
    'SELECT id,name FROM automation_projects WHERE owner=$1 ORDER BY created_at DESC,id',
    [owner],
  )
  const sources = await projectSources(t, owner)
  for (const p of projects) p.sources = sources.get(p.id) ?? []
  const rules = await t.rows(
    `SELECT id,project_id AS "projectId",action,model,connection_id AS "connectionId",
    unit,monthly_limit::float8 AS "monthlyLimit",time_zone AS "timeZone",expires_at AS "expiresAt",
    next_run_at AS "nextRunAt",reason IS NOT NULL OR expires_at<=now() AS paused,
    CASE WHEN expires_at<=now() THEN 'expired' ELSE reason END AS reason
    FROM automation_rules WHERE owner=$1 ORDER BY created_at DESC,id`,
    [owner],
  )
  for (const unit of ['usd', 'tokens'] as const) {
    const sameUnit = rules.filter((r) => r.unit === unit)
    if (!sameUnit.length) continue
    const usage = await automationUsage(t, owner, unit)
    for (const r of sameUnit) r.spent = usage.get(r.id) ?? 0
  }
  const jobs = await t.rows(
    `SELECT j.id,j.rule_id AS "ruleId",j.trigger,j.status,j.attempts,j.error,
     j.created_at AS "createdAt",j.source_ids AS "sourceIds",r.unit,COALESCE(l.token_amount,l.amount)::float8 AS amount,l.status AS billing
     FROM automation_jobs j JOIN automation_rules r ON r.id=j.rule_id LEFT JOIN usage_ledger l ON l.id=j.debit
     WHERE j.owner=$1 AND (j.status NOT IN ('done','cancelled')
       OR EXISTS(SELECT 1 FROM automation_drafts d WHERE d.job_id=j.id)
       OR j.id IN (SELECT id FROM automation_jobs WHERE owner=$1 ORDER BY created_at DESC LIMIT 50))
     ORDER BY j.created_at DESC,j.id`,
    [owner],
  )
  const drafts = await t.rows(
    `SELECT id,job_id AS "jobId",action,title,body,original_title AS "originalTitle",
     original_body AS "originalBody",revision,status,item_id AS "itemId",created_at AS "createdAt"
     FROM automation_drafts WHERE owner=$1 ORDER BY created_at DESC,id`,
    [owner],
  )
  return {
    enabled: mode !== 'off',
    worker: mode === 'resident' ? 'resident' : 'wake',
    projects,
    rules,
    jobs,
    drafts,
  }
}

export function installAutomations(app: FastifyInstance, db: DB, auth: Auth, mode: WorkerMode) {
  check(['off', 'wake', 'resident'].includes(mode), 400, 'Invalid personal automation mode')
  const root = '/api/v1'
  const worker = automationWorker(db, auth.connections, mode)
  async function session(req: FastifyRequest, res: FastifyReply) {
    const member = await auth.resolve(req, res)
    check(member, 401, 'Please sign in')
    check(
      member.scopes === null && req.headers.authorization === undefined,
      403,
      'Browser session required',
    )
    check(!member.user.banned, 403, 'Suspended')
    return member
  }
  app.get(root + '/automations', async (req, res) => {
    const m = await session(req, res)
    const state = await db.tx((t) => readState(t, m.user.id, mode))
    worker.kick()
    return state
  })
  type Route = { Params: { id?: string } }
  for (const path of Object.keys(automationPosts) as (keyof typeof automationPosts)[]) {
    app.post<Route>(root + path, async (req, res) => {
      const m = await session(req, res)
      const owner = m.user.id,
        id = req.params.id!
      const parsed = automationPosts[path].safeParse(req.body)
      check(parsed.success, 400, 'Invalid automation fields')
      const input = <P extends keyof typeof automationPosts>(_path: P) =>
        parsed.data as (typeof automationPosts)[P]['_output']
      const result = await db.tx(async (t) => {
        const user = await lockOwner(t, owner)
        if (path === '/drafts/:id/review') return reviewDraft(t, m, id, input(path))
        if (path === '/rules/:id/pause' && input(path).paused)
          return setPaused(t, auth, owner, id, true)
        check(mode !== 'off', 403, 'Personal automation disabled')
        check(user.mode !== 'off', 403, 'Experience saving disabled')
        switch (path) {
          case '/projects': {
            const { name } = input(path)
            check(!unsafeSummary({ title: name, summary: '' }), 422, 'Remove sensitive details')
            return t.one(
              'INSERT INTO automation_projects(id,owner,name) VALUES($1,$2,$3) RETURNING id',
              [uid(), owner, name],
            )
          }
          case '/projects/:id/sources':
            return addSource(t, owner, id, input(path))
          case '/rules/preview':
            return previewRule(t, auth, owner, user.revision, input(path))
          case '/rules':
            return activateRule(t, auth, owner, user.revision, input(path))
          case '/rules/:id/pause':
            return setPaused(t, auth, owner, id, false)
          case '/automation-jobs/:id/retry':
            return retry(t, owner, id)
        }
      })
      if (
        path === '/rules' ||
        path === '/automation-jobs/:id/retry' ||
        path === '/projects/:id/sources'
      )
        worker.kick()
      return result
    })
  }
  const tables = {
    '/projects/:id': 'automation_projects',
    '/project-sources/:id': 'automation_sources',
    '/drafts/:id': 'automation_drafts',
    '/rules/:id': 'automation_rules',
  }
  for (const path of automationDeletes)
    app.delete<Route>(root + path, async (req, res) => {
      const { user } = await session(req, res)
      return db.tx(async (t) => {
        await lockOwner(t, user.id)
        const values = [user.id, req.params.id]
        const row = await t.one(
          'DELETE FROM ' + tables[path] + ' WHERE owner=$1 AND id=$2 RETURNING id',
          values,
        )
        check(row, 404, 'Record unavailable')
        if (path === '/rules/:id')
          await t.rows('DELETE FROM automation_previews WHERE owner=$1 AND id=$2', values)
        return { ok: true }
      })
    })
  return worker
}
