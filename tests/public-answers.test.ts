import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Store } from '../packages/database/index.ts'
import { closeTestApps, openTestStore } from './store.ts'
import { buildApp } from '../apps/server/server.ts'
import { answerQuestion } from '../apps/server/public-answers.ts'
import { spent } from '../apps/server/budget.ts'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createSymbiaMcp } from '../apps/mcp/index.ts'

let db: Store
let server: Awaited<ReturnType<typeof buildApp>>
let alice: string, bob: string, url: string
const night = { questionId: 'q-night', version: 1, confirmed: true } as const
const paid = { demo: false, budget: 1, answerBudget: 0.5, publicKey: 'fixture-only' }
beforeEach(async () => {
  db = await openTestStore()
  server = await buildApp(db, {
    ...paid,
    demo: true,
    origin: 'http://localhost:3000',
    githubId: '',
    githubSecret: '',
    encryptionKey: '',
    adminGithubId: '',
  })
  url = await server.app.listen({ host: '127.0.0.1', port: 0 })
  async function login(userId: string) {
    const reply = await server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/demo',
      payload: { userId },
    })
    return reply.headers['set-cookie']!.toString().split(';')[0]
  }
  alice = await login('alice')
  bob = await login('bob')
})
afterEach(() => closeTestApps(db, server?.app))
afterEach(() => vi.unstubAllGlobals())

async function request(path: string, cookie = '', body?: object, status = 200, key = '') {
  const response = await server.app.inject({
    url: '/api/v1' + path,
    method: body ? 'POST' : 'GET',
    payload: body,
    headers: { cookie, ...(key ? { 'idempotency-key': key } : {}) },
  })
  expect(response.statusCode, response.body).toBe(status)
  return response.json()
}
function reply(answer: string, cost = 0.002) {
  return Response.json({
    choices: [{ message: { content: JSON.stringify({ answer }) }, finish_reason: 'stop' }],
    usage: { cost },
  })
}

it('accepts only a reviewed public question and never imports a private chat or authorizes bearer spending', async () => {
  await request('/public-answers', '', night, 401)
  for (const extra of [
    { history: [] },
    { useExperiences: true },
    { model: 'private' },
    { message: 'secret' },
    { confirmed: false },
  ])
    await request('/public-answers', bob, { ...night, ...extra }, 400)
  await request('/public-answers', bob, { ...night, version: 2 }, 409)
  await request('/public-answers', bob, { ...night, questionId: 'k-night' }, 400)
  const { token } = await request('/tokens', alice, { name: 'test', scopes: ['read', 'write'] })
  const rejected = await server.app.inject({
    method: 'POST',
    url: '/api/v1/public-answers',
    payload: night,
    headers: { cookie: alice, authorization: 'Bearer ' + token },
  })
  expect(rejected.statusCode).toBe(403)
  const q = {
    title: '不同曝光时间的地铁夜景对照',
    body: '如何安排两组对照？',
    boards: ['photo'],
    confirmed: true,
  }
  await request('/public-questions', bob, { ...q, body: 'api_key=private-key' }, 422)
  const { item } = await request('/public-questions', bob, q, 200, 'question')
  expect(item).toMatchObject({ author: 'bob', title: q.title, version: 1 })
  expect((await request('/public-questions', bob, q, 200, 'question')).item.id).toBe(item.id)
  await request('/public-questions', bob, { ...q, body: 'Changed' }, 409, 'question')
  await request('/public-questions', alice, q, 409)
  expect(await db.rows('SELECT * FROM events WHERE item=$1', [item.id])).toHaveLength(0)
  expect(await db.rows('SELECT * FROM public_answers')).toHaveLength(0)
  expect((await request('/openapi.json')).paths['/public-answers/{id}'].get).toBeTruthy()
})

