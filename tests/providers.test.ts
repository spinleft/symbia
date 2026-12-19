import { afterEach, expect, it, vi } from 'vitest'
import {
  analyze,
  ask,
  ModelCallError,
  publicReply,
  publicTokenReserve,
  type TokenUsage,
  UnsentRequest,
} from '../packages/agents/index.ts'

const key = 'fixture-credential-marker'
const message = 'fixture-prompt-marker'
const diagnostic = 'fixture-response-marker'
const call = () => ask({ key, demo: false, message, sources: [] })
const reply = () => publicReply(key, message, [])
const review = {
  item: { id: 'a', title: message, body: '', boards: [] },
  comments: [],
  boardIds: [],
}
const valid = { answer: 'Take a second picture.', draft: '', needsReview: true }
const answer = { answer: valid.answer }

function completion(usage: object, data: object = answer) {
  return Response.json({ usage, choices: [{ message: { content: JSON.stringify(data) } }] })
}

afterEach(() => vi.unstubAllGlobals())

async function checkError(
  run: () => Promise<unknown>,
  kind: ModelCallError['kind'],
  cost?: number,
  tokens?: TokenUsage,
) {
  const failure = await run().catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(ModelCallError)
  if (!(failure instanceof ModelCallError)) return
  expect(failure.kind).toBe(kind)
  expect(failure.cost).toBe(cost)
  expect(failure.tokens).toStrictEqual(tokens)
  expect(failure.cause).toBeUndefined()
  for (const marker of [key, message, diagnostic]) {
    expect(failure.stack + JSON.stringify(failure)).not.toContain(marker)
  }
  expect(fetch).toHaveBeenCalledOnce()
}

it.each([
  { stage: 'missing choices', payload: { error: diagnostic } },
  { stage: 'missing content', payload: { choices: [{ message: { refusal: diagnostic } }] } },
  { stage: 'broken JSON', payload: { choices: [{ message: { content: diagnostic } }] } },
  {
    stage: 'truncated output',
    payload: {
      choices: [{ finish_reason: 'length', message: { content: JSON.stringify(valid) } }],
    },
  },
])('keeps the known charge for $stage', async ({ payload }) => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ ...payload, usage: { cost: 0.003 } })),
  )
  await checkError(call, 'invalid_response', 0.003)
})

it.each([
  { purpose: 'private', run: call, tokens: undefined },
  {
    purpose: 'maintenance',
    run: () => analyze({ ...review, key, demo: false }),
    tokens: { total: 0 },
  },
  { purpose: 'public answer', run: reply, tokens: { total: 0 } },
])('retains a reported zero on $purpose schema rejection', async ({ run, tokens }) => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      Response.json({
        choices: [{ message: { content: JSON.stringify({ answer: diagnostic, extra: true }) } }],
        usage: { cost: 0, total_tokens: 0 },
      }),
    ),
  )
  await checkError(run, 'invalid_response', 0, tokens)
})

it('reports a provider HTTP error and its cost without forwarding diagnostic text', async () => {
  const response = Response.json({ error: diagnostic, usage: { cost: 0.001 } }, { status: 429 })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))
  await checkError(call, 'http', 0.001)
})

it('keeps public token counts on HTTP errors even with malformed cost', async () => {
  const usage = { cost: -1, prompt_tokens: 7, completion_tokens: 0, detail: diagnostic }
  const response = Response.json({ error: diagnostic, usage }, { status: 429 })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))
  await checkError(reply, 'http', undefined, { total: 7, prompt: 7, completion: 0 })
})

it.each([
  { reason: 'length', content: JSON.stringify(answer) },
  { reason: 'stop', content: diagnostic },
])('keeps both charges on unusable public output ($reason)', async ({ reason, content }) => {
  const usage = { cost: 0.003, total_tokens: 42 }
  const choices = [{ finish_reason: reason, message: { content } }]
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ usage, choices })))
  await checkError(reply, 'invalid_response', 0.003, { total: 42 })
})

