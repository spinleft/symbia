import sharp from 'sharp'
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
  const r = await server.app.inject({
    method: 'POST',
    url: '/api/v1/auth/demo',
    payload: { userId },
  })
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
    analyze: true,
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
  await request('/outcomes', carol, {
    ...outcome,
    source: 'https://example.org/e1?utm_source=forward',
  })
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
    expect(
      (await request('/tasks', alice)).tasks.find((r: any) => r.id === task.id).result,
    ).toContain('同样灯具')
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
    expect(revised.revisions.map((r: any) => r.status)).toEqual([
      'reviewed',
      'disputed',
      'candidate',
    ])
    expect(
      (await request('/state', bob)).notifications.some((r: any) => r.itemId === entry.id),
    ).toBe(true)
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
it('keeps summaries owner-only, even from moderators and public APIs, and allows deletion while paused', async () => {
  const marker = 'personal-note-459'
  const note = {
    title: marker,
    summary: '换一根线以后，采集恢复正常。',
    conditions: 'USB',
    outcome: 'success',
  }
  await request('/experiences/search', '', {}, 401)
  await request('/experiences', '', note, 401)
  await request('/experiences', bob, { ...note, owner: 'alice' }, 400)
  await request('/experiences', bob, { ...note, summary: 'password=12345' }, 422)
  await request('/experiences', bob, note, 200, 'retry-private')
  expect(await request('/experiences', bob, note)).toMatchObject({ duplicate: true })
  const hits = (await request('/experiences/search', bob, { query: 'usb' })).experiences
  expect(hits).toHaveLength(1)
  expect(hits[0]).toMatchObject(note)
  const id = hits[0].id
  expect((await request('/experiences/search', alice, {})).experiences).toHaveLength(0)
  for (const path of ['/items', '/state', '/search?q=' + marker, '/admin', '/tasks'])
    expect(JSON.stringify(await request(path, alice))).not.toContain(marker)
  await request('/items/' + id, bob, undefined, 404)
  await request('/experiences/' + id + '/edit', alice, note, 404)
  await request('/experiences/' + id + '/edit', bob, { ...note, outcome: 'partial' })
  for (const table of ['items', 'events', 'requests', 'audit', 'notices', 'tasks', 'revisions']) {
    expect(JSON.stringify(await db.rows('SELECT * FROM ' + table))).not.toContain(marker)
  }
  await request('/experiences/mode', bob, { mode: 'off' })
  await request('/experiences', bob, note, 403)
  await request('/experiences/' + id + '/edit', bob, note, 403)
  expect((await request('/experiences/search', bob, {})).experiences[0].outcome).toBe('partial')
  const remove = (cookie: string) =>
    server.app.inject({ method: 'DELETE', url: '/api/v1/experiences/' + id, headers: { cookie } })
  expect((await remove(alice)).statusCode).toBe(404)
  expect((await remove(bob)).statusCode).toBe(200)
  expect((await request('/experiences/search', bob, {})).experiences).toHaveLength(0)
})

