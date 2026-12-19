import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { answerQuestion, withdrawAnswer } from '../apps/server/public-answers.ts'
import { recentRuns } from '../apps/server/execution.ts'
import { seed } from '../apps/server/seed.ts'
import type { Store } from '../packages/database/index.ts'
import { openTestStore } from './store.ts'

let db: Store
const config = { demo: false, budget: 1, answerBudget: 0.5, publicKey: 'fixture-only' }
const question = { questionId: 'q-night', version: 1, confirmed: true } as const
const generate = (key: string) => answerQuestion(db, config, 'bob', question, key)
const reply = (answer: string) =>
  Response.json({
    choices: [{ message: { content: JSON.stringify({ answer }) }, finish_reason: 'stop' }],
    usage: { cost: 0.002 },
  })

beforeEach(async () => {
  db = await openTestStore()
  await seed(db, true)
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await db?.close()
})

it('records each paid attempt once, even when output is discarded, and never charges for reuse', async () => {
  const mock = vi
    .fn()
    .mockResolvedValueOnce(reply('invalid citation [99]'))
    .mockImplementationOnce(async () => {
      const claim = await db.one("SELECT id FROM public_answers WHERE status='running'")
      await withdrawAnswer(db, claim!.id, 'bob', false)
      return reply('withdrawn answer [1]')
    })
    .mockResolvedValueOnce(reply('verified answer [2]'))
  vi.stubGlobal('fetch', mock)

  await expect(generate('invalid')).rejects.toMatchObject({ status: 502 })
  await expect(generate('cancel')).rejects.toMatchObject({ status: 409 })
  const first = await generate('publish')
  expect(first.reused).toBe(false)
  for (const key of ['publish', 'another-key']) {
    expect(await generate(key)).toEqual({ ...first, reused: true })
  }
  expect(mock).toHaveBeenCalledTimes(3)
  const rows = await db.rows(
    `SELECT a.status,a.body,l.run_status,l.failure_code,l.amount::float8,l.status AS billing
     FROM public_answers a JOIN usage_ledger l ON l.event=a.id
     WHERE l.purpose='answer' AND l.payer='official' ORDER BY a.status`,
  )
  expect(rows).toEqual([
    {
      status: 'failed',
      body: null,
      run_status: 'discarded',
      failure_code: 'invalid_output',
      amount: 0.002,
      billing: 'charged',
    },
    {
      status: 'published',
      body: 'verified answer [2]',
      run_status: 'succeeded',
      failure_code: null,
      amount: 0.002,
      billing: 'charged',
    },
    {
      status: 'withdrawn',
      body: null,
      run_status: 'discarded',
      failure_code: 'stale',
      amount: 0.002,
      billing: 'charged',
    },
  ])
  const runs = await recentRuns(db, 'official')
  expect(runs).toHaveLength(3)
  expect(JSON.stringify(runs)).not.toMatch(
    /fixture-only|invalid citation|withdrawn answer|verified answer|q-night/,
  )
})

it('rolls back a failed publication, preserves its charge, and releases the claim for a fresh request', async () => {
  // Fail after UPDATE but before the publish transaction commits.
  await db.rows(
    "ALTER TABLE audit ADD CONSTRAINT block_publication CHECK (action <> 'public-answer')",
  )
  const mock = vi.fn().mockImplementation(() => reply('valid citation [2]'))
  vi.stubGlobal('fetch', mock)
  await expect(generate('failure')).rejects.toMatchObject({ code: '23514' })
  expect(await db.rows('SELECT status,body FROM public_answers')).toEqual([
    { status: 'failed', body: null },
  ])
  expect(await db.rows('SELECT * FROM visible_answers')).toHaveLength(0)
  expect(await recentRuns(db, 'official')).toMatchObject([
    {
      purpose: 'answer',
      amount: 0.002,
      billing: 'charged',
      runStatus: 'failed',
      failureCode: 'write',
    },
  ])
  await db.rows('ALTER TABLE audit DROP CONSTRAINT block_publication')
  await expect(generate('failure')).rejects.toMatchObject({ status: 409 })
  expect((await generate('retry')).reused).toBe(false)
  expect(mock).toHaveBeenCalledTimes(2)
})
