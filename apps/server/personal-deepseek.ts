import { createHash } from 'node:crypto'
import { personalTokenReserve } from '../../packages/agents/index.ts'
import { compatible, type ModelProvider } from '../../packages/agents/providers.ts'
import type { DB } from '../../packages/database/index.ts'
import { check } from '../../packages/domain/index.ts'
import type { personalTokenSettings } from '../../packages/protocol/index.ts'
import { lockOwner } from './account.ts'
import { pauseRules } from './automation-data.ts'
import { personalUsage } from './budget.ts'
import type { Connection } from './connections.ts'

export const personalDeepSeekId = 'personal-deepseek'

export type PersonalDeepSeek = {
  owner: string
  provider: ModelProvider
  key: string
  maxMonthlyLimit: number
}

// Provisioning is independent of the member's role and of every PUBLIC_*
// variable. Neither being promoted to admin nor a browser-supplied URL grants access.
export function personalDeepSeek(
  env: Record<string, string | undefined>,
  demo: boolean,
): PersonalDeepSeek | undefined {
  if (demo) return
  const githubId = env.PERSONAL_DEEPSEEK_GITHUB_ID?.trim()
  const cap = env.PERSONAL_DEEPSEEK_BUDGET_TOKENS?.trim()
  const key = env.PERSONAL_DEEPSEEK_API_KEY?.trim()
  const base = env.PERSONAL_DEEPSEEK_BASE_URL?.trim()
  const model = env.PERSONAL_DEEPSEEK_MODEL?.trim()
  if (!cap || cap === '0') return
  if (
    !/^\d+$/.test(cap) ||
    !Number.isSafeInteger(Number(cap)) ||
    Number(cap) < personalTokenReserve
  )
    throw Error('Invalid PERSONAL_DEEPSEEK_BUDGET_TOKENS')
  if (
    !githubId ||
    !/^[1-9]\d{0,19}$/.test(githubId) ||
    !key ||
    !/^[!-~]{1,2048}$/.test(key) ||
    !base ||
    !model
  )
    throw Error('Provide a dedicated PERSONAL_DEEPSEEK_GITHUB_ID, BASE_URL, MODEL and API_KEY')
  const root = base.replace(/\/+$/, '')
  const endpoint = root.endsWith('/v1') ? root + '/chat/completions' : root + '/v1/chat/completions'
  const target = compatible
    .pick({ endpoint: true, models: true })
    .safeParse({ endpoint, models: [model] })
  if (!target.success || root.endsWith('/chat/completions'))
    throw Error('Invalid PERSONAL_DEEPSEEK_BASE_URL or model')
  return {
    owner: 'gh-' + githubId,
    provider: {
      id: personalDeepSeekId,
      name: 'DeepSeek',
      ...target.data,
      maxCost: 0,
      personalTokens: true,
    },
    maxMonthlyLimit: Number(cap),
    key,
  }
}

export function managedDeepSeek(db: DB, config?: PersonalDeepSeek) {
  // This binding survives changes to a spending limit. Replacing the credential,
  // recipient or model requires a fresh review of any old rules.
  const binding = config
    ? createHash('sha256')
        .update(JSON.stringify([config.owner, config.provider, config.key]))
        .digest('hex')
    : undefined
  async function settings(t: DB, owner: string, lock: boolean) {
    if (!config || config.owner !== owner) return null
    const row = await t.one(
      'SELECT monthly_limit,enabled,revision,settings_revision FROM personal_token_settings WHERE owner=$1' +
        (lock ? ' FOR UPDATE' : ''),
      [owner],
    )
    return {
      // Pin the browser's last view of the destination and limits without
      // exposing any credential-derived data. The grant has its own lifetime.
      settingsVersion: createHash('sha256')
        .update(
          JSON.stringify([
            owner,
            config.provider,
            config.maxMonthlyLimit,
            row?.settings_revision ?? '0',
          ]),
        )
        .digest('hex'),
      enabled: row?.enabled ?? true,
      monthlyLimit: Math.min(
        Number(row?.monthly_limit ?? config.maxMonthlyLimit),
        config.maxMonthlyLimit,
      ),
      revision: row?.revision ?? '1',
    }
  }
  return {
    async load(t: DB, owner: string, lock: boolean): Promise<Connection | null> {
      const policy = await settings(t, owner, lock)
      if (!config || !policy?.enabled) return null
      return {
        id: personalDeepSeekId,
        key: config.key,
        provider: config.provider,
        monthlyLimit: policy.monthlyLimit,
        settingsVersion: policy.settingsVersion,
        credentialVersion: binding,
        revision: binding + '/' + policy.revision,
      }
    },
    async list(owner: string) {
      const policy = await settings(db, owner, false)
      if (!config || !policy) return []
      const usage = await personalUsage(db, owner, 'tokens')
      return [
        {
          id: personalDeepSeekId,
          name: config.provider.name,
          provider: personalDeepSeekId,
          host: new URL(config.provider.endpoint).host,
          models: config.provider.models,
          ready: policy.enabled,
          managed: true,
          settingsVersion: policy.settingsVersion,
          unit: 'tokens' as const,
          reservation: personalTokenReserve,
          maxMonthlyLimit: config.maxMonthlyLimit,
          monthlyLimit: policy.monthlyLimit,
          spent: usage.get(personalDeepSeekId) ?? 0,
        },
      ]
    },
    async update(owner: string, input?: typeof personalTokenSettings._output) {
      check(config && config.owner === owner, 404, 'Connection unavailable')
      return db.tx(async (t) => {
        await lockOwner(t, owner)
        const old = await settings(t, owner, true)
        check(old, 404, 'Connection unavailable')
        check(
          !input || input.settingsVersion === old.settingsVersion,
          409,
          'Personal budget changed. Refresh and try again.',
        )
        const { monthlyLimit, enabled } = input ?? {
          monthlyLimit: old.monthlyLimit,
          enabled: false,
        }
        check(
          Number.isSafeInteger(monthlyLimit) &&
            monthlyLimit >= personalTokenReserve &&
            monthlyLimit <= config.maxMonthlyLimit,
          400,
          'Invalid personal Token limit',
        )
        if (old.enabled === enabled && old.monthlyLimit === monthlyLimit) return { ok: true }
        await t.rows(
          `INSERT INTO personal_token_settings(owner,monthly_limit,enabled)
          VALUES($1,$2,$3) ON CONFLICT(owner) DO UPDATE SET monthly_limit=excluded.monthly_limit,
          enabled=excluded.enabled,settings_revision=personal_token_settings.settings_revision+1,
          revision=personal_token_settings.revision+
          CASE WHEN personal_token_settings.enabled<>excluded.enabled THEN 1 ELSE 0 END`,
          [owner, monthlyLimit, enabled],
        )
        if (!enabled) await pauseRules(t, owner, 'connection', undefined, personalDeepSeekId)
        return { ok: true }
      })
    },
  }
}
