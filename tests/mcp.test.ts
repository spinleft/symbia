import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'
import { createSymbiaMcp } from '../apps/mcp/index.ts'

const tools = [
  'experience_policy',
  'search_experiences',
  'save_experience',
  'search_knowledge',
  'search_practices',
  'get_knowledge',
  'find_similar_cases',
  'submit_question',
  'submit_contribution',
  'report_outcome',
  'challenge_claim',
  'subscribe_question',
  'list_tasks',
  'claim_task',
  'submit_task_result',
]

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!()
})

async function fixture(
  token?: string,
  response?: () => Response,
  options: { noRetention?: boolean; experiencesOnly?: boolean; attempts?: boolean } = {},
) {
  const requests: {
    url: string
    method?: string
    headers: Headers
    body?: unknown
    redirect?: string
  }[] = []
  const server = createSymbiaMcp({
    ...options,
    token,
    request: async (url, init) => {
      requests.push({
        url: String(url),
        method: init?.method,
        headers: new Headers(init?.headers),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
        redirect: init?.redirect,
      })
      return response?.() ?? Response.json({ items: [{ id: 'a' }, { id: 'b' }] })
    },
  })
  const client = new Client({ name: 'symbia-test', version: '1' })
  const [left, right] = InMemoryTransport.createLinkedPair()
  cleanup.push(async () => {
    await client.close()
    await server.close()
  })
  await server.connect(right)
  await client.connect(left)
  const call = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: args })
  return { requests, client, call }
}

