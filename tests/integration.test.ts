import { afterAll, beforeAll, it, expect, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { openStore, type Store } from '../packages/database/index.ts'
import { buildApp } from '../apps/server/server.ts'
import { createSymbiaMcp } from '../apps/mcp/index.ts'
import { scheduler } from '../apps/server/queue.ts'

let server: Awaited<ReturnType<typeof buildApp>>,
  db: Store,
  alice: string,
  bob: string,
  carol: string,
  url: string
async function request(path: string, cookie = '', body?: object, status = 200, key = '') {
  const r = await server.app.inject({
    method: body ? 'POST' : 'GET',
    url: '/api/v1' + path,
    payload: body,
    headers: { cookie, ...(key ? { 'idempotency-key': key } : {}) },
  })
  expect(r.statusCode, r.statusCode === status ? '' : r.body).toEqual(status)
  return r.json()
}
const login = async (userId: string) => {
  const r = await server.app.inject({ method: 'POST', url: '/api/v1/auth/demo', payload: { userId } })
  expect(r.statusCode).toBe(200)
  return r.headers['set-cookie']!.toString().split(';')[0]
}
beforeAll(async () => {
  const database = process.env.TEST_DATABASE_URL
  if (database && !new URL(database).pathname.endsWith('_test'))
    throw Error('Use a dedicated *_test database')
  db = await openStore({ url: database })
  server = await buildApp(db, {
    origin: 'http://localhost:3000',
    demo: true,
    publicKey: '',
    budget: 2,
    encryptionKey: '',
    githubId: '',
    githubSecret: '',
    adminGithubId: '',
  })
  url = await server.app.listen({ host: '127.0.0.1', port: 0 })
  alice = await login('alice')
  bob = await login('bob')
  carol = await login('carol')
})
afterAll(async () => {
  await server?.app.close()
})

it('preserves a cross-board record through agent extraction, MCP review and correction', async () => {
  const content = {
    type: 'post',
    boards: ['photo'],
    title: '地铁口实测夜景条纹',
    body: '更换了灯具，横纹变了。快门相同。',
  }
  const post = (await request('/items', alice, content, 200, 'posted')).item
  expect((await request('/items', alice, content, 200, 'posted')).item.id).toBe(post.id)
  await request('/items', alice, { ...content, title: '不同' }, 409, 'posted')
  await server.jobs.drain()
  const record = await request('/items/' + post.id)
  expect(record.item.boards).toEqual(expect.arrayContaining(['art', 'tech', 'photo']))
  const entry = record.related.find((r: any) => r.type === 'knowledge' && r.sourceId === post.id)
  expect(entry).toMatchObject({ status: 'candidate', agent: 'curator' })
  const path = '/items/' + entry.id
  await request('/marks', bob, { target: entry.id, enabled: true, kind: 'subscribe' })
  const answer = await request('/ask', bob, { message: '地铁口实测夜景条纹' })
  expect(answer.sharedId).toBeNull()
  expect(answer.sources.map((i: any) => i.id)).toContain(entry.id)
  await request('/consent', bob, { questions: true, outcomes: true })
  expect((await request('/ask', bob, { message: '夜景条纹是怎么回事？' })).sharedId).toBeTruthy()
  const outcome = {
    itemId: entry.id,
    outcome: 'partial',
    body: '相同条件重复测试',
    source: 'https://example.org/e1',
  }
  await request('/outcomes', bob, outcome)
  await request('/outcomes', bob, outcome)
  await request('/outcomes', carol, { ...outcome, source: 'https://example.org/e1?utm_source=forward' })
  expect((await request(path)).item.evidence).toBe(1)
  const { token } = await request('/tokens', carol, { name: 'test', scopes: ['read', 'tasks'] })
  const mcp = createSymbiaMcp({ url, token })
  const client = new Client({ name: 'e2e', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await mcp.connect(b)
  await client.connect(a)
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    return r.structuredContent as any
  }
  try {
    const task = (await call('list_tasks', {})).tasks.find((r: any) => r.itemId === entry.id)
    await call('claim_task', { taskId: task.id })
    await request('/tasks/' + task.id + '/claim', bob, {}, 409)
    await call('submit_task_result', {
      taskId: task.id,
      result: '同样灯具在其他模式下仍然有横纹。',
      challenge: true,
      source: 'https://example.org/e2',
    })
    expect((await request('/tasks')).tasks.find((r: any) => r.id === task.id).result).toBeNull()
    expect((await request('/tasks', alice)).tasks.find((r: any) => r.id === task.id).result).toContain(
      '同样灯具',
    )
    await request('/tasks/' + task.id + '/review', bob, { accept: true }, 403)
    await request('/tasks/' + task.id + '/review', alice, { accept: true })
    expect((await request(path)).item.status).toBe('disputed')
    await request(path + '/review', alice, {
      status: 'reviewed',
      reason: '纳入反例',
      body: '仅对这组灯具和模式成立，其他模式待验证。',
    })
    await server.jobs.drain()
    const revised = await call('get_knowledge', { itemId: entry.id })
    expect(revised.item.version).toBe(3)
    expect(revised.evidence.some((r: any) => r.outcome === 'challenge')).toBe(true)
    expect(revised.revisions.map((r: any) => r.status)).toEqual(['reviewed', 'disputed', 'candidate'])
    expect((await request('/state', bob)).notifications.some((r: any) => r.itemId === entry.id)).toBe(
      true,
    )
    expect(
      (await request('/search?q=' + encodeURIComponent('地铁口'))).items.some(
        (r: any) => r.id === entry.id,
      ),
    ).toBe(true)
  } finally {
    await client.close()
    await mcp.close()
  }
  await request('/items/' + post.id + '/review', alice, { status: 'withdrawn', reason: '测试撤回' })
  await request(path, '', undefined, 404)
})
it('lets only the claimant release a task before submission and still requires independent review', async () => {
  const task = (await request('/tasks')).tasks.find((t: any) => t.itemId === 'k-moss')
  const path = '/tasks/' + task.id
  await request(path + '/claim', bob, {})
  await request(path + '/release', alice, {}, 403)
  expect(await request(path + '/release', bob, {})).toEqual({ ok: true })
  expect((await request('/tasks')).tasks.find((t: any) => t.id === task.id)).toMatchObject({
    owner: null,
    status: 'open',
  })
  await request(path + '/release', bob, {}, 409)
  await request(path + '/claim', alice, {})
  await request(path + '/submit', bob, { result: 'No longer assigned' }, 403)
  await request(path + '/submit', alice, { result: 'Needs another reviewer' })
  await request(path + '/release', alice, {}, 409)
  await request(path + '/review', alice, { accept: true }, 403)
  expect((await request('/openapi.json')).paths['/tasks/{id}/release'].post).toBeTruthy()
})
it('isolates sensitive data and requires granular permissions', async () => {
  await request('/consent', bob, { questions: true, outcomes: false })
  const privateText = '保密内容 secret-842963121 我在拍摄夜景时看到条纹'
  const result = await request('/ask', bob, { message: privateText })
  expect(result.sharedId).toBeNull()
  expect(result.needsReview).toBe(true)
  await request(
    '/items',
    bob,
    { type: 'question', title: privateText, automatic: true, boards: ['photo'] },
    422,
  )
  await request('/outcomes', bob, { itemId: 'k-night', automatic: true, outcome: 'success' }, 403)
  expect(await request('/state', bob)).not.toBeNull()
  for (const table of ['items', 'events', 'requests', 'audit', 'notices', 'tasks', 'revisions']) {
    expect(JSON.stringify(await db.rows('SELECT * FROM ' + table))).not.toContain('842963121')
  }
  await request('/items/k-night/review', bob, { status: 'reviewed', reason: 'no' }, 403)
  const cross = await server.app.inject({
    method: 'POST',
    url: '/api/v1/consent',
    headers: { origin: 'https://other.invalid', cookie: bob },
    payload: { questions: true, outcomes: true },
  })
  expect(cross.statusCode).toBe(403)
  expect((await request('/openapi.json')).paths['/items/{id}']).toBeTruthy()
})
it('resumes persistent jobs and stops at a hard reservation boundary', async () => {
  await server.jobs.drain()
  const fake = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no model'))
  try {
    await db.rows("INSERT INTO events(id,item,kind) VALUES('restart','p-night','comment')")
    const limited = scheduler(db, { demo: false, budget: 0, publicKey: 'unused' })
    limited.kick()
    await limited.drain()
    expect(fake).not.toHaveBeenCalled()
    const service = scheduler(db, { demo: false, budget: 0.01, publicKey: 'unused' })
    service.kick()
    await service.drain()
    expect(fake).toHaveBeenCalledOnce()
    expect((await db.one("SELECT status FROM events WHERE id='restart'")).status).toBe('pending')
    await db.rows("UPDATE events SET run_at=now() WHERE id='restart'")
    service.kick()
    await service.drain()
    expect(fake).toHaveBeenCalledOnce()
    server.jobs.kick()
    await server.jobs.drain()
    expect((await db.one("SELECT status FROM events WHERE id='restart'")).status).toBe('done')
  } finally {
    fake.mockRestore()
  }
})
