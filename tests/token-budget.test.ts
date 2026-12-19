import { afterEach, expect, it, vi } from 'vitest'
import { publicTokenReserve as reserve } from '../packages/agents/index.ts'
import {
  publicBudget,
  answersReady,
  reserveOfficial,
  settle,
  spent,
  type Runtime,
} from '../apps/server/budget.ts'
import { expireInterruptedRuns, recentRuns, prepareAnswer } from '../apps/server/execution.ts'
import { publicInference } from '../apps/server/public-inference.ts'
import { answerQuestion } from '../apps/server/public-answers.ts'
import { scheduler } from '../apps/server/queue.ts'
import { seed } from '../apps/server/seed.ts'
import { buildApp } from '../apps/server/server.ts'
import { browserSession, config as browserConfig, connection, reply } from './model-fixture.ts'
import { openTestStore, closeTestApps } from './store.ts'

const env = {
  PUBLIC_LLM_BASE_URL: 'https://deepseek.example.org',
  PUBLIC_LLM_MODEL: 'deepseek-v4.1-flash',
  PUBLIC_LLM_API_KEY: 'test-public-only',
  PUBLIC_BUDGET_UNIT: 'tokens',
  PUBLIC_BUDGET_TOKENS: String(4 * reserve),
  PUBLIC_ANSWER_BUDGET_TOKENS: String(2 * reserve),
}
const config: Runtime = { demo: false, ...publicInference(env, false), ...publicBudget(env) }
const question = { questionId: 'q-night', version: 1, confirmed: true } as const
const answer = { answer: 'Repeat with a slower shutter [1].' }
const analysis = {
  title: 'Shutter speed',
  body: 'Repeat with the same camera.',
  conditions: 'LED',
  kind: 'method',
  boards: [],
  question: '',
  warning: '',
}
const completion = (data: object, usage: object, finish = 'stop') =>
  Response.json({
    choices: [{ message: { content: JSON.stringify(data) }, finish_reason: finish }],
    usage,
  })
afterEach(() => vi.unstubAllGlobals())

it('selects limits by unit, requires whole token limits and keeps USD defaults on existing installs', () => {
  expect(publicBudget({})).toEqual({ budgetUnit: 'usd', budget: 2, answerBudget: undefined })
  expect(publicBudget({ PUBLIC_BUDGET_USD: '' }).budget).toBe(0)
  expect(publicBudget({ ...env, PUBLIC_BUDGET_USD: '0', PUBLIC_ANSWER_BUDGET_USD: '0' })).toEqual({
    budgetUnit: 'tokens',
    budget: 4 * reserve,
    answerBudget: 2 * reserve,
  })
  expect(publicBudget({ PUBLIC_BUDGET_UNIT: 'tokens', PUBLIC_BUDGET_USD: '100' })).toEqual({
    budgetUnit: 'tokens',
    budget: 0,
    answerBudget: undefined,
  })
  expect(publicBudget({ ...env, PUBLIC_BUDGET_UNIT: 'usd', PUBLIC_BUDGET_USD: '0.5' })).toEqual({
    budgetUnit: 'usd',
    budget: 0.5,
    answerBudget: undefined,
  })
  expect(() => publicBudget({ PUBLIC_BUDGET_UNIT: 'typo' })).toThrow('PUBLIC_BUDGET_UNIT')
  for (const field of ['PUBLIC_BUDGET_TOKENS', 'PUBLIC_ANSWER_BUDGET_TOKENS']) {
    for (const value of ['-1', '0.5', '1e3', 'Infinity', '9007199254740992', 'NaN'])
      expect(() => publicBudget({ ...env, [field]: value })).toThrow(field)
  }
})

it('serializes the last available reservation and separates the UTC month, unit and answer sub-limit', async () => {
  const db = await openTestStore()
  try {
    const limits = { ...config, budget: 2 * reserve, answerBudget: reserve }
    const claim = (event: string, purpose: 'answer' | 'maintenance') =>
      db.tx((t) => reserveOfficial(t, limits, event, purpose))
    await db.rows(`INSERT INTO usage_ledger(id,purpose,unit,token_amount,token_reserved,created_at)
 VALUES ('last-month','answer','tokens',99999,99999,now()-interval '32 days')`)
    await db.rows("INSERT INTO usage_ledger(id,amount,status) VALUES('usd',1.5,'charged')")
    expect(await answersReady(db, { ...limits, answerBudget: undefined })).toBe(false)
    expect(await answersReady(db, { ...limits, answerBudget: 0 })).toBe(false)
    expect(await answersReady(db, { ...limits, demo: true, answerBudget: reserve - 1 })).toBe(false)
    expect(await answersReady(db, { ...limits, demo: true, answerBudget: reserve })).toBe(true)
    expect(await answersReady(db, { ...limits, budget: reserve - 1 })).toBe(false)
    const ids = await Promise.all([claim('a', 'answer'), claim('b', 'answer')])
    expect(ids.filter(Boolean)).toHaveLength(1)
    expect(await answersReady(db, limits)).toBe(false)
    expect(await claim('review', 'maintenance')).toBeTruthy()
    expect(await claim('review2', 'maintenance')).toBeNull()
    expect(await spent(db, undefined, 'tokens')).toBe(2 * reserve)
    await settle(db, ids.find(Boolean)!, 'answer', 1.99, {
      total: 500,
      prompt: 320,
      completion: 180,
    })
    await settle(db, ids.find(Boolean)!, 'answer', 0, { total: 0 })
    expect(await spent(db, 'answer', 'tokens')).toBe(500)
    expect(await spent(db, undefined, 'tokens')).toBe(reserve + 500)
    expect(await spent(db)).toBe(1.5)
    const last = { ...limits, answerBudget: reserve + 500, budget: 2 * reserve + 500 }
    const race = await Promise.all(
      (['answer', 'maintenance'] as const).map((p) => db.tx((t) => reserveOfficial(t, last, p, p))),
    )
    expect(race.filter(Boolean)).toHaveLength(1)
    expect(await spent(db, undefined, 'tokens')).toBe(last.budget)
  } finally {
    await db.close()
  }
})

