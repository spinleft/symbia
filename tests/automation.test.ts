import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { Store } from '../packages/database/index.ts'
import type { AutomationState, RuleInput } from '../packages/protocol/automation.ts'
import { buildApp } from '../apps/server/server.ts'
import { automationWorker } from '../apps/server/automation-worker.ts'
import { modelConnections } from '../apps/server/connections.ts'
import { browserSession, compatible, config, connection, pauseProvider } from './model-fixture.ts'
import { closeTestApps, openTestStore } from './store.ts'

let db: Store, server: Awaited<ReturnType<typeof buildApp>>
beforeAll(async () => {
  db = await openTestStore()
  server = await buildApp(db, { ...config, automation: 'wake' })
})
afterEach(async () => {
  await server.automations.drain()
  vi.unstubAllGlobals()
})
afterAll(() => closeTestApps(db, server?.app))
const expiresAt = new Date(Date.now() + 21 * 86400000).toISOString()
const note = {
  title: '夜景摄影',
  summary: '固定机位 LED 路灯，1/500 秒改为 1/50 秒，仍有横纹。',
  conditions: '站台',
  outcome: 'partial',
}
const input = {
  kind: 'chat',
  title: '补充',
  body: '地铁车厢用手机自动模式，仍有横纹。',
  confirmed: true,
  expiresAt,
}
function response(cost: number | undefined = 0.003, valid = true) {
  return Response.json({
    choices: [
      {
        message: {
          content: JSON.stringify(
            valid ? { title: '夜景', body: '还需要记录相机模式。' } : { private: true },
          ),
        },
      },
    ],
    usage: { cost },
  })
}
function otherWorker(mode: 'wake' | 'resident' = 'wake') {
  const connections = modelConnections(
    db,
    Buffer.from(config.encryptionKey, 'base64'),
    false,
    config.modelProviders,
  )
  return automationWorker(db, connections, mode)
}
async function session() {
  const { request, owner, cookies } = await browserSession(db, server)
  async function remove(path: string, status = 200) {
    const result = await server.app.inject({ method: 'DELETE', url: '/api/v1' + path, cookies })
    expect(result.statusCode, result.body).toBe(status)
  }
  const { id: connectionId } = await request('/connections', { ...connection, monthlyLimit: 1 })
  const { id: projectId } = await request('/projects', { name: '夜景摄影' })
  const path = '/projects/' + projectId + '/sources'
  await request('/experiences', note)
  const experienceId = (await request('/experiences/search', {})).experiences[0].id
  const { id: sourceId } = await request(path, { kind: 'experience', experienceId })
  const rule: RuleInput = {
    projectId,
    connectionId,
    action: 'post',
    monthlyLimit: 0.1,
    model: compatible.models[0],
    expiresAt,
    timeZone: 'Asia/Shanghai',
  }
  async function preview(values = rule) {
    const { previewId } = await request('/rules/preview', values)
    return { ...values, previewId, confirmed: true }
  }
  const activate = async (values = rule) =>
    (await request('/rules', await preview(values))).id as string
  const read = async (): Promise<AutomationState> => request('/automations')
  const state = async () => {
    await server.automations.drain()
    return read()
  }
  return { request, remove, owner, path, rule, experienceId, sourceId, activate, preview, state }
}

it('requires operator opt-in outside the demo, and exposes the session-only contract', async () => {
  const isolated = await openTestStore()
  const app = await buildApp(isolated, config)
  try {
    const { request } = await browserSession(isolated, app)
    expect(await request('/automations')).toMatchObject({ enabled: false })
    await request('/projects', { name: 'test' }, 403)
    const { paths } = await request('/openapi.json')
    expect(paths['/drafts/{id}/review'].post).toBeTruthy()
    expect(paths['/project-sources/{id}'].delete).toBeTruthy()
  } finally {
    await app.app.close()
  }
})

it('binds free preview to the exact member, policy, grant, input and action', async () => {
  vi.stubGlobal('fetch', vi.fn())
  const a = await session(),
    b = await session()
  const { request, rule, path } = a
  const preview = await request('/rules/preview', rule)
  expect(preview.reservation).toBe(compatible.maxCost)
  expect(preview.sources[0].body).toContain(note.summary)
  expect(preview.provider).toContain('api.example.org')
  const enable = { ...rule, previewId: preview.previewId, confirmed: true }
  await b.request('/rules', enable, 404)
  await b.request(b.path, { kind: 'experience', experienceId: a.experienceId }, 404)
  await request('/rules', { ...enable, monthlyLimit: 2 }, 409)
  await request('/rules', { ...enable, action: 'weekly' }, 409)
  await request('/rules', { ...enable, confirmed: false }, 400)
  await request('/rules/preview', { ...rule, action: 'merge' }, 409)
  await request('/rules/preview', { ...rule, timeZone: 'Not-a-zone' }, 400)
  await request('/rules/preview', { ...rule, expiresAt: new Date(0).toISOString() }, 400)
  await request('/rules/preview', { ...rule, monthlyLimit: 0 }, 400)
  await request('/rules/preview', { ...rule, connectionId: b.rule.connectionId }, 409)
  await request(path, { ...input, body: 'password: test-value' }, 422)
  await request(path, { ...input, body: 'llmt_example_fake_token_123' }, 422)
  await request(path, { ...input, confirmed: false }, 400)
  await request(path, { ...input, attachment: 'hidden' }, 400)
  await request(path, input)
  await request('/rules', enable, 409)
  const fresh = await a.preview()
  await request('/experiences/mode', { mode: 'off' })
  await request('/projects', { name: 'Another' }, 403)
  await request('/experiences/mode', { mode: 'manual' })
  await request('/rules', fresh, 409)
  expect((await a.state()).jobs).toEqual([])
  expect(fetch).not.toHaveBeenCalled()
})

