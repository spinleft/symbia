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
const legacyBudget = {
  unit: 'usd',
  token_amount: null,
  token_reserved: null,
  prompt_tokens: null,
  completion_tokens: null,
  total_tokens: null,
}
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
    expect(await db.one('SELECT *,amount::float8 AS usd FROM usage_ledger')).toMatchObject({
      ...legacyBudget,
      usd: 0.003,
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

it('upgrades version 002 without converting public or personal dollar entries to tokens', async () => {
  await migrate(db, migrations.slice(0, 2))
  await db.exec(`
    INSERT INTO usage_ledger(id,payer,purpose,connection_id,amount,reserved,status,run_status)
    VALUES ('a','official','maintenance',NULL,0.00000001,0.01,'charged','succeeded'),
           ('b','official','answer',NULL,0.01,0.01,'uncertain','failed'),
           ('c','member','interactive','connection',0.02,0.02,'reserved','running');
  `)
  const ledger = () => db.rows('SELECT * FROM usage_ledger ORDER BY id')
  const before = await ledger()
  const applied = await history()
  await migrate(db)
  expect((await history()).slice(0, 2)).toEqual(applied)
  expect(await ledger()).toMatchObject(before.map((row) => ({ ...row, ...legacyBudget })))
})

it('upgrades the token ledger without opting owners or existing experiences into automation', async () => {
  await migrate(db, migrations.slice(0, 3))
  await db.exec(`
    INSERT INTO users(id,name,experience_mode) VALUES ('one','Owner','private');
    INSERT INTO experiences(id,owner,title,summary,outcome,conditions,origin,fingerprint)
      VALUES ('note','one','Title','Original','partial','','manual','fp');
    INSERT INTO usage_ledger(id,unit,purpose,token_amount,token_reserved,total_tokens)
      VALUES ('answer','tokens','answer',500,16384,500);
  `)
  const billing = await db.one('SELECT * FROM usage_ledger')
  const note = await db.one('SELECT * FROM experiences')
  await migrate(db)
  await migrate(db)
  expect(await db.one('SELECT * FROM usage_ledger')).toEqual({ ...billing, automation_rule: null })
  expect(await db.one('SELECT * FROM experiences')).toEqual(note)
  for (const table of ['projects', 'sources', 'previews', 'rules', 'jobs', 'drafts'])
    expect(await db.rows('SELECT id FROM automation_' + table)).toEqual([])
})

it('upgrades 004 without opting anyone in or revaluing existing grants, rules and charges', async () => {
  await migrate(db, migrations.slice(0, 4))
  await db.exec(`
    INSERT INTO users(id,name) VALUES ('member','Owner');
    INSERT INTO auth_connections(id,owner_id,name,provider,encrypted,monthly_limit)
      VALUES ('legacy','member','Saved','provider','opaque',1.00000001);
    INSERT INTO automation_projects(id,owner,name) VALUES ('project','member','Private');
    INSERT INTO automation_rules(id,owner,project_id,action,connection_id,grant_version,
      model,monthly_limit,time_zone,expires_at)
      VALUES ('rule','member','project','summary','legacy','old','example',0.12345678,'UTC',now());
    INSERT INTO usage_ledger(id,payer,purpose,connection_id,automation_rule,amount,reserved)
      VALUES ('private','member','automation','legacy','rule',0.00000001,0.01);
    INSERT INTO usage_ledger(id,unit,purpose,token_amount,token_reserved,total_tokens)
      VALUES ('public','tokens','answer',120,16384,120);
  `)
  const previous = await history()
  const charges = await db.rows('SELECT * FROM usage_ledger ORDER BY id')
  const grant = await db.one('SELECT * FROM auth_connections')
  const rule = await db.one('SELECT * FROM automation_rules')
  await migrate(db)
  await migrate(db)
  expect((await history()).slice(0, 4)).toEqual(previous)
  expect(await db.rows('SELECT * FROM personal_token_settings')).toEqual([])
  expect(await db.rows('SELECT * FROM usage_ledger ORDER BY id')).toEqual(charges)
  expect(await db.one('SELECT * FROM auth_connections')).toEqual(grant)
  expect(await db.one('SELECT * FROM automation_rules')).toEqual({ ...rule, unit: 'usd' })
})

it('constrains personal token limits, rule units and ledger ownership', async () => {
  await migrate(db)
  await db.exec(`
    INSERT INTO users(id,name) VALUES ('member','Owner');
    INSERT INTO personal_token_settings(owner,monthly_limit,enabled)
      VALUES ('member',9007199254740991,true);
    INSERT INTO automation_projects(id,owner,name) VALUES ('project','member','Private');
    INSERT INTO automation_rules(id,owner,project_id,action,connection_id,grant_version,
      model,unit,monthly_limit,time_zone,expires_at)
      VALUES ('rule','member','project','summary','personal-deepseek','new','example',
        'tokens',9007199254740991,'UTC',now());
    INSERT INTO usage_ledger(id,unit,payer,purpose,connection_id,automation_rule,token_amount,token_reserved)
      VALUES ('private','tokens','member','automation','personal-deepseek','rule',150,500);
  `)
  expect(await db.one('SELECT revision::int FROM personal_token_settings')).toEqual({ revision: 1 })
  for (const value of [0, -1, '9007199254740992']) {
    await expect(
      db.rows('UPDATE personal_token_settings SET monthly_limit=$1', [value]),
    ).rejects.toMatchObject({ code: '23514' })
  }
  for (const change of [
    "unit='invalid'",
    "connection_id='openrouter'",
    'monthly_limit=0.5',
    'monthly_limit=9007199254740992',
  ]) {
    await expect(db.rows(`UPDATE automation_rules SET ${change}`), change).rejects.toMatchObject({
      code: '23514',
    })
  }
  for (const change of [
    "payer='official'",
    "purpose='answer'",
    "purpose='maintenance'",
    "purpose='interactive'",
    'automation_rule=NULL',
    'connection_id=NULL',
    "connection_id='openrouter'",
    'amount=0',
    'reserved=0',
  ]) {
    await expect(db.rows(`UPDATE usage_ledger SET ${change}`), change).rejects.toMatchObject({
      code: '23514',
    })
  }
  await db.rows("DELETE FROM users WHERE id='member'")
  expect(await db.rows('SELECT * FROM personal_token_settings')).toEqual([])
  expect(await db.rows('SELECT id FROM usage_ledger')).toEqual([{ id: 'private' }])
})

it('keeps public token budgets separate from dollars and validates optional provider counts', async () => {
  await migrate(db)
  await db.exec(`
    INSERT INTO usage_ledger(id,unit,purpose,token_amount,token_reserved,total_tokens)
    VALUES ('answer','tokens','answer',500,500,NULL),
           ('maintenance','tokens','maintenance',9007199254740991,0,9007199254740991);
    INSERT INTO usage_ledger(id,amount,reserved,prompt_tokens,completion_tokens,total_tokens)
    VALUES ('dollars',0.003,0.01,6,0,6);
  `)
  expect(await db.one("SELECT unit FROM usage_ledger WHERE id='dollars'")).toEqual({ unit: 'usd' })
  for (const change of [
    "unit='other',token_amount=NULL,token_reserved=NULL",
    "unit='usd',token_amount=NULL",
    "unit='usd',token_reserved=NULL",
    "payer='member'",
    "purpose='interactive'",
    "connection_id='connection'",
    'amount=0',
    'reserved=0',
    'token_amount=NULL',
    'token_reserved=NULL',
    'token_amount=-1',
    'token_reserved=-1',
    'token_amount=9007199254740992',
    'token_reserved=9007199254740992',
    'total_tokens=-1',
    'total_tokens=9007199254740992',
    'prompt_tokens=2,total_tokens=3',
    'completion_tokens=1,total_tokens=3',
    'prompt_tokens=2,completion_tokens=1',
    'prompt_tokens=2,completion_tokens=1,total_tokens=4',
    'prompt_tokens=-1,completion_tokens=2,total_tokens=1',
    'prompt_tokens=2,completion_tokens=-1,total_tokens=1',
  ]) {
    await expect(
      db.rows(`UPDATE usage_ledger SET ${change} WHERE id='answer'`),
      change,
    ).rejects.toMatchObject({ code: '23514' })
  }
  await expect(
    db.rows("UPDATE usage_ledger SET unit=NULL WHERE id='dollars'"),
  ).rejects.toMatchObject({ code: '23502' })
})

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