it('settles the two DeepSeek paths from tokens only and accounts for cache reuse and queue retries', async () => {
  const db = await openTestStore()
  const remote = vi
    .fn()
    .mockResolvedValueOnce(
      completion(answer, { total_tokens: 984, prompt_tokens: 650, completion_tokens: 334 }),
    )
    .mockResolvedValueOnce(completion(analysis, { total_tokens: 1174 }, 'length'))
    .mockResolvedValueOnce(
      completion(analysis, {
        prompt_tokens: 232,
        completion_tokens: 993,
        completion_tokens_details: { reasoning_tokens: 791 },
        cost: 5,
      }),
    )
  vi.stubGlobal('fetch', remote)
  try {
    await seed(db, true)
    const first = await answerQuestion(db, config, 'bob', question, 'first')
    expect(first.reused).toBe(false)
    expect((await answerQuestion(db, config, 'bob', question, 'replay')).reused).toBe(true)
    await db.rows("INSERT INTO events(id,item,kind) VALUES('review','k-night','comment')")
    const jobs = scheduler(db, config)
    jobs.kick()
    await jobs.drain()
    expect(await db.one("SELECT status,attempts FROM events WHERE id='review'")).toEqual({
      status: 'pending',
      attempts: 1,
    })
    await db.rows("UPDATE events SET run_at=now() WHERE id='review'")
    jobs.kick()
    await jobs.drain()
    await jobs.stop()
    expect(await db.one("SELECT status,attempts FROM events WHERE id='review'")).toEqual({
      status: 'done',
      attempts: 2,
    })
    expect(remote).toHaveBeenCalledTimes(3)
    expect(await recentRuns(db, 'official')).toMatchObject([
      {
        purpose: 'maintenance',
        unit: 'tokens',
        amount: 1225,
        reserved: reserve,
        runStatus: 'succeeded',
        billing: 'charged',
        promptTokens: 232,
        completionTokens: 993,
        totalTokens: 1225,
      },
      {
        purpose: 'maintenance',
        unit: 'tokens',
        amount: 1174,
        runStatus: 'failed',
        billing: 'charged',
        failureCode: 'invalid_response',
      },
      {
        purpose: 'answer',
        unit: 'tokens',
        amount: 984,
        runStatus: 'succeeded',
        billing: 'charged',
      },
    ])
    expect(await spent(db)).toBe(0)
    expect(await spent(db, 'answer', 'tokens')).toBe(984)
    expect(await spent(db, 'maintenance', 'tokens')).toBe(2399)
    expect(await spent(db, undefined, 'tokens')).toBe(3383)
    expect(
      await db.rows('SELECT id FROM usage_ledger WHERE amount IS NOT NULL OR reserved IS NOT NULL'),
    ).toHaveLength(0)
  } finally {
    await db.close()
  }
})

it('keeps uncertain usage reserved even with a USD price and charges for discarded output', async () => {
  const db = await openTestStore()
  const remote = vi
    .fn()
    .mockResolvedValueOnce(completion({ answer: 'Invalid [99]' }, { total_tokens: 51 }))
    .mockRejectedValueOnce(new DOMException('timeout', 'TimeoutError'))
    .mockResolvedValueOnce(completion(answer, { cost: 0, total_tokens: -1 }))
  vi.stubGlobal('fetch', remote)
  try {
    await seed(db, true)
    const limits = { ...config, answerBudget: 2 * reserve + 51 }
    const run = (id: string) => answerQuestion(db, limits, 'bob', question, id)
    await expect(run('bad-ref')).rejects.toMatchObject({ status: 502 })
    await expect(run('timeout')).rejects.toMatchObject({ status: 502 })
    expect((await run('no-count')).reused).toBe(false)
    expect(await recentRuns(db, 'official')).toMatchObject([
      { runStatus: 'succeeded', billing: 'uncertain', amount: reserve, totalTokens: null },
      { runStatus: 'failed', billing: 'uncertain', amount: reserve, failureCode: 'timeout' },
      { runStatus: 'discarded', billing: 'charged', amount: 51, totalTokens: 51 },
    ])
    expect(await answersReady(db, limits)).toBe(false)
    expect((await run('cache')).reused).toBe(true)
    await expect(
      answerQuestion(db, limits, 'bob', { ...question, questionId: 'q-art' }),
    ).rejects.toMatchObject({ status: 429 })
    expect(remote).toHaveBeenCalledTimes(3)
  } finally {
    await db.close()
  }
})

