import { connect, type DB } from './driver.ts'
import { migrate } from './migrations.ts'
import { expanded, rankedSQL } from './search.ts'
export { terms } from './search.ts'
export type { DB } from './driver.ts'

export interface Store extends DB {
  close(): Promise<void>
  search(text: string): Promise<string[]>
}

export async function openStore(config: { url?: string; dir?: string } = {}): Promise<Store> {
  const db = connect(config)
  try {
    await migrate(db)
  } catch (error) {
    await db.close()
    throw error
  }
  return {
    ...db,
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