it('publishes the night answer once, shares its sources with another member and MCP, then withdraws it', async () => {
  const { answer, reused } = await request('/public-answers', bob, night, 200, 'night')
  expect(reused).toBe(false)
  expect(answer).toMatchObject({ questionId: 'q-night', version: 1, requestedBy: 'bob' })
  expect(answer.sources[1]).toMatchObject({ id: 'k-night', type: 'knowledge', version: 1 })
  expect(answer.sources.map((s: any) => s.type)).toEqual([
    'question',
    'knowledge',
    'practice',
    'practice',
  ])
  expect(answer.answer).toContain('1/500 秒调至 1/50 秒')
  expect(answer.answer).toContain('横纹变浅')
  expect(answer.answer).toContain('仍有明显条纹')
  expect(answer.sources.map((s: any) => s.outcome)).toEqual(
    expect.arrayContaining(['partial', 'failure']),
  )
  expect((await request('/public-answers', alice, night)).reused).toBe(true)
  expect((await request('/public-answers', bob, night, 200, 'night')).answer).toEqual(answer)
  expect((await request('/public-answers/' + answer.id)).answer).toEqual(answer)
  expect((await request('/items/q-night', alice)).answers).toEqual([answer])
  expect(await db.rows("SELECT * FROM usage_ledger WHERE purpose='answer'")).toHaveLength(1)
  const query = '/search?q=' + encodeURIComponent('不能直接确定成因')
  expect((await request(query)).items).toContainEqual(expect.objectContaining({ id: 'q-night' }))
  const mcp = createSymbiaMcp({ url })
  const client = new Client({ name: 'reader', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await mcp.connect(b)
  await client.connect(a)
  try {
    const result = await client.callTool({
      name: 'get_knowledge',
      arguments: { itemId: 'q-night' },
    })
    expect(result.structuredContent).toMatchObject({ answers: [answer] })
  } finally {
    await client.close()
    await mcp.close()
  }
  const path = '/public-answers/' + answer.id
  const carol = await server.app.inject({
    method: 'POST',
    url: '/api/v1/auth/demo',
    payload: { userId: 'carol' },
  })
  await request(path + '/withdraw', carol.headers['set-cookie']!.toString().split(';')[0], {}, 404)
  await request(path + '/withdraw', bob, {})
  await request(path, '', undefined, 404)
  await request('/public-answers', bob, night, 409, 'night')
  expect((await request(query)).items).not.toContainEqual(
    expect.objectContaining({ id: 'q-night' }),
  )
})

it('keeps a published supplement on its own branch and excludes comments from other threads', async () => {
  await db.rows("UPDATE items SET conditions='同一设备' WHERE id='q-night'")
  await request('/public-answers', bob, { ...night, supplementId: 'c1' }, 409)
  await request('/items/q-night/comments', bob, { body: '车厢内固定曝光' })
  await server.jobs.drain()
  const { id } = (await request('/items/q-night')).comments.find(
    (c: { body: string }) => c.body === '车厢内固定曝光',
  )
  const plain = await request('/public-answers', bob, night)
  const branch = await request('/public-answers', bob, { ...night, supplementId: id })
  expect(branch.answer.id).not.toBe(plain.answer.id)
  expect(branch.answer.sources[0]).toMatchObject({
    supplementId: id,
    conditions: '同一设备 · 车厢内固定曝光',
  })
  expect(plain.answer.answer).not.toContain('车厢内固定曝光')
  const follow = {
    itemId: 'q-night',
    answerId: branch.answer.id,
    message: '如何把其他条件保持一致？',
  }
  await request('/ask', alice, { ...follow, itemId: 'q-light' }, 400)
  await request('/ask', alice, { answerId: branch.answer.id, message: follow.message }, 400)
  const personal = await request('/ask', alice, follow)
  expect(personal.answer).toContain('同一设备 · 车厢内固定曝光')
  expect(personal).toMatchObject({ sharedId: null, draft: '', experienceSaved: false })
  await request('/items/q-night/review', bob, {
    status: 'withdrawn',
    reason: 'withdraw the question',
  })
  for (const { answer } of [plain, branch])
    await request('/public-answers/' + answer.id, '', undefined, 404)
  await request('/ask', alice, follow, 404)
})

it('stops before inference at either cap and does not silently charge the personal grant', async () => {
  const mock = vi.fn()
  vi.stubGlobal('fetch', mock)
  for (const config of [
    { ...paid, answerBudget: 0.005 },
    { ...paid, budget: 0 },
    { ...paid, publicKey: '' },
    { ...paid, demo: true, answerBudget: 0 },
    { ...paid, demo: true, answerBudget: 0.005 },
  ])
    await expect(answerQuestion(db, config, 'bob', night)).rejects.toMatchObject({ status: 429 })
  expect(mock).not.toHaveBeenCalled()
  expect(await spent(db)).toBe(0)
})

it('limits new generations per requester while allowing free reuse', async () => {
  const mock = vi.fn().mockResolvedValueOnce(reply('对照拍摄 [2]'))
  vi.stubGlobal('fetch', mock)
  await db.rows(`INSERT INTO public_answers(id, question, version, requester, fingerprint, sources, status)
    SELECT 'old-'||n, 'q-night', 1, 'bob', 'old-'||n, '[]'::jsonb, 'failed'
    FROM generate_series(1,10) n`)
  await expect(answerQuestion(db, paid, 'bob', night)).rejects.toMatchObject({ status: 429 })
  expect(mock).not.toHaveBeenCalled()
  const first = await answerQuestion(db, paid, 'alice', night)
  expect(await answerQuestion(db, paid, 'bob', night)).toEqual({ ...first, reused: true })
  expect(mock).toHaveBeenCalledOnce()
})

it('rejects fabricated references or an unsafe output, keeps charges and never returns the bad text', async () => {
  const mock = vi
    .fn()
    .mockResolvedValueOnce(reply('made up [901]'))
    .mockResolvedValueOnce(reply('api_key=leak [2]'))
    .mockRejectedValueOnce(new Error('provider failure'))
  vi.stubGlobal('fetch', mock)
  for (let i = 0; i < 3; i++)
    await expect(answerQuestion(db, paid, 'bob', night)).rejects.toMatchObject({ status: 502 })
  expect(await spent(db, 'answer')).toBeCloseTo(0.014, 6)
  expect(await db.rows('SELECT * FROM public_answers WHERE body IS NOT NULL')).toHaveLength(0)
  expect((await request('/items/q-night')).answers).toHaveLength(0)
})

it('never publishes an in-flight response after a practice disappears and still settles exactly once', async () => {
  let release!: (response: Response) => void
  const pending = new Promise<Response>((resolve) => {
    release = resolve
  })
  const mock = vi.fn().mockReturnValue(pending)
  vi.stubGlobal('fetch', mock)
  const run = answerQuestion(db, paid, 'bob', night, 'race')
  await vi.waitFor(() => expect(mock).toHaveBeenCalledOnce(), { timeout: 3000 })
  const prompt = mock.mock.calls[0][1].body
  expect(prompt).toContain('地铁灯下的对照')
  expect(prompt).not.toContain('昨晚在街角拍夜景')
  await expect(answerQuestion(db, paid, 'alice', night)).rejects.toMatchObject({ status: 409 })
  const report = await db.one("SELECT id FROM practices WHERE author='bob'")
  await request('/practices/' + report!.id + '/withdraw', bob, {})
  release(reply('试试看 [2]'))
  await expect(run).rejects.toMatchObject({ status: 409 })
  expect(mock).toHaveBeenCalledOnce()
  expect(await spent(db, 'answer')).toBeCloseTo(0.002, 6)
  expect((await request('/items/q-night')).answers).toHaveLength(0)
})

it('removes a published answer from every read path when an input practice is withdrawn', async () => {
  const { answer } = await request('/public-answers', bob, night)
  const report = answer.sources.find((s: any) => s.outcome === 'partial')
  await request('/practices/' + report.id + '/withdraw', alice, {})
  expect((await request('/items/q-night')).answers).toEqual([])
  expect(
    (await request('/search?q=' + encodeURIComponent('不能直接确定成因'))).items,
  ).not.toContainEqual(expect.objectContaining({ id: 'q-night' }))
  await request('/public-answers/' + answer.id, '', undefined, 404)
  const next = await request('/public-answers', bob, night)
  expect(next.answer.id).not.toBe(answer.id)
  expect(next.answer.answer).not.toContain('横纹变浅')
  await request('/items/k-night/review', alice, { status: 'reviewed', reason: '更新方法' })
  await request('/public-answers/' + next.answer.id, '', undefined, 404)
})
