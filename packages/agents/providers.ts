import { isIP } from 'node:net'
import { z } from 'zod'

/** Only operator configuration can specify an endpoint. Clients select an ID. */
export const compatible = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),
  name: z.string().trim().min(1).max(60),
  endpoint: z
    .string()
    .max(512)
    .refine((value) => {
      if (!URL.canParse(value)) return false
      const url = new URL(value)
      return (
        url.href === value &&
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        !/[?#]/.test(value) &&
        !isIP(url.hostname) &&
        !url.hostname.startsWith('[') &&
        url.hostname.includes('.') &&
        !/\.(localhost|local|internal)$|\.$/i.test(url.hostname)
      )
    }),
  models: z.array(z.string().trim().min(1).max(100)).min(1).max(50),
  // USD ceiling guaranteed by the operator's endpoint for one interactive call.
  maxCost: z.number().min(0.00000001).max(10000),
})
// Only a dedicated server connection can opt in. Compatible provider JSON
// accepts neither this marker nor a zero USD ceiling.
export type ModelProvider = z.infer<typeof compatible> & { personalTokens?: true }

export const models = ['qwen/qwen3-30b-a3b-instruct-2507', 'openai/gpt-4.1-mini']
export const openRouter: ModelProvider = {
  id: 'openrouter',
  name: 'OpenRouter',
  endpoint: 'https://openrouter.ai/api/v1/chat/completions',
  models,
  maxCost: 0.05,
}

export function allowedProviders(input: unknown): ModelProvider[] {
  const parsed = z.array(compatible).max(32).safeParse(input)
  if (!parsed.success) throw new Error('Invalid MODEL_PROVIDERS_JSON')
  const ids = new Set(['demo', openRouter.id])
  for (const provider of parsed.data) {
    if (ids.has(provider.id)) throw new Error('Duplicate model provider')
    ids.add(provider.id)
  }
  return [openRouter, ...parsed.data]
}
