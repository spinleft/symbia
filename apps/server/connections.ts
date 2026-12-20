import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import {
  allowedProviders,
  openRouter,
  type ModelProvider,
} from '../../packages/agents/providers.ts'
import type { DB } from '../../packages/database/index.ts'
import { check } from '../../packages/domain/index.ts'
import type { connectionSchema } from '../../packages/protocol/index.ts'
import { personalUsage } from './budget.ts'
import { personalTokenReserve } from '../../packages/agents/index.ts'
import { managedDeepSeek, personalDeepSeekId, type PersonalDeepSeek } from './personal-deepseek.ts'

// Keep the original AAD for existing authorizations. Additional keys are bound
// to the exact account, connection and provider configuration at grant time.
const legacy = (owner: string) => 'symbia/openrouter/v1/' + owner
const binding = (owner: string, id: string, provider: ModelProvider) =>
  'symbia/connection/v1/' +
  JSON.stringify([owner, id, provider.id, provider.endpoint, provider.maxCost])

function seal(master: Buffer, aad: string, secret: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', master, iv)
  cipher.setAAD(Buffer.from(aad))
  const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
}

function open(master: Buffer, aad: string, encrypted: string) {
  try {
    const bytes = Buffer.from(encrypted, 'base64')
    const cipher = createDecipheriv('aes-256-gcm', master, bytes.subarray(0, 12))
    cipher.setAAD(Buffer.from(aad))
    cipher.setAuthTag(bytes.subarray(12, 28))
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

export interface Connection {
  id: string
  key: string | null
  provider: ModelProvider
  monthlyLimit: number | null
  revision: string
  credentialVersion?: string
  settingsVersion?: string
}

export function connectionBudget(grant: Connection) {
  return grant.provider.personalTokens
    ? { unit: 'tokens' as const, reservation: personalTokenReserve }
    : { unit: 'usd' as const, reservation: grant.provider.maxCost }
}

type Row = {
  id: string
  name: string
  provider: string
  encrypted: string
  monthly_limit: string | null
}
const oldFields =
  "SELECT 'openrouter' AS id, 'OpenRouter' AS name, 'openrouter' AS provider, encrypted, NULL::numeric AS monthly_limit FROM auth_router WHERE owner_id=$1"
const newFields =
  'SELECT id,name,provider,encrypted,monthly_limit FROM auth_connections WHERE owner_id=$1'

export function modelConnections(
  db: DB,
  master: Buffer,
  demo: boolean,
  extra?: ModelProvider[],
  personal?: PersonalDeepSeek,
) {
  const managed = managedDeepSeek(db, demo ? undefined : personal)
  const providers = allowedProviders(extra ?? [])
  const enabled = !demo && master.length === 32
  const defaults = demo ? 'demo' : openRouter.id
  const demoProvider = { ...openRouter, id: 'demo', name: 'Demo', endpoint: '', maxCost: 0 }

  function read(owner: string, row: Row): Connection | null {
    const provider = providers.find((p) => p.id === row.provider)
    if (!enabled || !provider) return null
    const aad = row.id === openRouter.id ? legacy(owner) : binding(owner, row.id, provider)
    const key = open(master, aad, row.encrypted)
    if (!key) return null
    return {
      id: row.id,
      key,
      provider,
      monthlyLimit: row.monthly_limit === null ? null : Number(row.monthly_limit),
      revision: row.encrypted,
    }
  }

  async function load(
    t: DB,
    owner: string,
    id = defaults,
    lock = false,
  ): Promise<Connection | null> {
    if (demo)
      return id === 'demo'
        ? { id, provider: demoProvider, key: null, monthlyLimit: null, revision: 'demo' }
        : null
    if (id === personalDeepSeekId) return managed.load(t, owner, lock)
    const old = id === openRouter.id
    const row = await t.one<Row>(
      (old ? oldFields : newFields + ' AND id=$2') + (lock ? ' FOR UPDATE' : ''),
      old ? [owner] : [owner, id],
    )
    return row ? read(owner, row) : null
  }

  async function list(owner: string) {
    if (demo)
      return [
        {
          id: 'demo',
          name: 'Demo',
          provider: 'demo',
          models: openRouter.models,
          ready: true,
          monthlyLimit: null,
          spent: 0,
        },
      ]
    const usage = await personalUsage(db, owner)
    const rows = await db.rows<Row>(
      `SELECT * FROM (${oldFields} UNION ALL ${newFields}) c ORDER BY (id='openrouter') DESC,name,id`,
      [owner],
    )
    const saved = rows.map((row) => {
      const grant = read(owner, row)
      return {
        id: row.id,
        name: row.name,
        provider: row.provider,
        models: grant?.provider.models ?? [],
        ready: !!grant,
        monthlyLimit: row.monthly_limit === null ? null : Number(row.monthly_limit),
        spent: usage.get(row.id) ?? 0,
      }
    })
    return [...saved, ...(await managed.list(owner))]
  }

  async function add(owner: string, input: typeof connectionSchema._output) {
    const provider = providers.find((p) => p.id === input.provider)
    check(enabled, 409, 'Model connections disabled')
    check(provider, 400, 'Unsupported provider')
    check(input.monthlyLimit >= provider.maxCost, 400, 'Limit below a single reservation')
    const id = randomUUID()
    const encrypted = seal(master, binding(owner, id, provider), input.key)
    await db.tx(async (t) => {
      await t.rows('SELECT id FROM users WHERE id=$1 FOR UPDATE', [owner])
      const n = await t.one('SELECT count(*)::int AS n FROM auth_connections WHERE owner_id=$1', [
        owner,
      ])
      check(n && n.n < 12, 409, 'Connection limit reached')
      await t.rows(
        `INSERT INTO auth_connections(id,owner_id,name,provider,encrypted,monthly_limit)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [id, owner, input.name, provider.id, encrypted, input.monthlyLimit],
      )
    })
    return { id }
  }

  return {
    providers: enabled ? providers : [],
    sealLegacy: (owner: string, key: string) => seal(master, legacy(owner), key),
    load,
    list,
    add,
    updatePersonal: managed.update,
  }
}
