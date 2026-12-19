import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import pg from 'pg'
import { openStore, type Store } from '../packages/database/index.ts'

function once(action: () => Promise<void>) {
  let running: Promise<void> | undefined
  return () => (running ??= action())
}

// Migration fixtures also need an isolated, initially empty schema.
export async function createTestDatabase() {
  const raw = process.env.TEST_DATABASE_URL
  if (raw === undefined) return { url: undefined, schema: undefined, close: async () => {} }
  const url = URL.parse(raw)
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !/^\/[a-zA-Z0-9_-]+_test$/.test(url.pathname)
  )
    throw Error('TEST_DATABASE_URL must point to a dedicated PostgreSQL *_test database')

  // A startup option reaches every pooled session, unlike a single SET on
  // the first connection. Never fall back to public when an object is absent.
  const schema = 'symbia_test_' + randomUUID().replaceAll('-', '')
  url.searchParams.set('options', '-csearch_path=' + schema)
  const admin = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 15_000 })
  let created = false
  const close = once(async () => {
    try {
      // Only drop the generated schema after CREATE succeeded on this session.
      if (created) await admin.query(`DROP SCHEMA "${schema}" CASCADE`)
    } finally {
      await admin.end()
    }
  })
  try {
    await admin.connect()
    const { rows } = await admin.query(
      "SELECT current_database() AS db, current_setting('search_path') AS path",
    )
    if (rows[0].db !== url.pathname.slice(1) || rows[0].path !== schema)
      throw Error('PostgreSQL did not select the expected test database and isolated search path')
    await admin.query(`CREATE SCHEMA "${schema}"`)
    created = true
    return { url: url.href, schema, close }
  } catch (err) {
    await close()
    throw err
  }
}

export async function openTestStore(): Promise<Store> {
  const target = await createTestDatabase()
  try {
    const store = await openStore({ url: target.url })
    return {
      ...store,
      close: once(async () => {
        try {
          await store.close()
        } finally {
          await target.close()
        }
      }),
    }
  } catch (err) {
    await target.close()
    throw err
  }
}

// buildApp normally closes the store in its onClose hook. Also close it
// when a fixture only installed auth, or failed before registering that hook.
export async function closeTestApps(store?: Store, ...apps: (FastifyInstance | undefined)[]) {
  try {
    await Promise.all(apps.map((app) => app?.close()))
  } finally {
    await store?.close()
  }
}
