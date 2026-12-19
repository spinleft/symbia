import { afterAll, beforeAll, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { Store } from '../packages/database/index.ts'
import { closeTestApps, createTestDatabase, openTestStore } from './store.ts'
import { attemptDDL } from '../packages/database/attempts.ts'
import { connect } from '../packages/database/driver.ts'
import { migrate } from '../packages/database/migrations.ts'
import { ddl } from '../packages/database/schema.ts'
import { buildApp } from '../apps/server/server.ts'
import { createSymbiaMcp } from '../apps/mcp/index.ts'

let server: Awaited<ReturnType<typeof buildApp>>, db: Store
let alice: string, bob: string
beforeAll(async () => {
  db = await openTestStore()
  server = await buildApp(db, {
    demo: true,
    origin: 'http://localhost:3000',
    budget: 0,
    publicKey: '',
    githubId: '',
    githubSecret: '',
    encryptionKey: '',
    adminGithubId: '',
  })
  async function login(userId: string) {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/demo',
      payload: { userId },
    })
    return response.headers['set-cookie']!.toString().split(';')[0]
  }
  alice = await login('alice')
  bob = await login('bob')
})
afterAll(() => closeTestApps(db, server?.app))

async function request(
  path: string,
  cookie = '',
  body?: object | 'DELETE',
  status = 200,
  key = '',
  token = '',
) {
  const response = await server.app.inject({
    method: body === 'DELETE' ? 'DELETE' : body ? 'POST' : 'GET',
    url: '/api/v1' + path,
    payload: body === 'DELETE' ? undefined : body,
    headers: {
      cookie,
      ...(key ? { 'idempotency-key': key } : {}),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
  })
  expect(response.statusCode, response.body).toBe(status)
  return response.json()
}
async function issue(scopes: string[]) {
  return (await request('/tokens', bob, { name: 'attempt-test', scopes })).token
}
const createMethod = async () =>
  (
    await request('/items', alice, {
      type: 'knowledge',
      kind: 'method',
      title: 'Method',
      body: 'Original',
      boards: ['photo'],
    })
  ).item.id as string
const publishChange = (id: string, version: number) =>
  request('/items/' + id + '/review', alice, {
    status: 'reviewed',
    title: 'Method v' + version,
    body: 'Settings ' + version,
    reason: 'Changed setting',
  })

it('pins a web choice, records privately through MCP and publishes old results without disputing the new method', async () => {
  const itemId = await createMethod()
  await publishChange(itemId, 2)
  await publishChange(itemId, 3)
  const marker = 'private-condition-6536'
  const data = { itemId, usedVersion: 3, control: marker, steps: [{ action: 'Hold still' }] }
  const { id } = await request('/attempts', bob, data, 200, 'trial-3')
  expect(await request('/attempts', bob, data, 200, 'trial-3')).toEqual({ id, revision: 1 })
  await request('/attempts', bob, { ...data, expected: 'Different' }, 409, 'trial-3')
  expect((await request('/attempts', bob, data)).id).not.toBe(id)
  await publishChange(itemId, 4)
  await publishChange(itemId, 5)
  const client = new Client({ name: 'trial-client', version: '1' })
  const api = createSymbiaMcp({
    request: async (url, init) => {
      const response = await server.app.inject({
        method: init?.method === 'POST' ? 'POST' : 'GET',
        url: new URL(String(url)).pathname,
        headers: Object.fromEntries(new Headers(init?.headers)),
        payload: typeof init?.body === 'string' ? init.body : undefined,
      })
      return Response.json(response.json(), { status: response.statusCode })
    },
    token: await issue(['attempt:read', 'attempt:write']),
    attempts: true,
  })
  const [left, right] = InMemoryTransport.createLinkedPair()
  await api.connect(right)
  await client.connect(left)
  try {
    const found = await client.callTool({ name: 'find_attempts', arguments: { id, query: marker } })
    expect(found.isError, JSON.stringify(found.content)).toBeFalsy()
    expect(found.structuredContent).toMatchObject({
      attempts: [
        {
          id,
          itemId,
          usedVersion: 3,
          currentVersion: 5,
          revision: 1,
          status: 'planned',
          title: 'Method v3',
          usedBody: 'Settings 3',
          steps: [{ action: 'Hold still', observation: '' }],
        },
      ],
    })
    const record = () =>
      client.callTool({
        name: 'record_attempt',
        arguments: {
          id,
          expectedRevision: 1,
          outcome: 'failure',
          idempotencyKey: 'record-v3',
          steps: [{ action: 'Hold still', observation: marker }],
        },
      })
    expect((await record()).structuredContent).toEqual({ id, revision: 2 })
    expect((await record()).structuredContent).toEqual({ id, revision: 2 })
  } finally {
    await client.close()
    await api.close()
  }
  expect((await request('/attempts/search', bob, { id })).attempts[0]).toMatchObject({
    status: 'recorded',
    outcome: 'failure',
    usedVersion: 3,
    revision: 2,
    control: marker,
  })
  expect((await request('/items/' + itemId)).item.reports.total).toBe(0)
  const feedback = {
    itemId,
    usedVersion: 3,
    expectedVersion: 5,
    outcome: 'failure',
    confirmed: true,
  }
  await request('/outcomes', bob, { ...feedback, expectedVersion: 4 }, 409)
  await request('/outcomes', bob, { ...feedback, usedVersion: 6 }, 400)
  await request('/outcomes', bob, { ...feedback, attemptId: id }, 400)
  await request('/outcomes', bob, { ...feedback, automatic: true }, 403)
  await request('/outcomes', bob, { ...feedback, confirmed: undefined }, 400)
  const token = await issue(['write', 'attempt:read', 'attempt:write'])
  await request('/outcomes', bob, feedback, 403, '', token)
  const { id: evidenceId } = await request('/outcomes', bob, feedback, 200, 'feedback-v3')
  expect((await request('/outcomes', bob, feedback, 200, 'feedback-v3')).id).toBe(evidenceId)
  const link = { itemId, usedVersion: 3, expectedVersion: 5, evidenceId }
  const practice = {
    boards: ['photo'],
    itemIds: [itemId],
    confirmed: true,
    versions: [link],
    entry: { title: 'Public trial', summary: 'Bands remain.', outcome: 'failure' },
  }
  await request('/practices', alice, practice, 400)
  await request('/practices', bob, { ...practice, versions: [{ ...link, usedVersion: 4 }] }, 400)
  await request(
    '/practices',
    bob,
    { ...practice, versions: [{ ...link, expectedVersion: 4 }] },
    409,
  )
  await request('/practices', bob, { ...practice, versions: [link, link] }, 400)
  await request(
    '/practices',
    bob,
    { ...practice, entry: { ...practice.entry, outcome: 'success' } },
    400,
  )
  const { id: publicId } = await request('/practices', bob, practice)
  const detail = () => request('/items/' + itemId)
  expect(await detail()).toMatchObject({
    item: { version: 5, status: 'reviewed', reports: { total: 1, failure: 1, sources: 1 } },
    evidence: [{ id: evidenceId, usedVersion: 3, linkedVersion: 5 }],
    practices: [{ id: publicId, links: [{ usedVersion: 3, linkedVersion: 5, evidenceId }] }],
  })
  expect(
    await db.one("SELECT id FROM tasks WHERE item=$1 AND title LIKE '%v3'", [itemId]),
  ).toBeTruthy()
  await request('/practices/' + publicId + '/withdraw', bob, {})
  expect((await detail()).item.reports.total).toBe(1)
  await request('/outcomes', bob, { ...feedback, usedVersion: 5 }, 200, 'feedback-v5')
  expect((await detail()).item).toMatchObject({
    status: 'disputed',
    reports: { total: 2, failure: 2 },
  })
  for (const table of [
    'items',
    'practices',
    'practice_links',
    'evidence',
    'events',
    'tasks',
    'notices',
    'requests',
    'audit',
    'revisions',
    'board_messages',
  ]) {
    const rows = JSON.stringify(await db.rows('SELECT * FROM ' + table))
    expect(rows).not.toContain(marker)
    expect(rows).not.toContain(id)
  }
  await request('/items/' + itemId + '/review', alice, {
    status: 'withdrawn',
    reason: 'Unavailable',
  })
  expect((await request('/attempts/search', bob, { id })).attempts[0]).toMatchObject({
    control: marker,
    currentVersion: null,
    title: '',
    usedBody: '',
  })
  await request('/attempts', bob, data, 404)
  await request('/practices', bob, practice, 404)
})

it('rejects stale writes and isolates private attempt read/write permissions, deletion and retention', async () => {
  const data = { itemId: 'p-night', usedVersion: 1 }
  const old = await issue(['read', 'write', 'tasks', 'experience:read', 'experience:write'])
  const reader = await issue(['attempt:read'])
  const writer = await issue(['attempt:write'])
  await request('/attempts', '', data, 401)
  await request('/attempts', bob, { ...data, owner: 'alice' }, 400)
  await request('/attempts', bob, { ...data, expected: 'password=1234' }, 422)
  await request('/attempts', bob, { ...data, usedVersion: 22 }, 404)
  await request('/attempts', bob, data, 403, '', old)
  await request('/attempts/search', bob, {}, 403, '', old)
  await request('/attempts', bob, data, 403, '', reader)
  await request('/attempts/search', bob, {}, 403, '', writer)
  const { id } = await request('/attempts', bob, data, 200, 'writer-only', writer)
  const path = '/attempts/' + id + '/record'
  const edit = { expectedRevision: 1, status: 'in_progress' }
  expect((await request('/attempts/search', bob, { id }, 200, '', reader)).attempts[0].id).toBe(id)
  expect((await request('/attempts/search', alice, { id })).attempts).toHaveLength(0)
  await request(path, alice, edit, 404)
  await request(path, bob, edit, 403, '', reader)
  await request(path, bob, { ...edit, outcome: 'success' }, 400)
  const race = await Promise.all(
    [1, 2].map((i) =>
      server.app.inject({
        method: 'POST',
        url: '/api/v1' + path,
        headers: { cookie: bob },
        payload: { ...edit, conditions: 'device ' + i },
      }),
    ),
  )
  expect(race.map((r) => r.statusCode).sort()).toEqual([200, 409])
  await request(path, bob, { expectedRevision: 2, status: 'cancelled' })
  await request(path, bob, { expectedRevision: 3, outcome: 'success' }, 409)
  await request('/experiences/mode', bob, { mode: 'off' })
  expect(await request('/attempts/mode', bob, undefined, 200, '', writer)).toEqual({
    canWrite: false,
  })
  await request('/attempts', bob, data, 403, '', writer)
  await request(path, bob, edit, 403)
  expect((await request('/attempts/search', bob, { id })).attempts).toHaveLength(1)
  await request('/attempts/' + id, alice, 'DELETE', 404)
  await request('/attempts/' + id, bob, 'DELETE', 403, '', writer)
  await request('/attempts/' + id, bob, 'DELETE')
  await request('/experiences/mode', bob, { mode: 'manual' })
  await request('/attempts', bob, data, 409, 'writer-only', writer)
  expect((await request('/attempts/search', bob, { id })).attempts).toHaveLength(0)
  expect((await request('/openapi.json')).paths['/attempts/{id}/record']).toBeTruthy()
})

it('migrates a pre-versioning database and restarts with identical feedback on two different versions', async () => {
  const target = await createTestDatabase()
  const legacy = connect({ url: target.url })
  try {
    // Reproduce the old data and index, before there are any version columns.
    await legacy.exec(ddl.replace(attemptDDL, ''))
    await legacy.exec(`
      CREATE UNIQUE INDEX evidence_once ON evidence(item,author,md5(source),outcome,md5(body));
      INSERT INTO users(id,name) VALUES('bob','Bob');
      INSERT INTO items(id,type,title,body,author,status,kind,version)
        VALUES('k','knowledge','Method','Steps','bob','reviewed','method',5);
      INSERT INTO evidence(id,item,author,source,outcome,body)
        VALUES('old','k','bob','self:bob','failure','Same outcome');
      INSERT INTO practices(id,author,entry,boards,source)
        VALUES('p','bob','{}',ARRAY['photo'],'self:bob');
      INSERT INTO practice_links(practice,item,version) VALUES('p','k',2);
    `)
    await migrate(legacy)
    await legacy.exec(`
      INSERT INTO evidence(id,item,author,source,outcome,body,used_version,linked_version) VALUES
        ('first','k','bob','self:bob','failure','Same outcome',3,5),
        ('second','k','bob','self:bob','failure','Same outcome',5,5);
    `)
    await migrate(legacy)
    expect(
      await legacy.rows('SELECT used_version,linked_version FROM evidence ORDER BY used_version'),
    ).toEqual([
      { used_version: 3, linked_version: 5 },
      { used_version: 5, linked_version: 5 },
      { used_version: null, linked_version: null },
    ])
    expect(
      await legacy.rows('SELECT version,used_version,evidence_id FROM practice_links'),
    ).toEqual([{ version: 2, used_version: null, evidence_id: null }])
  } finally {
    try {
      await legacy.close()
    } finally {
      await target.close()
    }
  }
})

it('deduplicates legacy feedback without merging independent trials with identical wording', async () => {
  const itemId = await createMethod()
  const feedback = { itemId, outcome: 'success', body: 'Matched result' }
  await request('/outcomes', bob, feedback)
  expect(await request('/outcomes', bob, feedback)).toMatchObject({ duplicate: true })
  const versioned = { ...feedback, usedVersion: 1, expectedVersion: 1, confirmed: true }
  await request('/outcomes', bob, versioned, 200, 'separate-a')
  await request('/outcomes', bob, versioned, 200, 'separate-b')
  const detail = await request('/items/' + itemId)
  expect(detail.evidence).toContainEqual(
    expect.objectContaining({ usedVersion: null, linkedVersion: 1 }),
  )
  expect(detail.item.reports).toMatchObject({ total: 3, success: 3, sources: 1 })
})
