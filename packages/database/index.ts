import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { ddl } from './schema.ts'
import { expanded, rankedSQL } from './search.ts'
export { terms } from './search.ts'
export interface DB {
  rows<T = any>(query: string, args?: any[]): Promise<T[]>
  one<T = any>(query: string, args?: any[]): Promise<T | undefined>
  tx<T>(fn: (db: DB) => Promise<T>): Promise<T>
}
export interface Store extends DB {
  close(): Promise<void>
  search(text: string): Promise<string[]>
}
type Run = (sql: string, args: any[]) => Promise<{ rows: unknown[] }>
function adapter(run: Run, transaction?: DB['tx']): DB {
  const db: DB = {
    rows: async <T>(sql: string, args: any[] = []) => (await run(sql, args)).rows as T[],
    one: async <T>(sql: string, args: any[] = []) => (await run(sql, args)).rows[0] as T | undefined,
    tx: transaction || ((fn) => fn(db)),
  }
  return db
}
export async function openStore(config: { url?: string; dir?: string } = {}): Promise<Store> {
  const pool = config.url
    ? new pg.Pool({
        connectionString: config.url,
        max: 5,
        connectionTimeoutMillis: 15000,
        idleTimeoutMillis: 20000,
      })
    : undefined
  pool?.on('error', () => console.error('Postgres idle connection closed'))
  const p = pool ? null : new PGlite(config.dir)
  const db = pool
    ? adapter(
        (s, a) => pool.query(s, a),
        async (fn) => {
          const client = await pool.connect()
          try {
            await client.query('BEGIN')
            const value = await fn(adapter((s, a) => client.query(s, a)))
            await client.query('COMMIT')
            return value
          } catch (e) {
            await client.query('ROLLBACK')
            throw e
          } finally {
            client.release()
          }
        },
      )
    : adapter(
        (s, a) => p!.query(s, a),
        (fn) => p!.transaction((tx) => fn(adapter((s, a) => tx.query(s, a)))),
      )
  await db.tx(async (tx) => {
    for (const q of ddl.split(';')) if (q.trim()) await tx.rows(q)
  })
  return {
    ...db,
    close: () => (pool ? pool.end() : p!.close()),
    async search(text) {
      if (!text.trim()) return []
      const rows = await db.rows(
        rankedSQL(
          `SELECT id,created_at,title,conditions,
          body || ' ' || array_to_string(tags,' ') || ' ' || conditions || ' ' || invite AS document
         FROM items WHERE status NOT IN ('withdrawn','superseded','draft')`,
          1,
        ) + ' LIMIT 40',
        [expanded(text), []],
      )
      return rows.map((r) => r.id)
    },
  }
}
