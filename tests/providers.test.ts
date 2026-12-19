import { afterEach, expect, it, vi } from 'vitest'
import {
  analyze,
  ask,
  ModelCallError,
  publicReply,
  UnsentRequest,
} from '../packages/agents/index.ts'

const key = 'fixture-credential-marker'
const message = 'fixture-prompt-marker'
const diagnostic = 'fixture-response-marker'
const call = () => ask({ key, demo: false, message, sources: [] })
const review = {
  item: { id: 'a', title: message, body: '', boards: [] },
  comments: [],
  boardIds: [],
}
const valid = { answer: 'Take a second picture.', draft: '', needsReview: true }

afterEach(() => vi.unstubAllGlobals())

async function checkError(
  run: () => Promise<unknown>,
  kind: ModelCallError['kind'],
  cost?: number,
) {
  const failure = await run().catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(ModelCallError)
  if (!(failure instanceof ModelCallError)) return
  expect(failure.kind).toBe(kind)
  expect(failure.cost).toBe(cost)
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
  { purpose: 'private', run: call },
  { purpose: 'maintenance', run: () => analyze({ ...review, key, demo: false }) },
  { purpose: 'public answer', run: () => publicReply(key, message, []) },
])('retains a reported zero on $purpose schema rejection', async ({ run }) => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      Response.json({
        choices: [{ message: { content: JSON.stringify({ answer: diagnostic, extra: true }) } }],
        usage: { cost: 0 },
      }),
    ),
  )
  await checkError(run, 'invalid_response', 0)
})

it('reports a provider HTTP error and its cost without forwarding diagnostic text', async () => {
  const response = Response.json({ error: diagnostic, usage: { cost: 0.001 } }, { status: 429 })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))
  await checkError(call, 'http', 0.001)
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
  })
  expect(fetch).not.toHaveBeenCalled()
})