it('counts each public token once, without exposing provider details or personal usage', async () => {
  const usage = {
    cost: 0.001,
    total_tokens: 100,
    prompt_tokens: 80,
    completion_tokens: 20,
    prompt_cache_hit_tokens: 30,
    completion_tokens_details: { reasoning_tokens: 5, extra: diagnostic },
  }
  const remote = vi
    .fn()
    .mockResolvedValueOnce(completion(usage))
    .mockResolvedValueOnce(completion(usage, valid))
  vi.stubGlobal('fetch', remote)
  const provider = {
    id: 'deepseek',
    name: 'DeepSeek',
    endpoint: 'https://inference.example.org/v1/chat/completions',
    models: ['fixture'],
    maxCost: 0.01,
  }
  expect(await publicReply(key, message, [], provider)).toStrictEqual({
    ...answer,
    cost: usage.cost,
    tokens: { total: 100, prompt: 80, completion: 20 },
  })
  expect(publicTokenReserve).toBe(16_384)
  expect(JSON.parse(remote.mock.calls[0][1].body).max_tokens).toBe(3_072)
  expect(await call()).not.toHaveProperty('tokens')
})

it('sums complete maintenance counts only when no total was reported', async () => {
  const data = await analyze({ ...review, key: null, demo: true })
  const usage = { prompt_tokens: 80, completion_tokens: 20 }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(completion(usage, data)))
  expect(await analyze({ ...review, key, demo: false })).toMatchObject({
    costKnown: false,
    tokens: { total: 100, prompt: 80, completion: 20 },
  })
})

it.each([
  { total_tokens: 0, cost: null },
  { total_tokens: 42, prompt_tokens: 12, cost: 'unknown' },
  { total_tokens: publicTokenReserve + 1, completion_tokens: 21 },
])('keeps a valid public total without a usable USD cost (%j)', async (usage) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(completion(usage)))
  expect(await reply()).toStrictEqual({
    ...answer,
    cost: undefined,
    tokens: { total: usage.total_tokens },
  })
})

it.each([
  { purpose: 'personal', run: call, data: valid, total_tokens: 7 },
  { purpose: 'public', run: reply, data: answer, total_tokens: -1 },
])(
  'still rejects malformed USD cost without usable $purpose metering',
  async ({ run, data, total_tokens }) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(completion({ cost: null, total_tokens }, data)),
    )
    await checkError(run, 'invalid_response')
  },
)

it.each([
  { total_tokens: -1 },
  { total_tokens: 0.5 },
  { total_tokens: '1', prompt_tokens: 0, completion_tokens: 1 },
  { total_tokens: null, prompt_tokens: 1, completion_tokens: 2 },
  { total_tokens: Number.MAX_SAFE_INTEGER + 1 },
  { prompt_tokens: Number.MAX_SAFE_INTEGER, completion_tokens: 1 },
  { prompt_tokens: 3 },
  { prompt_tokens: -1, completion_tokens: 2 },
  { total_tokens: 1, completion_tokens: 2 },
  { total_tokens: 4, prompt_tokens: 1, completion_tokens: 2 },
])('ignores invalid or incomplete token usage without losing USD cost (%j)', async (usage) => {
  const cost = 0.003
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(completion({ ...usage, cost })))
  expect(await reply()).toStrictEqual({ ...answer, cost })
})

it.each([
  { kind: 'http', reply: () => new Response(diagnostic, { status: 502 }) },
  { kind: 'invalid_response', reply: () => new Response(diagnostic) },
  { kind: 'invalid_response', reply: () => Response.json({ usage: { cost: -1 } }) },
  { kind: 'timeout', reply: () => Promise.reject(new DOMException(diagnostic, 'TimeoutError')) },
  { kind: 'network', reply: () => Promise.reject(new TypeError(key + message + diagnostic)) },
] as const)('classifies $kind without retrying or assuming a cost', async ({ kind, reply }) => {
  vi.stubGlobal('fetch', vi.fn(reply))
  await checkError(call, kind)
})

it('distinguishes local rejection and deterministic demo responses from sent requests', async () => {
  vi.stubGlobal('fetch', vi.fn())
  await expect(ask({ key: null, demo: false, message, sources: [] })).rejects.toBeInstanceOf(
    UnsentRequest,
  )
  await expect(publicReply(key, message.repeat(1000), [])).rejects.toBeInstanceOf(UnsentRequest)
  const personal = await ask({
    key: null,
    demo: true,
    sources: [],
    summarize: true,
    message: '我放慢快门后，夜景照片的横纹变淡了。',
  })
  expect(personal).toMatchObject({ cost: 0, experience: { outcome: 'partial' } })
  expect(await analyze({ ...review, key: null, demo: true })).toMatchObject({
    cost: 0,
    costKnown: true,
    tokens: { total: 0 },
  })
  expect(fetch).not.toHaveBeenCalled()
})
