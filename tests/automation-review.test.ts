import { afterAll, beforeAll, expect, it } from 'vitest'
import { buildApp } from '../apps/server/server.ts'
import { models } from '../packages/agents/index.ts'
import type { Store } from '../packages/database/index.ts'
import type { AutomationState } from '../packages/protocol/automation.ts'
import { closeTestApps, openTestStore } from './store.ts'

let db: Store, server: Awaited<ReturnType<typeof buildApp>>
let bob: string, alice: string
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
    const r = await server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/demo',
      payload: { userId },
    })
    return r.headers['set-cookie']!.toString().split(';')[0]
  }
  bob = await login('bob')
  alice = await login('alice')
})
afterAll(() => closeTestApps(db, server?.app))

function send(path: string, body?: object | 'DELETE', cookie = bob, token?: string) {
  return server.app.inject({
    method: body === 'DELETE' ? 'DELETE' : body ? 'POST' : 'GET',
    url: '/api/v1' + path,
    headers: { cookie, ...(token && { authorization: 'Bearer ' + token }) },
    payload: body === 'DELETE' ? undefined : body,
  })
}
async function request(path: string, body?: object | 'DELETE', status = 200, cookie = bob) {
  const r = await send(path, body, cookie)
  expect(r.statusCode, r.body).toBe(status)
  return r.json()
}

const marker = 'saffronorchid'
const state = (): Promise<AutomationState> => request('/automations')
async function draftFor(action: 'post' | 'merge' | 'summary') {
  const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString()
  const { id: projectId } = await request('/projects', { name: 'Night photos ' + action })
  const sources: string[] = []
  for (const title of action === 'merge' ? ['Platform', 'Train'] : ['Platform']) {
    const body = marker + ' at ' + title + ' with a long exposure.'
    const path = '/projects/' + projectId + '/sources'
    if (action === 'merge') {
      await request('/experiences', { title, summary: body, outcome: 'partial' })
      const { experiences } = await request('/experiences/search', { query: title })
      const { id } = await request(path, { kind: 'experience', experienceId: experiences[0].id })
      sources.push(id)
      continue
    }
    const { id } = await request(path, { kind: 'step', title, body, expiresAt, confirmed: true })
    sources.push(id)
  }
  const rule = {
    projectId,
    action,
    connectionId: 'demo',
    model: models[0],
    monthlyLimit: 0,
    timeZone: 'Asia/Shanghai',
    expiresAt,
  }
  const { previewId } = await request('/rules/preview', rule)
  const { id: ruleId } = await request('/rules', { ...rule, previewId, confirmed: true })
  await server.automations.drain()
  const inbox = await state()
  const job = inbox.jobs.find((j) => j.ruleId === ruleId)
  const draft = inbox.drafts.find((d) => d.jobId === job?.id)!
  expect(draft).toMatchObject({ revision: 1, status: 'pending' })
  expect(draft.body).toContain(marker)
  return { draft, projectId, sources, ruleId, path: '/drafts/' + draft.id + '/review' }
}