describe('Symbia MCP bridge', () => {
  it('starts a real stdio process and advertises all tools without site credentials', async () => {
    const client = new Client({ name: 'symbia-test', version: '1' })
    const entry = fileURLToPath(new URL('../apps/mcp/index.ts', import.meta.url))
    cleanup.push(() => client.close())
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--import', 'tsx', entry],
        env: { SYMBIA_URL: 'http://localhost:3000' },
      }),
    )
    const list = (await client.listTools()).tools
    expect(list.map((t) => t.name).sort()).toEqual([...tools].sort())
    expect(list.filter((t) => t.annotations?.readOnlyHint)).toHaveLength(7)
  })

  it('preflights without content, fails closed and never uploads blocked summaries', async () => {
    const note = {
      title: 'Flicker',
      summary: 'A slower shutter reduced stripes.',
      outcome: 'partial',
    }
    const local = await fixture('test', undefined, { noRetention: true, experiencesOnly: true })
    expect((await local.client.listTools()).tools.map((t) => t.name).sort()).toEqual([
      'experience_policy',
      'save_experience',
      'search_experiences',
    ])
    expect((await local.call('experience_policy')).structuredContent).toMatchObject({ mode: 'off' })
    expect((await local.call('save_experience', note)).isError).toBe(true)
    expect(local.requests).toHaveLength(0)
    const remote = await fixture('test', () => Response.json({ mode: 'off', canWrite: true }))
    expect(
      (await remote.call('save_experience', { ...note, summary: 'password=redacted' })).isError,
    ).toBe(true)
    expect(
      (await remote.call('save_experience', { ...note, conversation: 'invalid' })).isError,
    ).toBe(true)
    expect(remote.requests).toHaveLength(0)
    expect((await remote.call('save_experience', note)).isError).toBe(true)
    expect(remote.requests).toHaveLength(1)
    expect(remote.requests[0]).toMatchObject({
      url: 'http://localhost:3000/api/v1/experiences/mode',
      method: 'GET',
      body: undefined,
    })
  })

  it('enables attempt tools only by request and blocks private writes before upload', async () => {
    const trial = { itemId: 'k-night', usedVersion: 1, conditions: 'LED' }
    const record = { id: 'a', expectedRevision: 1, outcome: 'partial' }
    const locked = await fixture('test', undefined, { attempts: true, noRetention: true })
    const advertised = (await locked.client.listTools()).tools.map((t) => t.name).sort()
    expect(advertised).toEqual(
      [...tools, 'start_attempt', 'find_attempts', 'record_attempt'].sort(),
    )
    expect((await locked.call('start_attempt', trial)).isError).toBe(true)
    expect((await locked.call('record_attempt', record)).isError).toBe(true)
    expect(locked.requests).toHaveLength(0)
    await locked.call('find_attempts', { query: 'private-query' })
    expect(locked.requests).toMatchObject([
      {
        url: 'http://localhost:3000/api/v1/attempts/search',
        method: 'POST',
        body: { query: 'private-query' },
      },
    ])
    const legacy = await fixture('test', undefined, { attempts: true, experiencesOnly: true })
    expect((await legacy.client.listTools()).tools).toHaveLength(3)
    const stopped = await fixture('test', () => Response.json({ canWrite: false }), {
      attempts: true,
    })
    await stopped.call('record_attempt', { ...record, id: '../x' })
    await stopped.call('start_attempt', { ...trial, expected: 'password=1234' })
    await stopped.call('start_attempt', { ...trial, conversation: 'private' })
    expect(stopped.requests).toHaveLength(0)
    expect((await stopped.call('record_attempt', record)).isError).toBe(true)
    expect(stopped.requests).toMatchObject([
      { url: 'http://localhost:3000/api/v1/attempts/mode', method: 'GET', body: undefined },
    ])
    const allowed = await fixture('test', () => Response.json({ canWrite: true }), {
      attempts: true,
    })
    await allowed.call('start_attempt', { ...trial, idempotencyKey: 'plan' })
    await allowed.call('record_attempt', { ...record, idempotencyKey: 'report' })
    expect(allowed.requests[1].body).toEqual(trial)
    expect(allowed.requests[1].headers.get('idempotency-key')).toBe('plan')
    expect(allowed.requests[3]).toMatchObject({
      url: 'http://localhost:3000/api/v1/attempts/a/record',
      body: { expectedRevision: 1, outcome: 'partial' },
    })
    expect(allowed.requests[3].headers.get('idempotency-key')).toBe('report')
  })

  it('allows anonymous reads, escapes queries and filters the current case', async () => {
    const { requests, call } = await fixture()
    const query = '摄影 & lamp?'
    const found = await call('search_knowledge', { query })
    expect(found.structuredContent).toEqual({ items: [{ id: 'a' }, { id: 'b' }] })
    expect(requests[0].url).toBe(
      'http://localhost:3000/api/v1/search?q=' + encodeURIComponent(query),
    )
    expect(requests[0].headers.has('authorization')).toBe(false)
    const other = await call('find_similar_cases', { query, excludeId: 'a' })
    expect(other.structuredContent).toEqual({ items: [{ id: 'b' }] })
    await call('get_knowledge', { itemId: 'k-123' })
    await call('list_tasks')
    expect(requests.slice(2).map((r) => new URL(r.url).pathname)).toEqual([
      '/api/v1/items/k-123',
      '/api/v1/tasks',
    ])
    expect(requests.every((r) => r.method === 'GET' && r.redirect === 'error')).toBe(true)
    expect((await call('claim_task', { taskId: 't' })).isError).toBe(true)
    expect(requests).toHaveLength(4)
  })

  it('maps public contributions, outcomes, subscriptions and volunteer work to the REST contract', async () => {
    const { requests, call } = await fixture('local-test-token')
    const question = { title: 'Bands under lights?', boards: ['photo', 'tech'], automatic: true }
    const entry = {
      type: 'knowledge',
      title: 'Check the shutter',
      boards: ['photo'],
      body: 'Compare settings.',
      sourceId: 'q',
    }
    const writes: [string, Record<string, unknown>, string, unknown][] = [
      ['submit_question', question, '/items', { ...question, type: 'question', body: '' }],
      ['submit_contribution', entry, '/items', entry],
      [
        'report_outcome',
        { itemId: 'k', outcome: 'partial', automatic: true },
        '/outcomes',
        { itemId: 'k', outcome: 'partial', automatic: true, body: '' },
      ],
      [
        'challenge_claim',
        { itemId: 'k', body: 'Different lamps gave a different result.' },
        '/outcomes',
        { itemId: 'k', body: 'Different lamps gave a different result.', outcome: 'challenge' },
      ],
      [
        'subscribe_question',
        { itemId: 'q', enabled: true },
        '/marks',
        { kind: 'subscribe', target: 'q', enabled: true },
      ],
      ['claim_task', { taskId: 't' }, '/tasks/t/claim', {}],
      [
        'submit_task_result',
        { taskId: 't', result: 'Checked.', challenge: false },
        '/tasks/t/submit',
        { result: 'Checked.', challenge: false },
      ],
    ]
    for (const [name, args, path, body] of writes) {
      const reply = await call(name, { ...args, idempotencyKey: 'test-' + name })
      expect(reply.isError, name).toBeFalsy()
      const req = requests.at(-1)!
      expect(req.url).toBe('http://localhost:3000/api/v1' + path)
      expect(req.method).toBe('POST')
      expect(req.headers.get('authorization')).toBe('Bearer local-test-token')
      expect(req.headers.get('idempotency-key')).toBe('test-' + name)
      expect(req.body).toEqual(body)
    }
  })

  it('blocks extra automatic data and unsafe path segments before network access', async () => {
    const { requests, call } = await fixture('test')
    const question = { title: 'Public question', boards: ['tech'], automatic: true }
    const answer = { itemId: 'k', outcome: 'success', automatic: true }
    expect((await call('submit_question', { ...question, body: 'private' })).isError).toBe(true)
    expect(
      (await call('submit_question', { ...question, rawConversation: 'private' })).isError,
    ).toBe(true)
    expect((await call('report_outcome', { ...answer, source: 'private' })).isError).toBe(true)
    expect((await call('report_outcome', { ...answer, outcome: 'challenge' })).isError).toBe(true)
    expect((await call('get_knowledge', { itemId: '../admin' })).isError).toBe(true)
    expect(requests).toHaveLength(0)
    for (const url of [
      'http://example.org',
      'https://a:b@example.org',
      'https://example.org/api/v1',
    ]) {
      expect(() => createSymbiaMcp({ url })).toThrow()
    }
  })

  it('returns recoverable API errors without exposing the bearer or retrying writes', async () => {
    const { requests, call } = await fixture('secret123', () =>
      Response.json({ error: 'Permission denied for secret123' }, { status: 403 }),
    )
    const reply = await call('claim_task', { taskId: 't' })
    expect(reply.isError).toBe(true)
    expect(JSON.stringify(reply)).toContain('403')
    expect(JSON.stringify(reply)).not.toContain('secret123')
    expect(requests).toHaveLength(1)
  })
})