it('keeps a late count after interruption, records over-reservation in full and never double-settles', async () => {
  const db = await openTestStore()
  try {
    const limits = { ...config, budget: reserve, answerBudget: reserve }
    const id = await db.tx((t) => reserveOfficial(t, limits, 'event', 'answer'))
    await db.rows(
      "UPDATE usage_ledger SET run_status='running',created_at=now()-interval '4 minutes' WHERE id=$1",
      [id],
    )
    await expireInterruptedRuns(db)
    expect(await recentRuns(db, 'official')).toMatchObject([
      { runStatus: 'failed', billing: 'uncertain', amount: reserve },
    ])
    await settle(db, id!, 'answer', 0)
    await settle(db, id!, 'answer', undefined, { total: reserve + 1 })
    await settle(db, id!, 'answer', undefined, { total: 2 })
    expect(await recentRuns(db, 'official')).toMatchObject([
      { runStatus: 'failed', failureCode: 'interrupted', billing: 'charged', amount: reserve + 1 },
    ])
    expect(await db.tx((t) => reserveOfficial(t, limits, 'new', 'maintenance'))).toBeNull()
  } finally {
    await db.close()
  }
})

it('releases unsent token requests and never contacts a provider for demo work', async () => {
  const db = await openTestStore()
  const remote = vi.fn()
  vi.stubGlobal('fetch', remote)
  try {
    await seed(db, true)
    const plan = await db.tx((t) =>
      prepareAnswer(t, config, {
        owner: 'bob',
        event: 'oversize',
        question: 'q'.repeat(15000),
        sources: { items: [], practices: [] },
        excerpts: [],
        demoReply: () => '',
      }),
    )
    await expect(plan.run(db, vi.fn())).rejects.toMatchObject({ status: 400 })
    await answerQuestion(db, { ...config, demo: true, publicKey: '' }, 'bob', question)
    expect(remote).not.toHaveBeenCalled()
    expect(await recentRuns(db, 'official')).toMatchObject([
      { provider: 'demo', billing: 'charged', amount: 0, reserved: 0, totalTokens: 0 },
      {
        provider: 'deepseek',
        billing: 'charged',
        amount: 0,
        reserved: reserve,
        totalTokens: 0,
        failureCode: 'unsent',
      },
    ])
  } finally {
    await db.close()
  }
})

it('reports the selected unit and mixed history to admins while personal spending stays in USD', async () => {
  const db = await openTestStore()
  const server = await buildApp(db, { ...browserConfig, ...config })
  try {
    await server.jobs.drain()
    const { owner, request } = await browserSession(db, server)
    await db.rows("UPDATE users SET role='admin' WHERE id=$1", [owner])
    const remote = vi.fn().mockResolvedValueOnce(reply(0.004))
    vi.stubGlobal('fetch', remote)
    const { id } = await request('/connections', connection)
    await request('/ask', { message: 'Try again?', connectionId: id })
    const old = await db.tx((t) =>
      reserveOfficial(t, { ...config, budgetUnit: 'usd', budget: 1 }, 'past', 'maintenance'),
    )
    await settle(db, old!, 'maintenance', 0.005, { total: 9900 })
    const active = await db.tx((t) => reserveOfficial(t, config, 'active', 'answer'))
    await db.rows("UPDATE usage_ledger SET run_status='succeeded' WHERE payer='official'")
    await settle(db, active!, 'answer', undefined, { total: 120 })
    expect(await request('/admin')).toMatchObject({
      budgetUnit: 'tokens',
      reservation: reserve,
      budget: 4 * reserve,
      spent: 120,
      answerSpent: 120,
      answerBudget: 2 * reserve,
      runs: [
        { unit: 'tokens', amount: 120 },
        { unit: 'usd', amount: 0.005, totalTokens: 9900 },
      ],
    })
    expect((await request('/state')).connections).toMatchObject([{ spent: 0.004 }])
    expect((await request('/model-runs')).runs).toMatchObject([
      { purpose: 'interactive', amount: 0.004 },
    ])
    expect(await spent(db)).toBe(0.005)
  } finally {
    await closeTestApps(db, server.app)
  }
})