it('coalesces repeated events, dispatches edits and never restores a deleted source', async () => {
  const a = await session()
  const remote = vi.fn(async () => response())
  vi.stubGlobal('fetch', remote)
  const data = await a.preview()
  const both = await Promise.all([a.request('/rules', data), a.request('/rules', data)])
  expect(both[0].id).toBe(both[1].id)
  const worker = otherWorker()
  worker.kick()
  await worker.drain()
  const first = await a.state()
  expect(first.drafts).toHaveLength(1)
  expect(first.rules[0].spent).toBe(0.003)
  const edit = '/experiences/' + a.experienceId + '/edit'
  await a.request(edit, note)
  await a.request(edit, {
    ...note,
    details: { problem: 'Private detail outside authorized input' },
  })
  await a.request(a.path, { kind: 'experience', experienceId: a.experienceId })
  expect((await a.state()).drafts).toEqual(first.drafts)
  expect(remote).toHaveBeenCalledOnce()
  const changed = { ...note, summary: '横纹变浅，还有残留。' }
  await a.request(edit, changed)
  const second = await a.state()
  expect(second.drafts).toHaveLength(1)
  expect(second.drafts[0].id).not.toBe(first.drafts[0].id)
  expect(second.jobs[0].trigger).toBe('changed')
  await a.request(a.path, input)
  await a.request(a.path, input)
  expect((await a.state()).drafts).toHaveLength(2)
  expect(remote).toHaveBeenCalledTimes(3)
  await a.remove('/experiences/' + a.experienceId)
  expect((await a.state()).drafts).toEqual([])
  await a.remove('/rules/' + data.previewId)
  await a.request('/rules', data, 409)
  await a.remove('/projects/' + a.rule.projectId)
  expect((await a.state()).projects).toEqual([])
  expect((await a.request('/model-runs')).runs).toHaveLength(3)
})

it.each(['pause', 'off', 'unbind', 'delete', 'expire', 'project', 'rule', 'lease'])(
  'fences late results after %s and keeps one settled bill',
  async (action) => {
    const a = await session()
    const pending = pauseProvider()
    const remote = vi.fn().mockReturnValueOnce(pending.promise)
    vi.stubGlobal('fetch', remote)
    const ruleId = await a.activate()
    const route = '/rules/' + ruleId + '/pause'
    try {
      await vi.waitFor(() => expect(remote).toHaveBeenCalledOnce())
      if (action === 'pause') {
        await a.request(route, { paused: true })
        await a.request(route, { paused: false })
      } else if (action === 'off') {
        await a.request('/experiences/mode', { mode: 'off' })
        await a.request('/experiences/mode', { mode: 'private' })
      } else if (action === 'unbind') {
        await a.request('/connections/' + a.rule.connectionId + '/disconnect', {})
        await a.request(route, { paused: false }, 409)
      } else if (action === 'delete') await a.remove('/experiences/' + a.experienceId)
      else if (action === 'project') await a.remove('/projects/' + a.rule.projectId)
      else if (action === 'rule') await a.remove('/rules/' + ruleId)
      else if (action === 'expire')
        await db.rows(
          "UPDATE automation_rules SET expires_at=now()-interval '1 minute' WHERE id=$1",
          [ruleId],
        )
      else {
        await db.rows(
          "UPDATE automation_jobs SET lease_until=now()-interval '1 minute' WHERE rule_id=$1",
          [ruleId],
        )
        const restarted = otherWorker()
        restarted.kick()
        await restarted.drain()
      }
    } finally {
      pending.resolve(response())
    }
    const state = await a.state()
    expect(state.drafts).toEqual([])
    if (action === 'off') expect(state.rules[0].reason).toBe('privacy')
    if (action === 'lease')
      expect(state.jobs[0]).toMatchObject({ status: 'uncertain', error: 'interrupted' })
    const runs = (await a.request('/model-runs')).runs
    expect(runs).toMatchObject([{ purpose: 'automation', amount: 0.003, billing: 'charged' }])
    expect(runs[0].runStatus).not.toBe('succeeded')
    expect(remote).toHaveBeenCalledOnce()
  },
)

