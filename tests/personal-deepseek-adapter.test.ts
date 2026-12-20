import { afterEach, expect, it, vi } from 'vitest'
import {
  ask,
  draftAutomation,
  ModelCallError,
  personalTokenReserve,
  publicReply,
  UnsentRequest,
} from '../packages/agents/index.ts'
import { allowedProviders, type ModelProvider } from '../packages/agents/providers.ts'

const provider: ModelProvider = {
  id: 'personal-deepseek',
  name: 'DeepSeek',
  endpoint: 'https://personal.example.org/v1/chat/completions',
  models: ['fixture-model'],
  maxCost: 0,
  personalTokens: true,
}
const connection = { key: 'fixture-personal-key', provider, model: provider.models[0] }
const query = { ...connection, demo: false, message: '夜景拍摄时怎么排查条纹？', sources: [] }
const answer = { answer: '对照两次曝光。', draft: '如何比较不同曝光设置？', needsReview: false }
const draft = { title: '观察', body: '条纹变浅。' }

function completion(data: object, usage: object, finish_reason = 'stop') {
  const message = { content: JSON.stringify(data), reasoning_content: 'internal reasoning' }
  return Response.json({ choices: [{ message, finish_reason }], usage })
}

afterEach(() => vi.unstubAllGlobals())

it('meters personal and volunteer answers without double counting reasoning or cached input', async () => {
  const usage = {
    prompt_tokens: 80,
    completion_tokens: 20,
    prompt_cache_hit_tokens: 35,
    completion_tokens_details: { reasoning_tokens: 12 },
  }
  const remote = vi
    .fn()
    .mockResolvedValueOnce(completion(answer, usage))
    .mockResolvedValueOnce(completion(answer, { cost: 0, total_tokens: 0 }))
  vi.stubGlobal('fetch', remote)
  const personal = await ask({ ...query, summarize: true })
  expect(personal).toMatchObject({ ...answer, tokens: { total: 100, prompt: 80, completion: 20 } })
  expect(personal.cost).toBeUndefined()
  expect(JSON.stringify(personal)).not.toContain('internal reasoning')
  const volunteer = await ask({ ...query, summarize: true, task: '核对证据' })
  expect(volunteer).toMatchObject({ draft: '', needsReview: true, cost: 0, tokens: { total: 0 } })
  expect(remote).toHaveBeenCalledTimes(2)
  for (const [index, [url, init]] of remote.mock.calls.entries()) {
    expect(url).toBe(provider.endpoint)
    expect(init.headers.Authorization).toBe('Bearer ' + connection.key)
    expect(init.headers).not.toHaveProperty('X-OpenRouter-Title')
    expect(init.redirect).toBe('error')
    expect(init.body).not.toContain(connection.key)
    const request = JSON.parse(init.body)
    expect(request).toMatchObject({
      model: connection.model,
      thinking: { type: 'disabled' },
      max_tokens: 3_072,
      response_format: { type: 'json_schema', json_schema: { strict: true } },
    })
    expect(request).not.toHaveProperty('provider')
    const fields = request.response_format.json_schema.schema.required
    expect(fields).toEqual(['answer', 'draft', 'needsReview', ...(index ? [] : ['experience'])])
  }
})

it('fits four complete Chinese notes and sends only approved draft fields', async () => {
  const source = { title: '夜'.repeat(140), body: '灯'.repeat(2400) }
  const sources = Array(4).fill({ ...source, id: 'hidden-note-id' })
  const remote = vi.fn().mockResolvedValueOnce(completion(draft, { cost: null, total_tokens: 50 }))
  vi.stubGlobal('fetch', remote)
  const result = await draftAutomation({ ...connection, action: 'merge', sources })
  expect(result).toStrictEqual({ ...draft, cost: undefined, tokens: { total: 50 } })
  const request = JSON.parse(remote.mock.calls[0][1].body)
  expect(request.max_tokens).toBe(3_072)
  expect(request.response_format.json_schema.schema.required).toEqual(['title', 'body'])
  expect(JSON.parse(request.messages[1].content)).toEqual({ sources: Array(4).fill(source) })
  expect(personalTokenReserve).toBe(36_864)
})

it('rejects oversized private inputs and public dispatch before sending', async () => {
  vi.stubGlobal('fetch', vi.fn())
  const history = Array(6).fill({ role: 'user', content: '灯'.repeat(1200) })
  await expect(ask({ ...query, history, message: '灯'.repeat(4000) })).rejects.toBeInstanceOf(
    UnsentRequest,
  )
  await expect(publicReply(connection.key, query.message, [], provider)).rejects.toBeInstanceOf(
    UnsentRequest,
  )
  expect(fetch).not.toHaveBeenCalled()
})

it('does not enable token metering based on a compatible provider ID', async () => {
  expect(() => allowedProviders([{ ...provider, maxCost: 0.01 }])).toThrow()
  const { personalTokens, ...config } = provider
  const [, compatible] = allowedProviders([{ ...config, maxCost: 0.01 }])
  const remote = vi.fn().mockResolvedValueOnce(completion(answer, { cost: 0.001, total_tokens: 7 }))
  vi.stubGlobal('fetch', remote)
  expect(await ask({ ...query, provider: compatible })).not.toHaveProperty('tokens')
  const request = JSON.parse(remote.mock.calls[0][1].body)
  expect(request.max_tokens).toBe(1500)
  expect(request).not.toHaveProperty('thinking')
})

it.each([
  { kind: 'invalid_response', reply: () => completion(draft, { total_tokens: 42 }, 'length') },
  {
    kind: 'invalid_response',
    reply: () => completion({ ...draft, publish: true }, { cost: 0, total_tokens: 42 }),
  },
  {
    kind: 'http',
    reply: () => Response.json({ usage: { total_tokens: 42 } }, { status: 429 }),
  },
])('retains actual usage on $kind without retrying', async ({ kind, reply }) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(reply()))
  const call = draftAutomation({ ...connection, action: 'post', sources: [draft] })
  await expect(call).rejects.toBeInstanceOf(ModelCallError)
  await expect(call).rejects.toMatchObject({ kind, tokens: { total: 42 } })
  expect(fetch).toHaveBeenCalledOnce()
})
