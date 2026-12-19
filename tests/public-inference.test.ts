import { afterEach, expect, it, vi } from 'vitest'
import { publicInference } from '../apps/server/public-inference.ts'
import { answerQuestion } from '../apps/server/public-answers.ts'
import { scheduler } from '../apps/server/queue.ts'
import { recentRuns } from '../apps/server/execution.ts'
import { answersReady, spent } from '../apps/server/budget.ts'
import { seed } from '../apps/server/seed.ts'
import { openTestStore } from './store.ts'
import { ask } from '../packages/agents/index.ts'
import { openRouter } from '../packages/agents/providers.ts'

const env = {
  PUBLIC_LLM_BASE_URL: 'https://inference.example.org',
  PUBLIC_LLM_MODEL: 'deepseek-v4.1-flash',
  PUBLIC_LLM_API_KEY: 'fixture-dedicated-key',
  OPENROUTER_API_KEY: 'fixture-legacy-key',
}
const question = { questionId: 'q-night', version: 1, confirmed: true } as const
const config = { demo: false, ...publicInference(env, false), budget: 0.02, answerBudget: 0.01 }
afterEach(() => vi.unstubAllGlobals())

it('selects exactly one public gateway without borrowing another key or enabling demo inference', () => {
  for (const suffix of ['', '/', '/v1', '/v1/']) {
    const c = publicInference(
      { ...env, PUBLIC_LLM_BASE_URL: env.PUBLIC_LLM_BASE_URL + suffix },
      false,
    )
    expect(c.publicKey).toBe(env.PUBLIC_LLM_API_KEY)
    expect(c.publicProvider).toMatchObject({
      id: 'deepseek',
      models: [env.PUBLIC_LLM_MODEL],
      endpoint: env.PUBLIC_LLM_BASE_URL + '/v1/chat/completions',
    })
  }
  expect(publicInference(env, true)).toEqual({ publicKey: '' })
  expect(publicInference({ ...env, PUBLIC_LLM_API_KEY: '' }, false).publicKey).toBe('')
  expect(publicInference({ OPENROUTER_API_KEY: env.OPENROUTER_API_KEY }, false)).toEqual({
    publicKey: env.OPENROUTER_API_KEY,
  })
  expect(publicInference({}, false)).toEqual({ publicKey: '' })
  for (const bad of [
    '',
    'http://inference.example.org',
    'https://user:password@inference.example.org',
    'https://inference.example.org/?key=no',
    'https://inference.example.org/v1/chat/completions',
  ]) {
    expect(() => publicInference({ ...env, PUBLIC_LLM_BASE_URL: bad }, false)).toThrow(
      /PUBLIC_LLM|configuration/,
    )
  }
  expect(() => publicInference({ ...env, PUBLIC_LLM_MODEL: '' }, false)).toThrow(/PUBLIC_LLM/)
})

it('uses one dedicated connection for public answers and maintenance, and keeps personal routing isolated', async () => {
  const db = await openTestStore()
  const reply = (data: object, cost?: number) =>
    Response.json({
      usage: { total_tokens: 128, cost },
      choices: [{ message: { content: JSON.stringify(data) }, finish_reason: 'stop' }],
    })
  const remote = vi
    .fn()
    .mockResolvedValueOnce(reply({ answer: 'The conditions matter [1].' }))
    .mockResolvedValueOnce(
      reply(
        {
          title: 'Compare',
          body: 'Verify with a fixed camera',
          boards: [],
          kind: 'method',
          conditions: 'LED',
          question: '',
          warning: '',
        },
        0.002,
      ),
    )
    .mockResolvedValueOnce(reply({ answer: 'Personal reply', draft: '', needsReview: true }, 0.001))
  vi.stubGlobal('fetch', remote)
  try {
    await seed(db, true)
    expect(await answersReady(db, config)).toBe(true)
    await answerQuestion(db, config, 'bob', question)
    expect(await answersReady(db, config)).toBe(false)
    expect((await answerQuestion(db, config, 'bob', question)).reused).toBe(true)
    await db.rows("INSERT INTO events(id,item,kind) VALUES('review','k-night','comment')")
    const jobs = scheduler(db, config)
    jobs.kick()
    await jobs.drain()
    await jobs.stop()
    expect(await db.one("SELECT status FROM events WHERE id='review'")).toEqual({ status: 'done' })
    expect(remote).toHaveBeenCalledTimes(2)
    for (const [endpoint, options] of remote.mock.calls) {
      expect(endpoint).toBe(env.PUBLIC_LLM_BASE_URL + '/v1/chat/completions')
      expect(options.headers.Authorization).toBe('Bearer ' + env.PUBLIC_LLM_API_KEY)
      expect(options.headers).not.toHaveProperty('X-OpenRouter-Title')
      expect(options.redirect).toBe('error')
      const body = JSON.parse(options.body)
      expect(body).toMatchObject({
        model: env.PUBLIC_LLM_MODEL,
        thinking: { type: 'disabled' },
        response_format: { type: 'json_schema' },
      })
      expect(body.max_tokens).toBeGreaterThan(900)
      expect(body).not.toHaveProperty('provider')
      expect(options.body).not.toContain(env.PUBLIC_LLM_API_KEY)
    }
    const runs = await recentRuns(db, 'official')
    expect(runs).toMatchObject([
      {
        provider: 'deepseek',
        model: env.PUBLIC_LLM_MODEL,
        purpose: 'maintenance',
        runStatus: 'succeeded',
        billing: 'charged',
        amount: 0.002,
      },
      {
        provider: 'deepseek',
        model: env.PUBLIC_LLM_MODEL,
        purpose: 'answer',
        runStatus: 'succeeded',
        billing: 'uncertain',
        amount: 0.01,
      },
    ])
    expect(await spent(db)).toBe(0.012)
    expect(JSON.stringify(runs)).not.toMatch(/fixture-|inference\.example/)
    await ask({ key: 'fixture-personal', demo: false, sources: [], message: 'Test the lighting.' })
    const [endpoint, opts] = remote.mock.calls[2]
    expect(endpoint).toBe(openRouter.endpoint)
    expect(opts.headers.Authorization).toBe('Bearer fixture-personal')
    expect(JSON.parse(opts.body)).not.toHaveProperty('thinking')
  } finally {
    await db.close()
  }
})

it('does not fall back to OpenRouter when DeepSeek is unavailable or disconnected', async () => {
  const db = await openTestStore()
  const remote = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ error: 'provider outage' }, { status: 503 }))
  vi.stubGlobal('fetch', remote)
  try {
    await seed(db, true)
    const disconnected = {
      ...config,
      ...publicInference({ ...env, PUBLIC_LLM_API_KEY: '' }, false),
    }
    expect(await answersReady(db, disconnected)).toBe(false)
    await expect(answerQuestion(db, disconnected, 'bob', question)).rejects.toMatchObject({
      status: 429,
    })
    expect(remote).not.toHaveBeenCalled()
    await expect(answerQuestion(db, config, 'bob', question)).rejects.toMatchObject({ status: 502 })
    expect(remote).toHaveBeenCalledTimes(1)
    expect(remote.mock.calls[0][0]).toBe(env.PUBLIC_LLM_BASE_URL + '/v1/chat/completions')
    expect(await recentRuns(db, 'official')).toMatchObject([
      { provider: 'deepseek', billing: 'uncertain', runStatus: 'failed' },
    ])
  } finally {
    await db.close()
  }
})
