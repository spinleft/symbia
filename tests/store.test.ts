import { expect, it, vi } from 'vitest'
import { createTestDatabase, openTestStore } from './store.ts'

it('requires an explicit PostgreSQL test database before opening a connection', async () => {
  try {
    for (const url of ['invalid', 'https://localhost/db_test', 'postgresql://localhost/symbia']) {
      vi.stubEnv('TEST_DATABASE_URL', url)
      await expect(createTestDatabase()).rejects.toThrow('dedicated PostgreSQL *_test database')
    }
  } finally {
    vi.unstubAllEnvs()
  }
})

it('isolates stores, including pooled sessions, and cleans up only their own schemas', async () => {
  const first = await openTestStore()
  try {
    const second = await openTestStore()
    try {
      const schema = (await first.one('SELECT current_schema() AS name'))!.name
      if (process.env.TEST_DATABASE_URL) {
        expect(schema).toMatch(/^symbia_test_[0-9a-f]{32}$/)
        const sessions = await Promise.all(
          Array.from({ length: 3 }, () =>
            first.tx((tx) => tx.one('SELECT current_schema() AS name, pg_backend_pid() AS pid')),
          ),
        )
        expect(new Set(sessions.map((s) => s!.pid)).size).toBeGreaterThan(1)
        expect(sessions.every((s) => s!.name === schema)).toBe(true)
        expect((await second.one('SELECT current_schema() AS name'))!.name).not.toEqual(schema)
      }
      await first.rows("INSERT INTO users(id,name) VALUES('test-member','First')")
      await second.rows("INSERT INTO users(id,name) VALUES('test-member','Second')")
      await first.close()
      expect(await second.one("SELECT name FROM users WHERE id='test-member'")).toEqual({
        name: 'Second',
      })
      if (process.env.TEST_DATABASE_URL)
        expect(
          await second.one('SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname=$1', [schema]),
        ).toBeUndefined()
    } finally {
      await second.close()
    }
  } finally {
    await first.close()
  }
})