it('enforces consent on the server for MCP tokens and skips temporary conversations', async () => {
  const mode = '/experiences/mode'
  const issue = async (scopes: string[]) =>
    (await request('/tokens', carol, { name: 'test', scopes })).token
  const post = (token: string, path: string, payload: object) =>
    server.app.inject({
      method: 'POST',
      url: '/api/v1' + path,
      payload,
      headers: { authorization: 'Bearer ' + token, cookie: carol },
    })
  const writer = await issue(['experience:write'])
  const reader = await issue(['experience:read'])
  const publicToken = await issue(['read', 'write', 'tasks'])
  const note = {
    title: 'USB setup',
    summary: 'USB hub removal resolved dropped frames.',
    outcome: 'success',
  }
  expect((await post(publicToken, '/experiences', note)).statusCode).toBe(403)
  expect((await post(publicToken, '/experiences/search', {})).statusCode).toBe(403)
  expect((await post(writer, mode, { mode: 'private' })).statusCode).toBe(403)
  expect((await post(writer, '/experiences', note)).statusCode).toBe(403)
  await request('/consent', carol, { questions: true, outcomes: true })
  const message = '我放慢快门后，夜景照片的横纹变淡了。'
  const temp = { message, temporary: true }
  expect(await request('/ask', carol, temp)).toMatchObject({
    experienceSaved: false,
    sharedId: null,
  })
  await request(mode, carol, { mode: 'private' })
  expect((await request('/state', carol)).consent).toEqual({ questions: false, outcomes: false })
  await request('/consent', carol, { questions: true, outcomes: false }, 403)
  expect(await request('/ask', carol, temp)).toMatchObject({
    experienceSaved: false,
    sharedId: null,
  })
  expect((await request('/experiences/search', carol, {})).experiences).toHaveLength(0)
  expect(await request('/ask', carol, { message })).toMatchObject({
    experienceSaved: true,
    sharedId: null,
  })
  const notes = (await request('/experiences/search', carol, {})).experiences
  expect(notes[0]).toMatchObject({ origin: 'agent', outcome: 'partial' })
  expect(JSON.stringify(notes)).not.toContain(message)
  expect((await post(reader, '/experiences', note)).statusCode).toBe(403)
  expect((await post(writer, '/experiences/search', {})).statusCode).toBe(403)
  const mcp = createSymbiaMcp({
    url,
    token: await issue(['experience:read', 'experience:write']),
    experiencesOnly: true,
  })
  const client = new Client({ name: 'experience-test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await mcp.connect(b)
  await client.connect(a)
  try {
    const save = () => client.callTool({ name: 'save_experience', arguments: note })
    expect((await save()).structuredContent).toMatchObject({ saved: true, duplicate: false })
    expect((await save()).structuredContent).toMatchObject({ duplicate: true })
    const found = await client.callTool({ name: 'search_experiences', arguments: { query: 'USB' } })
    expect(found.structuredContent).toMatchObject({
      experiences: [expect.objectContaining({ ...note, origin: 'mcp' })],
    })
    await request(mode, carol, { mode: 'off' })
    expect((await save()).isError).toBe(true)
    expect((await post(writer, '/experiences', note)).statusCode).toBe(403)
    expect(await request('/ask', carol, { message })).toMatchObject({
      experienceSaved: false,
      sharedId: null,
    })
  } finally {
    await client.close()
    await mcp.close()
  }
})

it('keeps a photo post independent, notifies followers and validates the reply thread', async () => {
  await request('/marks', carol, { kind: 'creator', target: 'carol', enabled: true }, 400)
  await request('/marks', bob, { kind: 'creator', target: 'carol', enabled: true })
  const input = {
    title: '雨后的街角',
    type: 'post',
    boards: ['photo'],
    body: '只是想分享一张照片。',
  }
  await request('/items', carol, { ...input, images: [{ data: 'not-an-image' }] }, 422)
  const pic = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#124533' } })
    .withMetadata()
    .png()
    .toBuffer()
  const { item } = await request('/items', carol, {
    ...input,
    images: [{ data: pic.toString('base64'), caption: '街角' }],
  })
  const path = '/items/' + item.id
  const imagePath = '/api/v1/images/' + item.images[0].id
  const image = await server.app.inject({ method: 'GET', url: imagePath })
  expect(image.headers['content-type']).toBe('image/webp')
  expect((await sharp(image.rawPayload).metadata()).exif).toBeUndefined()
  expect(item.images[0]).not.toHaveProperty('data')
  expect((await request('/state', bob)).notifications.some((x: any) => x.itemId === item.id)).toBe(
    true,
  )
  await request('/marks', alice, { kind: 'like', target: item.id, enabled: true })
  await request(path + '/comments', bob, { body: '期待后续' })
  const parent = (await request(path)).comments[0].id
  await request('/items/p-night/comments', alice, { body: '错误关联', parent }, 400)
  await request(path + '/comments', alice, { body: '我也喜欢这张', parent })
  await server.jobs.drain()
  const current = await request(path)
  expect(current.item).toMatchObject({
    likes: 1,
    comments: 2,
    analyze: false,
    reports: { total: 0 },
  })
  expect(current.practices).toEqual([])
  const reply = current.comments.find((x: any) => x.parent === parent)
  expect(
    (await request('/state', bob)).notifications.some((x: any) => x.commentId === reply.id),
  ).toBe(true)
  expect(await db.rows('SELECT id FROM events WHERE item=$1', [item.id])).toEqual([])
  expect(await db.rows('SELECT id FROM items WHERE source_id=$1', [item.id])).toEqual([])
  await db.rows("INSERT INTO events(id,item,kind) VALUES('pre-upgrade',$1,'post')", [item.id])
  server.jobs.kick()
  await server.jobs.drain()
  expect((await db.one("SELECT status FROM events WHERE id='pre-upgrade'")).status).toBe(
    'cancelled',
  )
  await request(path + '/review', carol, { status: 'withdrawn', reason: '收回照片' })
  expect((await server.app.inject({ method: 'GET', url: imagePath })).statusCode).toBe(404)
})
it('publishes reviewed independent reports, counts origins and tracks contrary evidence across versions', async () => {
  const boards = ['tech']
  const entry = {
    title: '录像掉帧',
    summary: '更换接口后仍不稳定',
    conditions: '强光实验室',
    outcome: 'failure',
    details: {
      steps: [{ action: '切换接口', observation: '仍掉帧' }],
      hypotheses: [{ origin: 'agent', text: '缓存不足' }],
      limitations: ['未测温度'],
    },
  }
  const post = (
    await request('/items', alice, {
      type: 'post',
      title: '录像的故事',
      body: '今天碰到掉帧',
      boards,
    })
  ).item
  const claim = (
    await request('/items', alice, {
      type: 'knowledge',
      title: '试用另一个接口',
      body: '待验证的办法',
      boards,
    })
  ).item
  const input = {
    entry,
    boards,
    confirmed: true,
    itemIds: [post.id, claim.id],
    source: 'https://example.org/capture?utm_source=one',
  }
  await request('/practices', alice, { ...input, confirmed: false }, 400)
  await request('/practices', alice, { ...input, privateId: 'anything' }, 400)
  await request(
    '/practices',
    alice,
    { ...input, entry: { ...entry, details: { problem: 'api_key=privatekey' } } },
    422,
  )
  await request('/practices', alice, { ...input, source: 'D:/personal/report.txt' }, 422)
  await request(
    '/practices',
    alice,
    { ...input, source: 'https://example.org/capture?api_key=token' },
    422,
  )
  const { id } = await request('/practices', bob, input)
  const copy = (
    await request('/practices', carol, {
      ...input,
      itemIds: [post.id],
      source: 'https://example.org/capture#ref',
      entry: { ...entry, outcome: 'partial', conditions: '室外' },
    })
  ).id
  const list = await request('/practices/search', '', { query: '丢帧', conditions: '强光实验室' })
  expect(list.practices[0]).toMatchObject({ id, entry })
  expect(list.practices[0].links).toHaveLength(2)
  expect(list.practices[0].links.find((i: any) => i.id === claim.id)).toMatchObject({
    linkedVersion: 1,
    version: 2,
    status: 'disputed',
  })
  expect((await request('/items/' + post.id)).item.reports).toMatchObject({
    sources: 1,
    failure: 1,
    partial: 1,
    total: 2,
  })
  expect((await request('/items/' + claim.id)).item.status).toBe('disputed')
  const next = (
    await request('/items', carol, {
      type: 'post',
      title: '复盘',
      body: '两个记录',
      boards,
      practiceIds: [id, copy],
    })
  ).item
  expect((await request('/items/' + next.id)).practices).toHaveLength(2)
  const api = createSymbiaMcp({ url })
  const client = new Client({ name: 'reader', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await api.connect(b)
  await client.connect(a)
  try {
    const r = await client.callTool({
      name: 'search_practices',
      arguments: { query: 'camera', alternatives: ['掉帧'] },
    })
    expect(JSON.stringify(r.structuredContent)).toContain('仍掉帧')
  } finally {
    await client.close()
    await api.close()
  }
  await request('/practices/' + id + '/withdraw', carol, {}, 404)
  await request('/practices/' + id + '/withdraw', bob, {})
  await request('/practices/' + id, '', undefined, 404)
  expect((await request('/items/' + next.id)).item.reports.total).toBe(1)
  expect((await request('/items/' + claim.id)).practices).toEqual([])
  await request(
    '/items',
    carol,
    { type: 'post', title: '已撤回', body: '测试', boards, practiceIds: [id] },
    404,
  )
})
it('isolates explicitly recalled notes from public reports, other users, tasks and temporary chats', async () => {
  await request('/experiences/mode', alice, { mode: 'manual' })
  await request('/consent', alice, { questions: true, outcomes: true })
  const note = {
    title: '夜景黑条',
    summary: '独有笔记标记',
    outcome: 'partial',
    conditions: 'LED路灯',
    details: { problem: '横纹复现' },
  }
  await request('/experiences', alice, note)
  const focus = { message: '夜景照片适合我吗？', itemId: 'p-night' }
  const regular = await request('/ask', alice, focus)
  expect(regular.sources[0].id).toBe('p-night')
  expect(regular.practiceSources.length).toBeGreaterThan(0)
  expect(regular.privateCount).toBe(0)
  expect(JSON.stringify(regular)).not.toContain(note.summary)
  const recalled = await request('/ask', alice, { ...focus, useExperiences: true })
  expect(recalled).toMatchObject({
    privateCount: 1,
    draft: '',
    sharedId: null,
    experienceSaved: false,
  })
  expect(recalled.answer).toContain(note.summary)
  expect(JSON.stringify(recalled.sources)).not.toContain(note.summary)
  expect(
    JSON.stringify(await request('/ask', bob, { ...focus, useExperiences: true })),
  ).not.toContain(note.summary)
  expect(
    JSON.stringify(await request('/practices/search', '', { query: '独有笔记标记' })),
  ).not.toContain(note.summary)
  await request('/ask', alice, { ...focus, useExperiences: true, temporary: true }, 400)
  await request('/ask', alice, { ...focus, useExperiences: true, taskId: 'fake' }, 400)
})
// This suite also runs on the CI PostgreSQL service. Exercise row locks, the
// visibility view and revision joins through the same public HTTP contract.
it('shares one generation and serializes competing edits to a private trial', async () => {
  const { item: question } = await request('/public-questions', alice, {
    confirmed: true,
    boards: ['photo'],
    title: '隔着玻璃拍车灯时怎样比较反射光的强弱？',
  })
  const { item: method } = await request('/items', alice, {
    type: 'knowledge',
    kind: 'method',
    title: '玻璃反射光的对照步骤',
    body: '固定机位，改变遮光条件。',
    boards: ['photo'],
    sourceId: question.id,
  })
  const generate = () =>
    server.app.inject({
      method: 'POST',
      url: '/api/v1/public-answers',
      headers: { cookie: alice, 'idempotency-key': 'one-reflection-question' },
      payload: { questionId: question.id, version: question.version, confirmed: true },
    })
  const requests = await Promise.all([generate(), generate()])
  expect(requests.map((r) => r.statusCode).sort()).toEqual([200, expect.toBeOneOf([200, 409])])
  const { answers } = await request('/items/' + question.id, bob)
  expect(answers).toHaveLength(1)
  expect(answers[0].sources[1]).toMatchObject({ id: method.id, version: 1 })
  expect(
    await db.rows("SELECT id FROM usage_ledger WHERE purpose='answer' AND event=$1", [
      answers[0].id,
    ]),
  ).toHaveLength(1)
  const trial = await request('/attempts', alice, { itemId: method.id, usedVersion: 1 })
  const edits = await Promise.all(
    ['left', 'right'].map((control) =>
      server.app.inject({
        method: 'POST',
        url: '/api/v1/attempts/' + trial.id + '/record',
        headers: { cookie: alice },
        payload: { control, expectedRevision: trial.revision },
      }),
    ),
  )
  expect(edits.map((r) => r.statusCode).sort()).toEqual([200, 409])
  await request('/items/' + method.id + '/review', alice, {
    status: 'reviewed',
    reason: '补充对照',
  })
  expect((await request('/items/' + question.id)).answers).toHaveLength(0)
  const { attempts } = await request('/attempts/search', alice, { id: trial.id })
  expect(attempts[0]).toMatchObject({ usedVersion: 1, currentVersion: 2, revision: 2 })
})

it('resumes persistent jobs and stops at a hard reservation boundary', async () => {
  await server.jobs.drain()
  const fake = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no model'))
  try {
    await db.rows("INSERT INTO events(id,item,kind) VALUES('restart','k-night','comment')")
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
