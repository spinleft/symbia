import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { DB } from '../../packages/database/index.ts'
import type { ModelProvider } from '../../packages/agents/providers.ts'
import { connectionSchema, grantSchema } from '../../packages/protocol/index.ts'
import { modelConnections } from './connections.ts'

export interface AuthConfig {
  demo: boolean
  origin: string
  githubId: string
  githubSecret: string
  adminGithubId: string
  encryptionKey: string
  modelProviders?: ModelProvider[]
}
interface User {
  id: string
  name: string
  avatar: string | null
  role: string
  banned: boolean
}
interface Identity {
  user: User
  /** Null for browser sessions. API tokens have explicit, non-inheriting grants. */
  scopes: string[] | null
  tokenId?: string
}
interface TokenInfo {
  id: string
  name: string
  scopes: string[]
}
export interface Auth {
  resolve(req: FastifyRequest, reply: FastifyReply, autoDemo?: boolean): Promise<Identity | null>
  connections: ReturnType<typeof modelConnections>
  key(userId: string): Promise<string | null>
  tokens(userId: string): Promise<TokenInfo[]>
}

const ttl = 30 * 24 * 60 * 60
const random = () => randomBytes(32).toString('base64url')
const digest = (value: string) => createHash('sha256').update(value).digest('base64url')
const callbackSchema = z.object({
  code: z.string().min(1).max(2048),
  state: z.string().length(43),
})

async function remote(url: string, options: RequestInit): Promise<unknown> {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(15_000),
    redirect: 'error',
  })
  if (!response.ok) throw new Error('OAuth provider unavailable')
  return response.json()
}

async function githubUser(config: AuthConfig, redirect: string, code: string, verifier: string) {
  const grant = z.object({ access_token: z.string().min(1) }).parse(
    await remote('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: new URLSearchParams({
        client_id: config.githubId,
        client_secret: config.githubSecret,
        redirect_uri: redirect,
        code,
        code_verifier: verifier,
      }),
    }),
  )
  // No scopes requested. Use the transient GitHub credential once and discard it.
  return z
    .object({
      id: z.number().int().positive(),
      login: z.string().min(1).max(100),
      avatar_url: z.string().url().nullable().optional(),
    })
    .parse(
      await remote('https://api.github.com/user', {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Symbia',
          Authorization: 'Bearer ' + grant.access_token,
        },
      }),
    )
}

async function routerGrant(code: string, verifier: string) {
  return z.object({ key: z.string().min(1) }).parse(
    await remote('https://openrouter.ai/api/v1/auth/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
    }),
  )
}

