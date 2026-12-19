import { afterEach, beforeEach, expect, it } from 'vitest'
import { connect } from '../packages/database/driver.ts'
import { migrate, migrations, type Migration } from '../packages/database/migrations.ts'
import { ddl } from '../packages/database/schema.ts'
import { createTestDatabase } from './store.ts'

let target: Awaited<ReturnType<typeof createTestDatabase>>
let db: ReturnType<typeof connect>

beforeEach(async () => {
  target = await createTestDatabase()
  db = connect({ url: target.url })
})
afterEach(async () => {
  try {
    await db?.close()
  } finally {
    await target?.close()
  }
})

const history = () => db.rows('SELECT * FROM schema_migrations ORDER BY version')
const extra: Migration = {
  version: migrations.length + 1,
  name: 'test_script',
  sql: `CREATE TABLE script_result(value text);
        INSERT INTO script_result VALUES('one;two');`,
}

it('serializes cold starts and applies each SQL script once, including embedded semicolons', async () => {
  // PostgreSQL uses independent connection pools. In-memory PGlite has one engine.
  const other = target.url ? connect({ url: target.url }) : db
  const steps = [...migrations, extra]
  try {
    await Promise.all([migrate(db, steps), migrate(other, steps)])
    const first = await history()
    expect(first.map((r) => [r.version, r.name])).toEqual(steps.map((s) => [s.version, s.name]))
    expect(first[0].checksum).toBe(
      '9878f92c989c88445cbb358167668a26e8042b5cf7ce22a85e8b4bd860f76fb7',
    )
    expect(first.every((r) => /^[0-9a-f]{64}$/.test(r.checksum) && r.applied_at)).toBe(true)
    await migrate(
      other,
      steps.map((s) => ({ ...s, sql: s.sql.replace(/\n/g, '\r\n') })),
    )
    expect(await history()).toEqual(first)
    expect(await db.rows('SELECT * FROM script_result')).toEqual([{ value: 'one;two' }])
    const tables = await db.rows(
      "SELECT tablename FROM pg_tables WHERE schemaname=current_schema() AND tablename LIKE 'auth_%' ORDER BY tablename",
    )
    expect(tables.map((r) => r.tablename)).toEqual([
      'auth_connections',
      'auth_pending',
      'auth_router',
      'auth_sessions',
      'auth_tokens',
    ])
  } finally {
    if (other !== db) await other.close()
  }
})

it.each(['early', 'unversioned'])(
  'upgrades the %s schema without rewriting historical data',
  async (era) => {
    if (era === 'early') {
      await db.exec(`
      CREATE TABLE users(id text PRIMARY KEY,name text NOT NULL,avatar text,
        role text NOT NULL DEFAULT 'member',banned boolean NOT NULL DEFAULT false);
      CREATE TABLE auth_router(owner_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        encrypted text NOT NULL);
      CREATE TABLE usage_ledger(id text PRIMARY KEY,event text,amount numeric(14,8),
        status text DEFAULT 'reserved',created_at timestamptz DEFAULT now());
    `)
    } else {
      await db.exec(ddl)
    }
    await db.exec(`
    INSERT INTO users(id,name) VALUES ('one','Original member');
    INSERT INTO auth_router(owner_id,encrypted) VALUES ('one','opaque grant');
    INSERT INTO usage_ledger(id,event,amount,status) VALUES ('existing','event',0.003,'charged');
  `)
    if (era === 'unversioned') {
      await db.exec(`
      INSERT INTO auth_connections(id,owner_id,name,provider,encrypted,monthly_limit)
        VALUES ('connection','one','name','provider','opaque connection',3);
      INSERT INTO experiences(id,owner,title,summary,outcome,conditions,origin,fingerprint)
        VALUES ('note','one','Title','Keep this summary','partial','','manual','fp');
    `)
    }
    await migrate(db)
    await migrate(db)
    expect(await history()).toHaveLength(migrations.length)
    expect(await db.one('SELECT name,experience_mode FROM users')).toEqual({
      name: 'Original member',
      experience_mode: 'manual',
    })
    expect(await db.one('SELECT * FROM auth_router')).toEqual({
      owner_id: 'one',
      encrypted: 'opaque grant',
    })
    expect(
      await db.one('SELECT amount::float8, status, payer, purpose, run_status FROM usage_ledger'),
    ).toEqual({
      amount: 0.003,
      status: 'charged',
      payer: 'official',
      purpose: 'maintenance',
      run_status: null,
    })
    if (era === 'unversioned') {
      expect(await db.one('SELECT encrypted FROM auth_connections')).toEqual({
        encrypted: 'opaque connection',
      })
      expect(await db.one('SELECT summary FROM experiences')).toEqual({
        summary: 'Keep this summary',
      })
    }
  },
)

it('rejects unsupported history, gaps and changed scripts before applying any further SQL', async () => {
  await migrate(db)
  const original = await history()
  await expect(migrate(db, migrations.slice(0, -1))).rejects.toThrow(/unknown/i)
  const [first, ...rest] = migrations
  for (const altered of [
    { ...first, name: 'renamed' },
    { ...first, sql: first.sql + 'SELECT 1;' },
  ])
    await expect(migrate(db, [altered, ...rest, extra])).rejects.toThrow(/drift/i)
  await expect(migrate(db, [first, extra])).rejects.toThrow(/invalid migration/i)
  await expect(migrate(db, [...migrations, { ...extra, name: first.name }])).rejects.toThrow(
    /invalid migration/i,
  )
  expect(await history()).toEqual(original)
  expect(await db.one("SELECT to_regclass('script_result') AS relation")).toEqual({
    relation: null,
  })
  await db.rows('DELETE FROM schema_migrations WHERE version=1')
  await expect(migrate(db)).rejects.toThrow(/out-of-order/i)
})

it('rolls back pending DDL, data and history together, releasing the lock for a corrected retry', async () => {
  await migrate(db)
  const first = await history()
  const failing = {
    version: extra.version + 1,
    name: 'test_failure',
    sql: "INSERT INTO users(id,name) VALUES('a','First'); SELECT * FROM missing_test_table;",
  }
  await expect(migrate(db, [...migrations, extra, failing])).rejects.toThrow(/test_failure.*failed/)
  expect(await history()).toEqual(first)
  expect(await db.rows("SELECT id FROM users WHERE id='a'")).toEqual([])
  expect(await db.one("SELECT to_regclass('script_result') AS relation")).toEqual({
    relation: null,
  })
  await migrate(db, [...migrations, extra])
  expect(await db.rows('SELECT * FROM script_result')).toEqual([{ value: 'one;two' }])
})
