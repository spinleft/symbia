import { compatible } from '../../packages/agents/providers.ts'
import { officialReserve, type Runtime } from './budget.ts'

// Operator-only credentials. Never register this connection in the member picker.
// Selecting any DeepSeek setting disables the legacy OpenRouter path, even if
// the dedicated key is subsequently removed.
export function publicInference(
  env: Record<string, string | undefined>,
  demo: boolean,
): Pick<Runtime, 'publicKey' | 'publicProvider'> {
  if (demo) return { publicKey: '' }
  const base = env.PUBLIC_LLM_BASE_URL?.trim()
  const model = env.PUBLIC_LLM_MODEL?.trim()
  const key = env.PUBLIC_LLM_API_KEY?.trim()
  if (!base && !model && !key) return { publicKey: env.OPENROUTER_API_KEY?.trim() ?? '' }
  if (!base || !model || /[\r\n]/.test(key ?? ''))
    throw Error(
      'Configure PUBLIC_LLM_BASE_URL and PUBLIC_LLM_MODEL with a dedicated PUBLIC_LLM_API_KEY',
    )
  const root = base.replace(/\/+$/, '')
  const endpoint = root.endsWith('/v1') ? root + '/chat/completions' : root + '/v1/chat/completions'
  const provider = compatible.safeParse({
    id: 'deepseek',
    name: 'DeepSeek',
    endpoint,
    models: [model],
    maxCost: officialReserve,
  })
  if (!provider.success || root.endsWith('/chat/completions'))
    throw Error('Invalid public LLM configuration. Use an HTTPS base URL and a single model ID.')
  return { publicKey: key ?? '', publicProvider: provider.data }
}
