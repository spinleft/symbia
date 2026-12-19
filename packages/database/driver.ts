import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'

export interface DB {
  rows<T = any>(query: string, args?: any[]): Promise<T[]>
  one<T = any>(query: string, args?: any[]): Promise<T | undefined>
  /** Static SQL scripts only. Use rows/one for parameterized queries. */
  exec(sql: string): Promise<void>
  tx<T>(fn: (db: DB) => Promise<T>): Promise<T>
}

type Run = (sql: string, args: any[]) => Promise<{ rows: unknown[] }>
function adapter(run: Run, script: (sql: string) => Promise<unknown>, transaction?: DB['tx']): DB {
  const db: DB = {
    rows: async <T>(sql: string, args: any[] = []) => (await run(sql, args)).rows as T[],
    one: async <T>(sql: string, args: any[] = []) =>
      (await run(sql, args)).rows[0] as T | undefined,
    exec: async (sql) => {
      await script(sql)
    },
    tx: transaction || ((fn) => fn(db)),
  }
  return db
}

// Internal raw connection for the migration runner. Applications use openStore.
export function connect(config: { url?: string; dir?: string }) {
  if (!config.url) {
    const engine = new PGlite(config.dir)
    const db = adapter(
      (s, a) => engine.query(s, a),
      (s) => engine.exec(s),
      (fn) =>
        engine.transaction((tx) =>
          fn(
            adapter(
              (s, a) => tx.query(s, a),
              (s) => tx.exec(s),
            ),
          ),
        ),
    )
    return { ...db, close: () => engine.close() }
  }
  const pool = new pg.Pool({
    connectionString: config.url,
    max: 5,
    connectionTimeoutMillis: 15000,
    idleTimeoutMillis: 20000,
  })
  pool.on('error', () => console.error('Postgres idle connection closed'))
  const db = adapter(
    (s, a) => pool.query(s, a),
    (s) => pool.query(s),
    async (fn) => {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const value = await fn(
          adapter(
            (s, a) => client.query(s, a),
            (s) => client.query(s),
          ),
        )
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
  return { ...db, close: () => pool.end() }
}
