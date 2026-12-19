import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { expect } from 'vitest'
import type { Store } from '../packages/database/index.ts'
import type { buildApp } from '../apps/server/server.ts'

export const compatible = {
  id: 'example',
  name: 'Test endpoint',
  endpoint: 'https://api.example.org/v1/chat/completions',
  models: ['example-small'],
  maxCost: 0.02,
}
export const config = {
  origin: 'https://community.example',
  demo: false,
  publicKey: 'public-only',
  budget: 0,
  githubId: '',
  githubSecret: '',
  adminGithubId: '',
  encryptionKey: randomBytes(32).toString('base64'),
  modelProviders: [compatible],
}
export const key = 'fixture-personal-key'
export const connection = {
  name: 'Test connection',
  provider: compatible.id,
  key,
  monthlyLimit: 0.02,
}
export const message = 'Compare results for my confidential project'

let address = 1
export async function browserSession(db: Store, server: Awaited<ReturnType<typeof buildApp>>) {
  const owner = 'gh-' + ++address
  const remoteAddress = '192.0.2.' + address
  const secret = randomUUID()
  const cookies = { '__Host-symbia_sid': secret }
  await db.rows('INSERT INTO users(id,name) VALUES($1,$1)', [owner])
  await db.rows(
    "INSERT INTO auth_sessions(digest,owner_id,expires_at) VALUES($1,$2,now()+interval '1 day')",
    [createHash('sha256').update(secret).digest('base64url'), owner],
  )
  async function request(
    path: string,
    payload?: object,
    status = 200,
    headers: Record<string, string> = {},
  ) {
    const result = await server.app.inject({
      url: '/api/v1' + path,
      method: payload ? 'POST' : 'GET',
      payload,
      cookies,
      headers,
      remoteAddress,
    })
    expect(result.statusCode, result.body).toBe(status)
    return result.json()
  }
  return { owner, cookies, request }
}

export function reply(cost?: number, answer = 'Check a second case.') {
  return Response.json({
    choices: [{ message: { content: JSON.stringify({ answer, draft: '', needsReview: true }) } }],
    usage: { cost },
  })
}

export function pauseProvider() {
  let resolve!: (result: Response) => void
  const promise = new Promise<Response>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