const tables = [
  `CREATE TABLE IF NOT EXISTS auth_sessions (
    digest text PRIMARY KEY, owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS auth_pending (
    state_hash text PRIMARY KEY, browser_hash text NOT NULL, provider text NOT NULL,
    verifier text NOT NULL, session_hash text NOT NULL, expires_at timestamptz NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS auth_tokens (
    id text PRIMARY KEY, owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    digest text UNIQUE NOT NULL, name text NOT NULL, scopes text[] NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS auth_router (
    owner_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, encrypted text NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS auth_connections (
    id text PRIMARY KEY, owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name text NOT NULL, provider text NOT NULL, encrypted text NOT NULL, monthly_limit numeric(14,8) NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS auth_connection_owner ON auth_connections(owner_id)',
  'CREATE INDEX IF NOT EXISTS auth_session_expiry ON auth_sessions(expires_at)',
  'CREATE INDEX IF NOT EXISTS auth_pending_expiry ON auth_pending(expires_at)',
  'CREATE INDEX IF NOT EXISTS auth_tokens_owner ON auth_tokens(owner_id)',
]

export async function installAuth(app: FastifyInstance, db: DB, config: AuthConfig): Promise<Auth> {
  const origin = new URL(config.origin).origin
  const secure = origin.startsWith('https:')
  const master = Buffer.from(config.encryptionKey || '', 'base64')
  if (config.encryptionKey && master.length !== 32) {
    throw new Error('Model credential encryption requires a base64-encoded 32-byte key')
  }
  if (config.demo && process.env.NODE_ENV === 'production') {
    throw new Error('Demo authentication disabled in production')
  }
  for (const sql of tables) await db.rows(sql)
  const connections = modelConnections(db, master, config.demo, config.modelProviders)

  const cookie = { path: '/', httpOnly: true, sameSite: 'lax' as const, secure }
  const prefix = secure ? '__Host-symbia_' : 'symbia_'
  const sid = prefix + 'sid'
  const sessionHash = (req: FastifyRequest) => digest(req.cookies[sid] || '')
  const userFields = 'u.id,u.name,u.avatar,u.role,u.banned'
  // Do not accept demo ACLs or sessions if a development database is reused by mistake.
  const acceptsIdentity = (id: string) =>
    config.demo ? ['alice', 'bob', 'carol'].includes(id) : /^gh-\d+$/.test(id)
  const base = '/api/v1'

  async function login(req: FastifyRequest, reply: FastifyReply, id: string) {
    const secret = random()
    const user = await db.tx(async (tx) => {
      const user = await tx.one<User>(
        'SELECT ' + userFields + ' FROM users u WHERE id=$1 AND NOT banned',
        [id],
      )
      if (!user) return null
      await tx.rows('DELETE FROM auth_sessions WHERE digest=$1 OR expires_at<=now()', [
        sessionHash(req),
      ])
      await tx.rows(`INSERT INTO auth_sessions(digest,owner_id,expires_at) VALUES($1,$2,$3)`, [
        digest(secret),
        id,
        new Date(Date.now() + ttl * 1000).toISOString(),
      ])
      return user
    })
    if (!user) return null
    reply.setCookie(sid, secret, { ...cookie, maxAge: ttl })
    return { user, scopes: null }
  }

  async function resolve(
    req: FastifyRequest,
    reply: FastifyReply,
    autoDemo = false,
  ): Promise<Identity | null> {
    // Never fall back to a browser identity for invalid or revoked credentials.
    if (req.headers.authorization !== undefined) {
      const match = /^Bearer (sym_[A-Za-z0-9_-]{43})$/i.exec(req.headers.authorization)
      if (!match) return null
      const record = await db.one<User & { scopes: string[]; token_id: string }>(
        `SELECT ${userFields},t.id AS token_id,t.scopes FROM auth_tokens t
         JOIN users u ON u.id=t.owner_id WHERE t.digest=$1`,
        [digest(match[1]!)],
      )
      if (!record || !acceptsIdentity(record.id)) return null
      const { token_id, scopes, ...user } = record
      return { user, scopes, tokenId: token_id }
    }
    if (config.demo && autoDemo && !req.cookies[sid]) return login(req, reply, 'alice')
    if (!req.cookies[sid] || req.cookies[sid] === 'out') return null
    const user = await db.one<User>(
      `SELECT ${userFields} FROM auth_sessions s JOIN users u ON u.id=s.owner_id
       WHERE s.digest=$1 AND s.expires_at>now()`,
      [sessionHash(req)],
    )
    return user && acceptsIdentity(user.id) ? { user, scopes: null } : null
  }

  async function member(req: FastifyRequest, reply: FastifyReply) {
    const identity = await resolve(req, reply)
    if (!identity || identity.scopes !== null || identity.user.banned) return null
    return identity.user
  }

  for (const provider of ['github', 'openrouter'] as const) {
    const route = base + '/auth/' + provider
    const callback = route + '/callback'
    const redirect = origin + callback
    const flowCookie = prefix + provider
    const github = provider === 'github'
    app.get(route, async (req, reply) => {
      reply.header('Cache-Control', 'no-store')
      if (req.headers.authorization !== undefined)
        return reply.code(403).send({ error: 'session_only' })
      if (
        config.demo ||
        (github ? !config.githubId || !config.githubSecret : master.length !== 32)
      ) {
        return reply.redirect('/?authError=unavailable')
      }
      if (!github && !(await member(req, reply)))
        return reply.redirect('/?authError=login_required')
      const state = random()
      const browser = random()
      const verifier = random()
      await db.rows('DELETE FROM auth_pending WHERE expires_at<=now()')
      await db.rows(
        `INSERT INTO auth_pending(state_hash,browser_hash,provider,verifier,session_hash,expires_at)
         VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes')`,
        [digest(state), digest(browser), provider, verifier, sessionHash(req)],
      )
      const url = new URL(
        github ? 'https://github.com/login/oauth/authorize' : 'https://openrouter.ai/auth',
      )
      url.searchParams.set('state', state)
      url.searchParams.set('code_challenge', digest(verifier))
      url.searchParams.set('code_challenge_method', 'S256')
      if (github) {
        url.searchParams.set('client_id', config.githubId)
        url.searchParams.set('redirect_uri', redirect)
      } else {
        url.searchParams.set('callback_url', redirect)
        url.searchParams.set('key_label', 'Symbia')
        url.searchParams.set('limit', '2')
      }
      reply.setCookie(flowCookie, browser, { ...cookie, maxAge: 600 })
      return reply.redirect(url.toString())
    })
    app.get(callback, async (req, reply) => {
      reply.headers({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
      const browser = req.cookies[flowCookie]
      const params = callbackSchema.safeParse(req.query)
      if (config.demo || req.headers.authorization !== undefined || !params.success || !browser) {
        return reply.redirect('/?authError=invalid_callback')
      }
      const { code, state } = params.data
      // Consume only the exact flow started by this browser and account.
      const pending = await db.one<{ verifier: string }>(
        `DELETE FROM auth_pending WHERE state_hash=$1 AND browser_hash=$2 AND provider=$3
          AND session_hash=$4 AND expires_at>now() RETURNING verifier`,
        [digest(state), digest(browser), provider, sessionHash(req)],
      )
      if (!pending) return reply.redirect('/?authError=invalid_state')
      reply.clearCookie(flowCookie, cookie)
      try {
        if (github) {
          const profile = await githubUser(config, redirect, code, pending.verifier)
          const id = 'gh-' + profile.id
          const role = String(profile.id) === config.adminGithubId ? 'admin' : 'member'
          await db.rows(
            `INSERT INTO users(id,name,avatar,role) VALUES($1,$2,$3,$4)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name,avatar=excluded.avatar`,
            [id, profile.login, profile.avatar_url ?? null, role],
          )
          if (!(await login(req, reply, id))) return reply.redirect('/?authError=unavailable')
          return reply.redirect('/')
        }
        const user = await member(req, reply)
        if (!user || master.length !== 32) return reply.redirect('/?authError=login_required')
        const grant = await routerGrant(code, pending.verifier)
        await db.rows(
          `INSERT INTO auth_router(owner_id,encrypted) VALUES($1,$2)
           ON CONFLICT(owner_id) DO UPDATE SET encrypted=excluded.encrypted`,
          [user.id, connections.sealLegacy(user.id, grant.key)],
        )
        return reply.redirect('/settings')
      } catch {
        // OAuth exchange responses can contain credentials. Avoid logging or returning them.
        return reply.redirect('/?authError=exchange_failed')
      }
    })
  }

  if (config.demo) {
    app.post(base + '/auth/demo', async (req, reply) => {
      const parsed = z.object({ userId: z.enum(['alice', 'bob', 'carol']) }).safeParse(req.body)
      if (!parsed.success || req.headers.authorization !== undefined) {
        return reply.code(400).send({ error: 'invalid_demo_user' })
      }
      if (!(await login(req, reply, parsed.data.userId)))
        return reply.code(403).send({ error: 'unavailable' })
      return { ok: true }
    })
  }
  app.post(base + '/logout', async (req, reply) => {
    if (req.headers.authorization !== undefined)
      return reply.code(403).send({ error: 'session_only' })
    await db.rows('DELETE FROM auth_sessions WHERE digest=$1', [sessionHash(req)])
    if (config.demo) reply.setCookie(sid, 'out', { ...cookie, maxAge: ttl })
    else reply.clearCookie(sid, cookie)
    return { ok: true }
  })
  async function disconnectRouter(owner: string, req: FastifyRequest) {
    await db.tx(async (t) => {
      await t.rows('DELETE FROM auth_router WHERE owner_id=$1', [owner])
      await t.rows('DELETE FROM auth_pending WHERE session_hash=$1 AND provider=$2', [
        sessionHash(req),
        'openrouter',
      ])
    })
    return { ok: true }
  }
  app.post(base + '/disconnect', async (req, reply) => {
    const user = await member(req, reply)
    if (!user) return reply.code(403).send({ error: 'session_required' })
    return disconnectRouter(user.id, req)
  })
  app.post(base + '/connections', async (req, reply) => {
    const user = await member(req, reply)
    if (!user) return reply.code(403).send({ error: 'session_required' })
    const input = connectionSchema.safeParse(req.body)
    if (!input.success) return reply.code(400).send({ error: 'Invalid model connection' })
    return connections.add(user.id, input.data)
  })
  app.post<{ Params: { id: string } }>(base + '/connections/:id/disconnect', async (req, reply) => {
    const user = await member(req, reply)
    if (!user) return reply.code(403).send({ error: 'session_required' })
    if (!z.strictObject({}).safeParse(req.body).success)
      return reply.code(400).send({ error: 'Invalid request' })
    if (req.params.id === 'openrouter') return disconnectRouter(user.id, req)
    const row = await db.one(
      'DELETE FROM auth_connections WHERE owner_id=$1 AND id=$2 RETURNING id',
      [user.id, req.params.id],
    )
    if (!row) return reply.code(404).send({ error: 'Connection unavailable' })
    return { ok: true }
  })
  app.post(base + '/tokens', async (req, reply) => {
    const user = await member(req, reply)
    if (!user) return reply.code(403).send({ error: 'session_required' })
    const parsed = grantSchema.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_grant' })
    const token = 'sym_' + random()
    const { name, scopes } = parsed.data
    await db.rows(
      'INSERT INTO auth_tokens(id,owner_id,digest,name,scopes) VALUES($1,$2,$3,$4,$5)',
      [randomUUID(), user.id, digest(token), name, [...new Set(scopes)]],
    )
    reply.header('Cache-Control', 'no-store')
    return { token }
  })
  app.delete<{ Params: { id: string } }>(base + '/tokens/:id', async (req, reply) => {
    const user = await member(req, reply)
    if (!user) return reply.code(403).send({ error: 'session_required' })
    await db.rows('DELETE FROM auth_tokens WHERE owner_id=$1 AND id=$2', [user.id, req.params.id])
    return { ok: true }
  })
  return {
    resolve,
    connections,
    async tokens(userId) {
      return db.rows<TokenInfo>(
        'SELECT id,name,scopes FROM auth_tokens WHERE owner_id=$1 ORDER BY name,id',
        [userId],
      )
    },
    async key(userId) {
      return (await connections.load(db, userId, 'openrouter'))?.key ?? null
    },
  }
}
