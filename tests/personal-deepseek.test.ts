import { createHash, randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { personalTokenReserve as reserve } from '../packages/agents/index.ts'
import { personalDeepSeek, personalDeepSeekId } from '../apps/server/personal-deepseek.ts'
import { buildApp } from '../apps/server/server.ts'
import { publicUsage, reserveOfficial, settle } from '../apps/server/budget.ts'
import { openTestStore } from './store.ts'
import {
  config,
  connection,
  compatible,
  pauseProvider,
  reply,
  browserSession,
} from './model-fixture.ts'

const env = {
  PERSONAL_DEEPSEEK_GITHUB_ID: '43210',
  PERSONAL_DEEPSEEK_MODEL: 'deepseek-test',
  PERSONAL_DEEPSEEK_BASE_URL: 'https://llm.example.org/v1/',
  PERSONAL_DEEPSEEK_API_KEY: 'personal-test-only',
  PERSONAL_DEEPSEEK_BUDGET_TOKENS: '250000',
}
const managed = personalDeepSeek(env, false)!
const route = '/connections/personal-deepseek/budget'
const select = { connectionId: personalDeepSeekId, model: env.PERSONAL_DEEPSEEK_MODEL }
const ask = { ...select, message: '夜景路灯有条纹，怎么检查？', temporary: true }
const answer = { answer: '保持机位不变，比较不同快门。', draft: '', needsReview: true }
const draft = { title: '夜景快门对照', body: '降到 1/50 秒后仍有残留。' }
const sample = (content: object, usage: object) =>
  Response.json({
    choices: [{ message: { content: JSON.stringify(content) } }],
    usage,
  })
let active: Awaited<ReturnType<typeof buildApp>> | undefined
afterEach(async () => {
  await active?.app.close()
  active = undefined
  vi.unstubAllGlobals()
})

async function setup() {
  const db = await openTestStore()
  const settings = {
    ...config,
    personalDeepSeek: managed,
    budgetUnit: 'tokens' as const,
    budget: 250000,
    answerBudget: 250000,
    automation: 'wake' as const,
  }
  const server = (active = await buildApp(db, settings))
  await server.jobs.drain()
  const secret = randomUUID()
  await db.rows('INSERT INTO users(id,name) VALUES($1,$1)', [managed.owner])
  await db.rows(
    "INSERT INTO auth_sessions(digest,owner_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
    [createHash('sha256').update(secret).digest('base64url'), managed.owner],
  )
  async function request(
    path: string,
    body?: object,
    status = 200,
    headers: Record<string, string> = {},
  ) {
    const r = await server.app.inject({
      method: body ? 'POST' : 'GET',
      url: '/api/v1' + path,
      payload: body,
      headers,
      cookies: { '__Host-symbia_sid': secret },
    })
    expect(r.statusCode, r.body).toBe(status)
    return r.json()
  }
  async function state() {
    await server.automations.drain()
    return request('/automations')
  }
  async function project() {
    const { id: projectId } = await request('/projects', { name: '夜景' })
    const expiresAt = new Date(Date.now() + 15 * 86400000).toISOString()
    const path = '/projects/' + projectId + '/sources'
    await request(path, {
      kind: 'step',
      title: '路灯',
      body: '快门从 1/500 秒改为 1/50 秒，仍有横纹。',
      confirmed: true,
      expiresAt,
    })
    const rule = {
      projectId,
      ...select,
      action: 'post',
      unit: 'tokens',
      monthlyLimit: 100000,
      expiresAt,
      timeZone: 'Asia/Shanghai',
    }
    return { path, rule }
  }
  async function versioned(input: object) {
    const { settingsVersion } = (await request('/state')).connections.find(
      (c: { id: string }) => c.id === personalDeepSeekId,
    )
    return { ...input, settingsVersion }
  }
  const change = async (monthlyLimit: number, enabled = true) =>
    request(route, await versioned({ monthlyLimit, enabled }))
  return { db, request, state, project, server, settings, versioned, change }
}

it('requires an explicit owner and a dedicated configuration, never inheriting public credentials', () => {
  expect(
    personalDeepSeek({ PUBLIC_LLM_API_KEY: 'operator', ADMIN_GITHUB_ID: '43210' }, false),
  ).toBeUndefined()
  expect(personalDeepSeek(env, true)).toBeUndefined()
  expect(personalDeepSeek({ ...env, PERSONAL_DEEPSEEK_BUDGET_TOKENS: '0' }, false)).toBeUndefined()
  expect(managed).toMatchObject({
    owner: 'gh-43210',
    provider: { endpoint: 'https://llm.example.org/v1/chat/completions', personalTokens: true },
  })
  for (const change of [
    { PERSONAL_DEEPSEEK_API_KEY: '', PUBLIC_LLM_API_KEY: 'cannot-fallback' },
    { PERSONAL_DEEPSEEK_GITHUB_ID: '*' },
    { PERSONAL_DEEPSEEK_BASE_URL: 'http://llm.example.org' },
    { PERSONAL_DEEPSEEK_BASE_URL: 'https://llm.example.org/?x=1' },
    ...['0.5', String(reserve - 1), '1e9', '9007199254740992'].map(
      (PERSONAL_DEEPSEEK_BUDGET_TOKENS) => ({ PERSONAL_DEEPSEEK_BUDGET_TOKENS }),
    ),
  ])
    expect(() => personalDeepSeek({ ...env, ...change }, false)).toThrow()
})

it('exposes the managed connection only to its GitHub owner, including when another member is an admin', async () => {
  const { db, server, request } = await setup()
  vi.stubGlobal('fetch', vi.fn())
  const other = await browserSession(db, server)
  await db.rows("UPDATE users SET role='admin' WHERE id=$1", [other.owner])
  const state = await request('/state')
  expect(state.connections).toEqual([{ ...selectDescriptor(), spent: 0, ready: true }])
  expect(JSON.stringify(state)).not.toContain(managed.key)
  expect(JSON.stringify(state.modelProviders)).not.toContain(managed.provider.id)
  expect(await other.request('/state')).toMatchObject({ connections: [], personalReady: false })
  await other.request('/ask', ask, 409)
  await other.request(
    route,
    { monthlyLimit: 50000, enabled: true, settingsVersion: state.connections[0].settingsVersion },
    404,
  )
  await other.request('/connections/' + personalDeepSeekId + '/disconnect', {}, 404)
  const { token } = await request('/tokens', { name: 'agent', scopes: ['write', 'read'] })
  await request(route, { monthlyLimit: 50000, enabled: true }, 403, {
    authorization: 'Bearer ' + token,
  })
  await request('/ask', { message: ask.message }, 409)
  expect(fetch).not.toHaveBeenCalled()
  expect((await request('/openapi.json')).paths[route].post).toBeTruthy()
  expect(await db.rows('SELECT id FROM usage_ledger')).toEqual([])
})

function selectDescriptor() {
  return {
    id: personalDeepSeekId,
    provider: personalDeepSeekId,
    name: 'DeepSeek',
    models: [select.model],
    unit: 'tokens',
    reservation: reserve,
    monthlyLimit: 250000,
    maxMonthlyLimit: 250000,
    managed: true,
    settingsVersion: expect.stringMatching(/^[a-f0-9]{64}$/),
    host: 'llm.example.org',
  }
}

it('charges real units to chat and private draft review independently of an exhausted public pool and USD provider', async () => {
  const { db, settings, request, project, state, versioned } = await setup()
  const publicId = await db.tx((t) => reserveOfficial(t, settings, 'question', 'answer'))
  await settle(db, publicId!, 'answer', 0, { total: 250000 })
  const official = await publicUsage(db, 'tokens')
  const remote = vi
    .fn()
    .mockResolvedValueOnce(sample(answer, { prompt_tokens: 631, completion_tokens: 382, cost: 0 }))
    .mockResolvedValueOnce(
      sample(draft, { total_tokens: 640, prompt_tokens: 185, completion_tokens: 455 }),
    )
    .mockResolvedValueOnce(reply(0.002))
  vi.stubGlobal('fetch', remote)
  expect(await request('/ask', await versioned(ask))).toMatchObject({
    answer: answer.answer,
    sharedId: null,
  })
  const { rule } = await project()
  for (const bad of [
    { unit: 'usd' },
    { unit: undefined },
    { monthlyLimit: reserve - 1 },
    { monthlyLimit: 250001 },
    { monthlyLimit: 40000.1 },
  ]) {
    await request('/rules/preview', { ...rule, ...bad }, 400)
  }
  const preview = await request('/rules/preview', rule)
  expect(preview).toMatchObject({ unit: 'tokens', reservation: reserve })
  expect(remote).toHaveBeenCalledOnce()
  await request('/rules', { ...rule, previewId: preview.previewId, confirmed: true })
  const box = await state()
  expect(box.rules).toMatchObject([{ spent: 640, unit: 'tokens', monthlyLimit: 100000 }])
  expect(box.jobs).toMatchObject([{ status: 'done', unit: 'tokens', amount: 640 }])
  expect(box.drafts).toMatchObject([{ ...draft, status: 'pending' }])
  const result = await request('/drafts/' + box.drafts[0].id + '/review', {
    action: 'edit',
    revision: 1,
    ...draft,
    body: '确认还有残留。',
  })
  expect(result.revision).toBe(2)
  const { id } = await request('/connections', connection)
  await request('/rules/preview', { ...rule, connectionId: id, model: compatible.models[0] }, 400)
  await request('/ask', { connectionId: id, message: 'Compare' })
  const user = await request('/state')
  expect(user.connections).toMatchObject([
    { id, spent: 0.002 },
    { id: personalDeepSeekId, spent: 1653 },
  ])
  expect(user.answersReady).toBe(false)
  const { runs } = await request('/model-runs')
  expect(runs).toMatchObject([
    { amount: 0.002 },
    {
      purpose: 'automation',
      unit: 'tokens',
      amount: 640,
      promptTokens: 185,
      completionTokens: 455,
      totalTokens: 640,
    },
    { purpose: 'interactive', unit: 'tokens', amount: 1013, reserved: reserve },
  ])
  expect(runs[0]).not.toHaveProperty('unit')
  expect(await publicUsage(db, 'tokens')).toEqual(official)
  for (const [url, init] of remote.mock.calls.slice(0, 2)) {
    expect(url).toBe(managed.provider.endpoint)
    expect(init.headers.Authorization).toBe('Bearer ' + managed.key)
  }
  expect(JSON.stringify([runs, box, user])).not.toContain(managed.key)
})

it('blocks stale tabs before dispatch and prevents saving an old form over a newer cap or pause', async () => {
  const { db, request, versioned, change } = await setup()
  vi.stubGlobal('fetch', vi.fn())
  const stale = await versioned({ monthlyLimit: 200000, enabled: true })
  const oldChat = await versioned(ask)
  await request('/ask', ask, 409)
  await request('/ask', { ...ask, settingsVersion: 'other-destination' }, 409)
  await change(150000)
  await request(route, stale, 409)
  await change(100000, false)
  await request(route, stale, 409)
  expect((await request('/state')).connections[0]).toMatchObject({
    ready: false,
    monthlyLimit: 100000,
  })
  await change(250000)
  await request('/ask', oldChat, 409)
  expect(fetch).not.toHaveBeenCalled()
  expect(await db.rows('SELECT id FROM usage_ledger')).toEqual([])
})

it('rejects altered budgets and stale previews, preserving current usage on disable and re-enable', async () => {
  const { request, project, state, change, versioned } = await setup()
  const remote = vi.fn().mockResolvedValueOnce(sample(draft, { total_tokens: 1000 }))
  vi.stubGlobal('fetch', remote)
  for (const monthlyLimit of [0, reserve - 1, 250001, 40000.5, '60000'])
    await request(route, await versioned({ enabled: true, monthlyLimit }), 400)
  await request(
    route,
    await versioned({ enabled: true, monthlyLimit: 50000, owner: 'someone' }),
    400,
  )
  const { rule } = await project()
  const preview = () => request('/rules/preview', rule)
  const activate = (previewId: string, status = 200) =>
    request('/rules', { ...rule, previewId, confirmed: true }, status)
  const initial = await preview()
  await change(200000)
  await activate(initial.previewId, 409)
  const { id } = await activate((await preview()).previewId)
  await state()
  const paused = '/rules/' + id + '/pause'
  await change(reserve)
  await request('/ask', await versioned(ask), 409)
  await request('/connections/' + personalDeepSeekId + '/disconnect', {})
  expect((await state()).rules[0].paused).toBe(true)
  const disabled = (await request('/state')).connections[0]
  expect(disabled).toMatchObject({ spent: 1000, ready: false, monthlyLimit: reserve })
  await request('/ask', ask, 409)
  await request(paused, { paused: false }, 409)
  await change(200000)
  expect((await state()).rules[0].paused).toBe(true)
  await request(paused, { paused: false })
  expect((await state()).rules[0].paused).toBe(false)
  expect((await request('/state')).connections[0].spent).toBe(1000)
  expect(remote).toHaveBeenCalledOnce()
})

it('holds missing usage, and closes in-flight access across a fast disable/enable cycle', async () => {
  const { request, change, versioned } = await setup()
  const pending = pauseProvider()
  const remote = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(sample(answer, { cost: 0 }))
  vi.stubGlobal('fetch', remote)
  const call = request('/ask', await versioned(ask), 409)
  try {
    await vi.waitFor(() => expect(remote).toHaveBeenCalledOnce())
    await change(2 * reserve, false)
    await change(2 * reserve)
  } finally {
    pending.resolve(sample(answer, { total_tokens: 42 }))
  }
  await call
  await request('/ask', await versioned(ask))
  await request('/ask', await versioned(ask), 409)
  expect((await request('/model-runs')).runs).toMatchObject([
    { amount: reserve, unit: 'tokens', billing: 'uncertain' },
    { amount: 42, unit: 'tokens', runStatus: 'discarded', billing: 'charged' },
  ])
  expect(remote).toHaveBeenCalledTimes(2)
})
