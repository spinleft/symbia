import { z } from 'zod'
import { openRouter, type ModelProvider } from './providers.ts'
import type { Output, TokenUsage } from './contracts.ts'

const publicInputBytes = 13_000
// Leave room for four full-length Chinese notes, instructions and the draft schema.
const personalInputBytes = 33_480
const deepSeekCompletionTokens = 3_072
// Allow one token per input byte plus headroom for the provider's chat template.
export const publicTokenReserve = publicInputBytes + deepSeekCompletionTokens + 312
export const personalTokenReserve = personalInputBytes + deepSeekCompletionTokens + 312

// Rejection before fetch is the only case where no provider charge is possible.
export class UnsentRequest extends Error {}

type FailureKind = 'timeout' | 'network' | 'http' | 'invalid_response'

// Never attach a provider message, response body, prompt, secret or underlying error.
export class ModelCallError extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly cost: number | undefined = undefined,
    readonly tokens?: TokenUsage,
  ) {
    super(kind === 'invalid_response' ? 'invalid_model_response' : 'model_' + kind)
    this.name = 'ModelCallError'
  }
}

type Call<T> = {
  key: string | null
  model?: string
  provider?: ModelProvider
  system: string
  input: unknown
  output: Output<T>
}

const costFields = z.object({
  usage: z.object({ cost: z.number().nonnegative().optional() }).optional(),
})
const count = z.int().nonnegative().optional()
const tokenFields = z.object({
  usage: z.object({ total_tokens: count, prompt_tokens: count, completion_tokens: count }),
})

function readTokens(raw: unknown): TokenUsage | undefined {
  const parsed = tokenFields.safeParse(raw)
  if (!parsed.success) return
  // Cache hits and reasoning tokens are already included in the provider's counts.
  const {
    total_tokens: total,
    prompt_tokens: prompt,
    completion_tokens: completion,
  } = parsed.data.usage
  if (prompt !== undefined && completion !== undefined) {
    const sum = prompt + completion
    if (!Number.isSafeInteger(sum) || (total !== undefined && total !== sum)) return
    return { total: total ?? sum, prompt, completion }
  }
  if (total === undefined || (prompt ?? completion ?? 0) > total) return
  return { total }
}

const responseFields = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string() }),
        finish_reason: z.string().nullish(),
      }),
    )
    .nonempty(),
})

function timedOut(signal: AbortSignal, error: unknown) {
  return (
    signal.aborted ||
    (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
  )
}

async function readCompletion<T>(
  response: Response,
  signal: AbortSignal,
  fields: z.ZodType<T>,
  meterTokens: boolean,
) {
  let raw: unknown
  try {
    raw = await response.json()
  } catch (error) {
    if (!response.ok) throw new ModelCallError('http')
    if (timedOut(signal, error)) throw new ModelCallError('timeout')
    throw new ModelCallError(error instanceof TypeError ? 'network' : 'invalid_response')
  }

  // Even an error or truncation can carry a bill. Validate USD and tokens independently.
  const billing = costFields.safeParse(raw)
  const cost = billing.data?.usage?.cost
  const tokens = meterTokens ? readTokens(raw) : undefined
  if (!response.ok) throw new ModelCallError('http', cost, tokens)
  if (!billing.success && !tokens) throw new ModelCallError('invalid_response')
  try {
    const { message, finish_reason } = responseFields.parse(raw).choices[0]
    if (finish_reason && finish_reason !== 'stop') throw new Error()
    const data = fields.parse(JSON.parse(message.content))
    return { data, cost, tokens }
  } catch {
    throw new ModelCallError('invalid_response', cost, tokens)
  }
}

// A single attempt. The caller owns consent, budget reservations and retry policy.
export async function invoke<T>({
  key,
  system,
  input,
  output,
  provider = openRouter,
  model = provider.models[0],
}: Call<T>) {
  const { purpose, schema, fields } = output
  const isPublic = purpose !== 'private'
  const personalDeepSeek = provider.personalTokens === true
  if (personalDeepSeek && (isPublic || provider.id !== 'personal-deepseek'))
    throw new UnsentRequest('unsupported_provider')
  if (!key) throw new UnsentRequest('model_not_connected')
  if (!provider.models.includes(model)) throw new UnsentRequest('unsupported_model')
  let content: string
  try {
    content = JSON.stringify(input)
  } catch {
    throw new UnsentRequest('invalid_model_input')
  }
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content },
  ]
  // OpenRouter max_price is in $/million tokens. For public work the input
  // byte ceiling and completion cap leave headroom inside a $0.01 reservation.
  const inputLimit = isPublic ? publicInputBytes : personalDeepSeek ? personalInputBytes : 90_000
  if (Buffer.byteLength(JSON.stringify([messages, schema])) > inputLimit) {
    throw new UnsentRequest('analysis_too_large')
  }
  const router = provider.id === openRouter.id
  const deepSeek = personalDeepSeek || (isPublic && provider.id === 'deepseek')
  const request = {
    model,
    messages,
    // Some gateways still count reasoning against the completion limit
    // even when disabled. Leave room for the structured maintenance output.
    ...(deepSeek ? { thinking: { type: 'disabled' } } : {}),
    temperature: 0.2,
    max_tokens: deepSeek ? deepSeekCompletionTokens : isPublic ? 900 : 1500,
    provider: router
      ? {
          require_parameters: true,
          data_collection: 'deny',
          max_price: { prompt: 0.5, completion: isPublic ? 1.5 : 2, request: 0 },
        }
      : undefined,
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: isPublic ? 'community_' + purpose : 'private_assistant',
        strict: true,
        schema,
      },
    },
  }
  const signal = AbortSignal.timeout(deepSeek ? 75_000 : 40_000)
  let response: Response
  try {
    response = await fetch(provider.endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
        ...(router ? { 'X-OpenRouter-Title': 'Symbia' } : {}),
      },
      signal,
      redirect: 'error',
      body: JSON.stringify(request),
    })
  } catch (error) {
    throw new ModelCallError(timedOut(signal, error) ? 'timeout' : 'network')
  }
  return readCompletion(response, signal, fields, isPublic || personalDeepSeek)
}
