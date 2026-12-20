import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { personalTokenReserve as reserve, publicTokenReserve } from '../packages/agents/index.ts'
import type { Store } from '../packages/database/index.ts'
import {
  automationSpent,
  automationUsage,
  personalUsage,
  reserveOfficial,
  reservePersonal,
  settle,
  spent,
} from '../apps/server/budget.ts'
import { openTestStore } from './store.ts'

let db: Store
beforeAll(async () => {
  db = await openTestStore()
})
afterAll(() => db?.close())

const connection = 'personal-deepseek'
async function fixture(limit: number) {
  const owner = randomUUID()
  await db.rows('INSERT INTO users(id,name) VALUES($1,$1)', [owner])
  await db.rows(
    'INSERT INTO personal_token_settings(owner,monthly_limit,enabled) VALUES($1,$2,true)',
    [owner, limit],
  )
  const claim = (use: Parameters<typeof reservePersonal>[3], requestKey?: string) =>
    db.tx(async (tx) => {
      const settings = await tx.one(
        'SELECT monthly_limit FROM personal_token_settings WHERE owner=$1 AND enabled FOR UPDATE',
        [owner],
      )
      return reservePersonal(
        tx,
        owner,
        connection,
        use,
        reserve,
        Number(settings!.monthly_limit),
        requestKey,
        'tokens',
      )
    })
  const usage = async () => (await personalUsage(db, owner, 'tokens')).get(connection) ?? 0
  return { owner, claim, usage }
}

it('serializes the last reservation independently of public tokens, other owners and USD', async () => {
  const first = await fixture(reserve)
  const second = await fixture(reserve)
  const config = {
    demo: false,
    publicKey: 'fixture',
    budgetUnit: 'tokens' as const,
    budget: publicTokenReserve,
  }
  const publicClaim = () => db.tx((tx) => reserveOfficial(tx, config, 'event', 'maintenance'))
  expect(await publicClaim()).toBeTruthy()
  expect(await publicClaim()).toBeNull()
  const legacy = await db.tx((tx) =>
    reservePersonal(tx, first.owner, 'openrouter', 'interactive', 0.02, null),
  )
  await settle(db, legacy, 'interactive', 0.003, { total: 100 })
  expect(await db.one('SELECT unit,total_tokens FROM usage_ledger WHERE id=$1', [legacy])).toEqual({
    unit: 'usd',
    total_tokens: null,
  })
  const race = await Promise.allSettled([first.claim('interactive'), first.claim('interactive')])
  const accepted = race.find((r) => r.status === 'fulfilled')!
  expect(race.find((r) => r.status === 'rejected')?.reason.message).toMatch(/connection budget/)
  await second.claim('volunteer')
  expect(await first.usage()).toBe(reserve)
  expect(await second.usage()).toBe(reserve)
  expect(await spent(db, undefined, 'tokens')).toBe(publicTokenReserve)
  expect(await personalUsage(db, first.owner)).toEqual(new Map([['openrouter', 0.003]]))
  await settle(db, accepted.value, 'interactive', 0, { total: 0 })
  expect(await first.usage()).toBe(0)
  expect(await second.usage()).toBe(reserve)
  const retry = await first.claim('interactive', 'same-request')
  await settle(db, retry, 'interactive', 0, { total: 0 })
  await expect(first.claim('interactive', 'same-request')).rejects.toThrow(/already submitted/)
})

it('enforces the automation sub-limit and keeps missing usage reserved against both limits', async () => {
  const { owner, claim, usage } = await fixture(2 * reserve + 44)
  const rule = { ruleId: randomUUID(), monthlyLimit: reserve + 44 }
  const race = await Promise.allSettled([claim(rule), claim(rule)])
  const accepted = race.find((r) => r.status === 'fulfilled')!
  expect(race.find((r) => r.status === 'rejected')?.reason.message).toMatch(/rule budget/)
  await settle(db, accepted.value, 'automation', 0.007, { total: 44, prompt: 30, completion: 14 })
  await settle(db, accepted.value, 'automation', 0, { total: 0 })
  expect(await usage()).toBe(44)
  expect(
    await db.one(
      `SELECT amount,reserved,prompt_tokens::int,completion_tokens::int,total_tokens::int,status
       FROM usage_ledger WHERE id=$1`,
      [accepted.value],
    ),
  ).toEqual({
    amount: null,
    reserved: null,
    prompt_tokens: 30,
    completion_tokens: 14,
    total_tokens: 44,
    status: 'charged',
  })
  const unknown = await claim(rule)
  await settle(db, unknown, 'automation', 0)
  expect(
    await db.one('SELECT status,total_tokens FROM usage_ledger WHERE id=$1', [unknown]),
  ).toEqual({
    status: 'uncertain',
    total_tokens: null,
  })
  await expect(claim(rule)).rejects.toThrow(/rule budget/)
  expect(await automationSpent(db, owner, rule.ruleId)).toBe(0)
  expect(await automationSpent(db, owner, rule.ruleId, 'tokens')).toBe(rule.monthlyLimit)
  expect(await automationUsage(db, owner, 'tokens')).toEqual(
    new Map([[rule.ruleId, rule.monthlyLimit]]),
  )
  expect(await automationUsage(db, owner)).toEqual(new Map())
  await claim('interactive')
  await expect(claim({ ...rule, ruleId: randomUUID() })).rejects.toThrow(/connection budget/)
  expect(await usage()).toBe(2 * reserve + 44)
  await db.rows("UPDATE usage_ledger SET created_at=now()-interval '32 days' WHERE payer=$1", [
    owner,
  ])
  expect(await usage()).toBe(0)
  expect(await automationSpent(db, owner, rule.ruleId, 'tokens')).toBe(0)
  await claim(rule)
  expect(await usage()).toBe(reserve)
})

it('requires an explicit safe token budget and settles an interrupted attempt only once', async () => {
  const { owner, claim, usage } = await fixture(reserve)
  for (const limit of [null, reserve + 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(
      db.tx((tx) =>
        reservePersonal(tx, owner, connection, 'interactive', reserve, limit, undefined, 'tokens'),
      ),
    ).rejects.toThrow(/token budget/)
  }
  await expect(claim({ ruleId: randomUUID(), monthlyLimit: reserve + 0.5 })).rejects.toThrow(
    /token budget/,
  )
  expect(await usage()).toBe(0)
  const id = await claim('interactive')
  await db.rows(
    "UPDATE usage_ledger SET status='uncertain',failure_code='interrupted' WHERE id=$1",
    [id],
  )
  await settle(db, id, 'interactive', 0)
  expect(await usage()).toBe(reserve)
  await settle(db, id, 'interactive', undefined, { total: reserve + 1 })
  await settle(db, id, 'interactive', undefined, { total: 0 })
  expect(await usage()).toBe(reserve + 1)
  await expect(claim('interactive')).rejects.toThrow(/connection budget/)
})
