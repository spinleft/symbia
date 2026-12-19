import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { scheduler } from '../apps/server/queue.ts'
import { publishPractice, withdrawPractice } from '../apps/server/practices.ts'
import { seed } from '../apps/server/seed.ts'
import type { Store } from '../packages/database/index.ts'
import { create, revise } from '../packages/domain/index.ts'
import { item } from '../packages/protocol/index.ts'
import { openTestStore } from './store.ts'

let db: Store
beforeAll(async () => {
  db = await openTestStore()
  await seed(db, false)
})
afterEach(() => vi.unstubAllGlobals())
afterAll(() => db?.close())

async function post() {
  await db.rows('UPDATE agents SET enabled=true WHERE owner IS NULL')
  const entry = await db.tx((t) =>
    create(
      t,
      'symbia',
      item.parse({
        type: 'post',
        title: 'Compare two conditions',
        body: 'Repeat with a fixed camera.',
        boards: ['photo'],
        analyze: true,
      }),
    ),
  )
  return entry.id as string
}

async function run(id: string, duringCall: () => Promise<void>) {
  const remote = vi.fn(async (_url: string, _options: RequestInit) => {
    // This must be possible on the same store while inference is in flight.
    await duringCall()
    const content = JSON.stringify({
      title: 'A test method',
      body: 'Review this suggestion',
      conditions: 'Fixed camera',
      kind: 'method',
      boards: ['tech'],
      warning: 'Check the result',
      question: 'Does this transfer to other cameras?',
    })
    return Response.json({ choices: [{ message: { content } }], usage: { cost: 0.003 } })
  })
  vi.stubGlobal('fetch', remote)
  const service = scheduler(db, { publicKey: 'fixture-only', demo: false, budget: 1 })
  service.kick()
  await service.drain()
  expect(remote).toHaveBeenCalledOnce()
  const runs = await db.rows(
    `SELECT e.status AS event_status,e.attempts,l.run_status,l.failure_code,
            l.amount::float8 AS charge,l.status AS billing,l.provider,l.purpose,l.finished_at
       FROM usage_ledger l JOIN events e ON e.id=l.event WHERE e.item=$1`,
    [id],
  )
  expect(runs).toHaveLength(1)
  expect(runs[0]).toMatchObject({
    attempts: 1,
    charge: 0.003,
    billing: 'charged',
    provider: 'openrouter',
    purpose: 'maintenance',
    finished_at: expect.anything(),
  })
  return { ...runs[0], input: String(remote.mock.calls[0][1].body) }
}

it.each(['version', 'post withdrawn', 'opt-out', 'practice withdrawn', 'roles replaced'])(
  'discards billed maintenance work after %s without retrying it',
  async (change) => {
    const id = await post()
    const practice = await db.tx((t) =>
      publishPractice(t, 'symbia', {
        boards: ['photo'],
        confirmed: true,
        entry: {
          title: 'Report',
          conditions: 'LED',
          summary: 'practice-marker',
          outcome: 'partial',
        },
        itemIds: [id],
      }),
    )
    if (change === 'roles replaced')
      await db.rows("UPDATE agents SET enabled=(id='reviewer') WHERE owner IS NULL")
    const runInfo = await run(id, async () => {
      if (change === 'roles replaced')
        await db.rows("UPDATE agents SET enabled=(id='curator') WHERE owner IS NULL")
      else if (change === 'opt-out')
        await db.rows('UPDATE items SET analyze_post=false WHERE id=$1', [id])
      else if (change === 'practice withdrawn')
        await db.tx((t) => withdrawPractice(t, 'symbia', false, practice.id))
      else
        await db.tx((t) =>
          revise(
            t,
            id,
            'symbia',
            { status: change === 'version' ? 'published' : 'withdrawn', reason: change },
            false,
          ),
        )
    })
    expect(runInfo.input).toContain('practice-marker')
    expect(runInfo).toMatchObject({ event_status: 'cancelled', run_status: 'discarded' })
    expect(await db.rows('SELECT id FROM items WHERE source_id=$1', [id])).toEqual([])
    expect(await db.rows('SELECT id FROM reports WHERE item=$1', [id])).toEqual([])
    expect(await db.rows('SELECT board FROM placements WHERE item=$1', [id])).toEqual([
      { board: 'photo' },
    ])
  },
)

it('applies only roles enabled at both claim and completion', async () => {
  const id = await post()
  await db.rows("UPDATE agents SET enabled=(id IN ('curator','connector')) WHERE owner IS NULL")
  const runInfo = await run(id, async () => {
    await db.rows("UPDATE agents SET enabled=(id!='curator') WHERE owner IS NULL")
  })
  expect(runInfo).toMatchObject({ event_status: 'done', run_status: 'succeeded' })
  expect(await db.rows('SELECT id FROM items WHERE source_id=$1', [id])).toEqual([])
  expect(await db.rows('SELECT id FROM reports WHERE item=$1', [id])).toEqual([])
  expect(await db.rows('SELECT board FROM placements WHERE item=$1 ORDER BY board', [id])).toEqual([
    { board: 'photo' },
    { board: 'tech' },
  ])
})

it('rolls back a failed maintenance write and records its retry separately', async () => {
  const id = await post()
  // Reject the moderator's write after the connector has already acted.
  await db.rows(
    "ALTER TABLE reports ADD CONSTRAINT reject_report CHECK (reason <> 'Check the result') NOT VALID",
  )
  try {
    const failed = await run(id, async () => {})
    expect(failed).toMatchObject({
      event_status: 'pending',
      run_status: 'failed',
      failure_code: 'write',
    })
    expect(await db.rows('SELECT board FROM placements WHERE item=$1', [id])).toEqual([
      { board: 'photo' },
    ])
  } finally {
    await db.rows('ALTER TABLE reports DROP CONSTRAINT reject_report')
  }
  await db.rows('UPDATE events SET run_at=now() WHERE item=$1', [id])
  const retry = scheduler(db, { publicKey: 'fixture-only', demo: false, budget: 1 })
  retry.kick()
  await retry.drain()
  expect(await db.rows('SELECT status,attempts FROM events WHERE item=$1', [id])).toEqual([
    { status: 'done', attempts: 2 },
  ])
  expect(
    await db.rows(
      `SELECT l.run_status,l.amount::float8 AS charge FROM usage_ledger l
       JOIN events e ON e.id=l.event WHERE e.item=$1 ORDER BY l.run_status`,
      [id],
    ),
  ).toEqual([
    { run_status: 'failed', charge: 0.003 },
    { run_status: 'succeeded', charge: 0.003 },
  ])
  expect(await db.rows('SELECT id FROM reports WHERE item=$1', [id])).toHaveLength(1)
})
