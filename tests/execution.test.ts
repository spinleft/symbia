import { beforeAll, afterEach, afterAll, expect, it, vi } from 'vitest'
import type { Store } from '../packages/database/index.ts'
import { buildApp } from '../apps/server/server.ts'
import { expireInterruptedRuns, preparePersonal } from '../apps/server/execution.ts'
import { modelConnections } from '../apps/server/connections.ts'
import { openTestStore, closeTestApps } from './store.ts'
import {
  browserSession,
  config,
  connection,
  key,
  message,
  pauseProvider,
  reply,
} from './model-fixture.ts'

let db: Store
let server: Awaited<ReturnType<typeof buildApp>>
beforeAll(async () => {
  db = await openTestStore()
  server = await buildApp(db, config)
  await server.jobs.drain()
})
afterAll(() => closeTestApps(db, server?.app))
afterEach(() => vi.unstubAllGlobals())

async function start() {
  const session = await browserSession(db, server)
  const { id } = await session.request('/connections', { ...connection, monthlyLimit: 1 })
  const pending = pauseProvider()
  const remote = vi.fn().mockReturnValueOnce(pending.promise)
  vi.stubGlobal('fetch', remote)
  const wait = () => vi.waitFor(() => expect(remote).toHaveBeenCalledOnce())
  return {
    ...session,
    data: { connectionId: id, message },
    remote,
    wait,
    complete: pending.resolve,
  }
}

it('projects billing and execution separately for the current browser account only', async () => {
  const { owner, request, data, wait, complete } = await start()
  const other = await browserSession(db, server)
  const headers = { 'idempotency-key': 'night-photo-retry' }
  const run = request('/ask', data, 200, headers)
  await wait()
  const pending = await request('/model-runs')
  expect(pending.runs).toMatchObject([
    {
      purpose: 'interactive',
      runStatus: 'running',
      billing: 'reserved',
      connectionId: data.connectionId,
      amount: 0.02,
      reserved: 0.02,
      provider: 'example',
      model: 'example-small',
      finishedAt: null,
      durationMs: null,
    },
  ])
  complete(reply(0.003, 'private-response'))
  await run
  await request('/ask', data, 409, headers)
  const { runs } = await request('/model-runs')
  expect(runs).toHaveLength(1)
  expect(runs[0]).toMatchObject({
    id: pending.runs[0].id,
    runStatus: 'succeeded',
    billing: 'charged',
    amount: 0.003,
    failureCode: null,
    finishedAt: expect.any(String),
    durationMs: expect.any(Number),
  })
  expect(Object.keys(runs[0]).sort()).toEqual(
    [
      'id',
      'purpose',
      'provider',
      'model',
      'connectionId',
      'runStatus',
      'billing',
      'amount',
      'reserved',
      'failureCode',
      'createdAt',
      'finishedAt',
      'durationMs',
    ].sort(),
  )
  for (const text of [owner, message, 'private-response', key, headers['idempotency-key']])
    expect(JSON.stringify(runs)).not.toContain(text)
  expect((await other.request('/model-runs?owner=' + owner)).runs).toEqual([])
  await other.request('/admin', undefined, 403)
  await db.rows("UPDATE users SET role='admin' WHERE id=$1", [other.owner])
  expect((await other.request('/admin')).runs).toEqual([])
  const { token } = await request('/tokens', { name: 'local', scopes: ['read', 'write', 'tasks'] })
  await request('/model-runs', undefined, 403, { authorization: 'Bearer ' + token })
  await request('/ask', data, 403, { authorization: 'Bearer ' + token })
  expect((await server.app.inject({ url: '/api/v1/model-runs' })).statusCode).toBe(401)
  expect((await request('/openapi.json')).paths['/model-runs'].get).toBeTruthy()
})

it.each(['mode', 'consent', 'agent', 'account'])(
  'rechecks %s before accepting an in-flight response',
  async (change) => {
    const { owner, request, data, wait, complete } = await start()
    const consent = { questions: true, outcomes: false }
    await request('/consent', consent)
    const run = request(
      '/ask',
      { ...data, message: 'How can I reduce banding at night?' },
      change === 'agent' || change === 'account' ? 403 : 409,
    )
    await wait()
    if (change === 'mode') {
      await request('/experiences/mode', { mode: 'off' })
      await request('/experiences/mode', { mode: 'manual' })
      await request('/consent', consent)
    } else if (change === 'consent') {
      await request('/consent', { questions: false, outcomes: false })
      await request('/consent', consent)
    } else if (change === 'agent') {
      await db.rows('UPDATE agents SET enabled=false WHERE owner=$1', [owner])
    } else {
      await db.rows('UPDATE users SET banned=true WHERE id=$1', [owner])
    }
    complete(
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                answer: 'late output',
                draft: 'Which shutter setting reduces stripes?',
                needsReview: false,
              }),
            },
          },
        ],
        usage: { cost: 0.003 },
      }),
    )
    expect(JSON.stringify(await run)).not.toContain('late output')
    expect(await db.rows('SELECT id FROM items WHERE author=$1', [owner])).toEqual([])
    expect(
      await db.rows('SELECT status,amount::float8,run_status FROM usage_ledger WHERE payer=$1', [
        owner,
      ]),
    ).toEqual([{ status: 'charged', amount: 0.003, run_status: 'discarded' }])
  },
)