it('dispatches due work on a resident timer without a page visit and stops polling on shutdown', async () => {
  const a = await session()
  const remote = vi.fn(async () => response())
  vi.stubGlobal('fetch', remote)
  const id = await a.activate({ ...a.rule, action: 'weekly' })
  await server.automations.drain()
  await db.rows("UPDATE automation_rules SET next_run_at=now()-interval '1 week' WHERE id=$1", [id])
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const resident = otherWorker('resident')
  try {
    vi.advanceTimersByTime(60000)
    await resident.drain()
    expect(remote).toHaveBeenCalledOnce()
    const drafts = await db.rows('SELECT action,status FROM automation_drafts WHERE owner=$1', [
      a.owner,
    ])
    expect(drafts).toEqual([{ action: 'weekly', status: 'pending' }])
    await resident.stop()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    await resident.stop()
    vi.useRealTimers()
  }
})

it('runs one missed recap offline with a local Monday schedule, then purges expired excerpts', async () => {
  const a = await session()
  await a.request(a.path, input)
  const remote = vi.fn(async () => response())
  vi.stubGlobal('fetch', remote)
  const id = await a.activate({ ...a.rule, action: 'weekly' })
  const initial = await a.state()
  expect(initial.rules[0].nextRunAt).toMatch(/T01:00:00.000Z$/)
  expect(new Date(initial.rules[0].nextRunAt!).getUTCDay()).toBe(1)
  expect(remote).not.toHaveBeenCalled()
  await server.automations.drain()
  await db.rows("UPDATE automation_rules SET next_run_at=now()-interval '3 weeks' WHERE id=$1", [
    id,
  ])
  const other = otherWorker()
  other.kick()
  server.automations.kick()
  await Promise.all([other.drain(), server.automations.drain()])
  const state = await a.state()
  expect(state.drafts).toMatchObject([{ action: 'weekly', status: 'pending' }])
  expect(state.jobs[0].trigger).toBe('weekly')
  expect(remote).toHaveBeenCalledOnce()
  await db.rows(
    "UPDATE automation_sources SET expires_at=now()-interval '1 hour' WHERE owner=$1 AND kind='chat'",
    [a.owner],
  )
  const after = await a.state()
  expect(after.drafts).toEqual([])
  expect(JSON.stringify(after)).not.toContain(input.body)
})

it('stops at the rule cap, supports explicit recovery and does not debit public inference', async () => {
  const a = await session()
  const remote = vi.fn(async () => response())
  vi.stubGlobal('fetch', remote)
  const id = await a.activate({ ...a.rule, monthlyLimit: 0.02 })
  await a.state()
  await a.request(a.path, input)
  const state = await a.state()
  expect(state.rules[0]).toMatchObject({ reason: 'budget', paused: true, spent: 0.003 })
  expect(state.jobs[0]).toMatchObject({ status: 'blocked', attempts: 0, error: 'budget' })
  expect(remote).toHaveBeenCalledOnce()
  await db.rows("UPDATE usage_ledger SET created_at=now()-interval '2 months' WHERE payer=$1", [
    a.owner,
  ])
  await a.request('/rules/' + id + '/pause', { paused: false })
  await a.request('/automation-jobs/' + state.jobs[0].id + '/retry', {})
  expect((await a.state()).drafts).toHaveLength(2)
  expect(remote).toHaveBeenCalledTimes(2)
  expect(await db.rows("SELECT * FROM usage_ledger WHERE payer='official'")).toEqual([])
})

it('permits an explicit retry after billed malformed output, never after a timeout', async () => {
  const a = await session()
  const remote = vi
    .fn()
    .mockResolvedValueOnce(response(0.001, false))
    .mockResolvedValueOnce(response())
    .mockRejectedValueOnce(new DOMException('timeout', 'TimeoutError'))
  vi.stubGlobal('fetch', remote)
  await a.activate()
  const failed = (await a.state()).jobs[0]
  expect(failed).toMatchObject({ status: 'failed', attempts: 1, error: 'invalid_output' })
  const retry = '/automation-jobs/' + failed.id + '/retry'
  await a.request(retry, {})
  await a.request(retry, {}, 409)
  expect((await a.state()).drafts).toHaveLength(1)
  await a.request(a.path, input)
  const state = await a.state()
  expect(state.jobs[0]).toMatchObject({ status: 'uncertain', attempts: 1, billing: 'uncertain' })
  await a.request('/automation-jobs/' + state.jobs[0].id + '/retry', {}, 409)
  expect(remote).toHaveBeenCalledTimes(3)
  expect(state.rules[0].spent).toBe(0.024)
})