it('copies only the approved revision to the chosen board, once and as the member', async () => {
  const { draft, path, sources, projectId, ruleId } = await draftFor('post')
  const approve = { action: 'approve', revision: 1, boardId: 'photo', confirmed: true }
  await request(path, approve, 401, '')
  await request(path, approve, 404, alice)
  expect(JSON.stringify(await request('/automations', undefined, 200, alice))).not.toContain(
    draft.id,
  )
  const { token } = await request('/tokens', {
    name: 'unrelated grants',
    scopes: ['read', 'write', 'experience:read', 'experience:write'],
  })
  expect((await send(path, approve, bob, token)).statusCode).toBe(403)
  await request(path, { ...approve, confirmed: false }, 400)
  await request(path, { ...approve, boardId: undefined }, 400)
  await request(path, { ...approve, boardId: 'unknown' }, 400)
  await request(path, { ...approve, body: 'unreviewed' }, 400)
  const edit = {
    action: 'edit',
    revision: 1,
    title: 'Night exposure trial',
    body: 'Faint bands remain.',
  }
  await request(path, { ...edit, body: 'me@example.com' }, 422)
  expect(await request(path, edit)).toEqual({ id: draft.id, revision: 2, status: 'pending' })
  await request(path, edit, 409)
  await request(path, approve, 409)
  expect((await state()).drafts).toContainEqual(
    expect.objectContaining({
      id: draft.id,
      originalTitle: draft.title,
      originalBody: draft.body,
      title: edit.title,
      body: edit.body,
      revision: 2,
    }),
  )
  expect(await db.search(marker)).toEqual([])
  expect(await db.one('SELECT id FROM items WHERE title=$1', [edit.title])).toBeUndefined()
  const submit = () => send(path, { ...approve, revision: 2 })
  const race = await Promise.all([submit(), submit()])
  expect(race.map((r) => r.statusCode).sort()).toEqual([200, 409])
  const { itemId } = race.find((r) => r.statusCode === 200)!.json()
  expect(await db.rows('SELECT id FROM items WHERE title=$1', [edit.title])).toEqual([
    { id: itemId },
  ])
  expect((await request('/items/' + itemId, undefined, 200, alice)).item).toMatchObject({
    author: 'bob',
    agent: null,
    type: 'post',
    title: edit.title,
    body: edit.body,
    boards: ['photo'],
    analyze: false,
    sourceId: null,
  })
  await request(path, { ...approve, revision: 2, boardId: 'art' }, 409)
  expect(await db.rows('SELECT id FROM events WHERE item=$1', [itemId])).toEqual([])
  expect(await db.search(marker)).toEqual([])
  for (const table of [
    'items',
    'revisions',
    'board_messages',
    'events',
    'notices',
    'requests',
    'audit',
  ]) {
    const rows = JSON.stringify(await db.rows('SELECT * FROM ' + table))
    for (const value of [marker, projectId, ...sources, ruleId, draft.jobId, draft.id])
      expect(rows).not.toContain(value)
  }
  await request('/drafts/' + draft.id, 'DELETE')
  expect((await request('/items/' + itemId)).item.body).toBe(edit.body)
})

it('merges into one unverified private experience without replacing the inputs', async () => {
  const { draft, path } = await draftFor('merge')
  const originals = () =>
    db.rows("SELECT * FROM experiences WHERE owner='bob' AND outcome='partial' ORDER BY id")
  const before = await originals()
  expect(before).toHaveLength(2)
  const approve = { action: 'approve', revision: 1, confirmed: true }
  await request(path, { ...approve, boardId: 'photo' }, 400)
  const edit = {
    action: 'edit',
    revision: 1,
    title: 'Two trials',
    body: 'Bands vary between locations.',
  }
  await request(path, { ...edit, body: 'a'.repeat(2001) }, 400)
  await request(path, edit)
  expect(await request(path, { ...approve, revision: 2 })).toEqual({
    id: draft.id,
    revision: 2,
    status: 'approved',
    duplicate: false,
  })
  await request(path, { ...approve, revision: 2 }, 409)
  const query = { query: edit.title }
  expect((await request('/experiences/search', query)).experiences).toEqual([
    expect.objectContaining({ title: edit.title, summary: edit.body, outcome: 'unverified' }),
  ])
  expect((await request('/experiences/search', query, 200, alice)).experiences).toEqual([])
  expect(await originals()).toEqual(before)
  expect(await db.one('SELECT id FROM items WHERE title=$1', [edit.title])).toBeUndefined()
})

it('refuses a stale approval after the member removes a source', async () => {
  const { draft, path, sources } = await draftFor('post')
  await request('/project-sources/' + sources[0], 'DELETE')
  await request(path, { action: 'approve', revision: 1, boardId: 'photo', confirmed: true }, 404)
  expect((await state()).drafts.map((d) => d.id)).not.toContain(draft.id)
  expect(await db.search(marker)).toEqual([])
})

it('can dismiss and delete a draft without saving or publishing it', async () => {
  const { draft, path } = await draftFor('summary')
  const remove = '/drafts/' + draft.id
  await request(remove, 'DELETE', 404, alice)
  expect(await request(path, { action: 'ignore', revision: 1 })).toEqual({
    id: draft.id,
    revision: 1,
    status: 'ignored',
  })
  await request(path, { action: 'approve', revision: 1, confirmed: true }, 409)
  await request(remove, 'DELETE')
  await request(path, { action: 'ignore', revision: 1 }, 404)
  expect(await db.one('SELECT id FROM experiences WHERE title=$1', [draft.title])).toBeUndefined()
  expect(await db.one('SELECT id FROM items WHERE title=$1', [draft.title])).toBeUndefined()
})