it('rejects a late draft after release and reclaim and excludes the caller chat from volunteer prompts', async () => {
  const { request, data, wait, complete, remote } = await start()
  const task = (await request('/tasks')).tasks.find(
    (x: { itemId: string }) => x.itemId === 'example-method',
  )
  const path = '/tasks/' + task.id
  const input = {
    ...data,
    taskId: task.id,
    history: [{ role: 'user', content: 'private-history' }],
  }
  await request('/ask', input, 403)
  await request(path + '/claim', {})
  const run = request('/ask', input, 409)
  await wait()
  const prompt = JSON.parse(JSON.parse(remote.mock.calls[0][1].body).messages[1].content)
  expect(prompt).toMatchObject({ task: task.title, message: task.title, history: [] })
  expect(JSON.stringify(prompt)).not.toContain(message)
  await request(path + '/release', {})
  await request(path + '/claim', {})
  complete(reply(0.002, 'obsolete'))
  expect(JSON.stringify(await run)).not.toContain('obsolete')
  remote.mockResolvedValueOnce(reply(0.003))
  expect(await request('/ask', input)).toMatchObject({
    sharedId: null,
    draft: '',
    experienceSaved: false,
  })
  expect((await request('/model-runs')).runs).toMatchObject([
    { purpose: 'volunteer', runStatus: 'succeeded', amount: 0.003 },
    { purpose: 'volunteer', runStatus: 'discarded', amount: 0.002, failureCode: 'stale' },
  ])
  await request(path + '/release', {})
})

it('rejects outdated private recall when the selected experience is edited during generation', async () => {
  const { request, data, wait, complete, remote } = await start()
  const note = { title: 'Tripod', summary: 'Trial with slower shutter', outcome: 'success' }
  await request('/experiences', note)
  const [entry] = (await request('/experiences/search', { query: 'Tripod' })).experiences
  const run = request('/ask', { ...data, message: 'Tripod', useExperiences: true }, 409)
  await wait()
  const payload = remote.mock.calls[0][1].body
  expect(payload).toContain(note.summary)
  expect(payload).not.toContain(entry.id)
  await request('/experiences/' + entry.id + '/edit', {
    ...note,
    summary: 'Corrected after a second trial',
  })
  complete(reply(0.003, 'stale recall'))
  expect(JSON.stringify(await run)).not.toContain('stale recall')
  expect((await request('/model-runs')).runs).toMatchObject([
    { runStatus: 'discarded', amount: 0.003 },
  ])
})

it('keeps a charge for malformed output and the reservation for an unknown timeout', async () => {
  const { data, request, complete, remote } = await start()
  complete(
    Response.json({
      choices: [{ message: { content: 'invalid secret detail' } }],
      usage: { cost: 0.006 },
    }),
  )
  const failed = await request('/ask', data, 502)
  expect(JSON.stringify(failed)).not.toContain('invalid secret detail')
  remote.mockRejectedValueOnce(new DOMException('private detail', 'TimeoutError'))
  await request('/ask', data, 502)
  expect((await request('/model-runs')).runs).toMatchObject([
    { runStatus: 'failed', failureCode: 'timeout', billing: 'uncertain', amount: 0.02 },
    { runStatus: 'failed', failureCode: 'invalid_response', billing: 'charged', amount: 0.006 },
  ])
  expect(remote).toHaveBeenCalledTimes(2)
})

it('consumes a prepared invocation once and settles locally rejected input at zero', async () => {
  const { owner, data, remote, request } = await start()
  const connections = modelConnections(
    db,
    Buffer.from(config.encryptionKey, 'base64'),
    false,
    config.modelProviders,
  )
  const { execution } = await db.tx((t) =>
    preparePersonal(t, {
      member: {
        user: { id: owner, name: owner, banned: false, role: 'member', avatar: null },
        scopes: null,
      },
      connections,
      connectionId: data.connectionId,
      noteIds: [],
      sources: { items: [], practices: [] },
      allowCapture: false,
      input: {
        message,
        sources: [],
        practices: [
          {
            source: 'x'.repeat(100000),
            links: [],
            entry: { title: 'Title', conditions: '', summary: 'Test', outcome: 'partial' },
          },
        ],
      },
    }),
  )
  const apply = vi.fn()
  await expect(execution.run(db, apply)).rejects.toMatchObject({ status: 400 })
  await expect(execution.run(db, apply)).rejects.toMatchObject({ status: 409 })
  expect(remote).not.toHaveBeenCalled()
  expect(apply).not.toHaveBeenCalled()
  expect((await request('/model-runs')).runs).toMatchObject([
    { runStatus: 'failed', failureCode: 'unsent', billing: 'charged', amount: 0 },
  ])
})

it('recovers interrupted runs without freeing reservations or adopting late output', async () => {
  const { owner, request, data, wait, complete } = await start()
  const run = request('/ask', data, 409)
  await wait()
  await expireInterruptedRuns(db)
  expect((await request('/model-runs')).runs[0].runStatus).toBe('running')
  await db.rows(`UPDATE usage_ledger SET created_at=now()-interval '4 minutes' WHERE payer=$1`, [
    owner,
  ])
  await db.rows(
    `INSERT INTO usage_ledger(id,payer,connection_id,amount,reserved,status,purpose,run_status,created_at)
   VALUES('paid-before-exit',$1,$2,0.008,0.02,'charged','interactive','running',now()-interval '5 minutes')`,
    [owner, data.connectionId],
  )
  await expireInterruptedRuns(db)
  await expireInterruptedRuns(db)
  expect((await request('/model-runs')).runs).toMatchObject([
    { runStatus: 'failed', failureCode: 'interrupted', billing: 'uncertain', amount: 0.02 },
    { runStatus: 'failed', failureCode: 'interrupted', billing: 'charged', amount: 0.008 },
  ])
  complete(reply(0.004, 'late reply'))
  expect(JSON.stringify(await run)).not.toContain('late reply')
  expect((await request('/model-runs')).runs[0]).toMatchObject({
    runStatus: 'failed',
    failureCode: 'interrupted',
    billing: 'charged',
    amount: 0.004,
  })
})
