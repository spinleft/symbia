import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { drizzle as lite } from 'drizzle-orm/pglite'
import { drizzle as node } from 'drizzle-orm/node-postgres'
import { desc, sql } from 'drizzle-orm'
import { ddl, items } from './schema.ts'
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
  const orm = pool ? node(pool) : lite(p!)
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
      const tokens = terms(text)
      if (!tokens.length) return []
      const doc = sql`lower(${items.title} || ' ' || ${items.body} || ' ' || array_to_string(${items.tags},' ') || ' ' || ${items.conditions})`
      const score = sql.join(
        tokens.map(
          (t) =>
            sql`case when strpos(lower(${items.title}),${t})>0 then 4 when strpos(${doc},${t})>0 then 1 else 0 end`,
        ),
        sql` + `,
      )
      const found = await orm
        .select({ id: items.id })
        .from(items)
        .where(sql`${items.status} not in ('withdrawn','superseded','draft') and (${score})>0`)
        .orderBy(sql`(${score}) desc`, desc(items.createdAt))
        .limit(40)
      return found.map((row) => row.id)
    },
  }
}
export function terms(text: string) {
  const words = Array.from(new Intl.Segmenter('zh', { granularity: 'word' }).segment(text.toLowerCase()))
    .filter((x) => x.isWordLike)
    .map((x) => x.segment)
    .filter(
      (x) =>
        x.length > 1 &&
        ![
          '怎么',
          '为什么',
          '出现',
          '什么',
          '一个',
          '这个',
          '可以',
          'the',
          'how',
          'what',
          'are',
          'and',
        ].includes(x),
    )
  return [...new Set(words.length ? words : [text.trim().toLowerCase()].filter(Boolean))].slice(0, 12)
}
