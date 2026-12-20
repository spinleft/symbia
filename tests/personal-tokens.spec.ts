import { test, expect, type Page } from '@playwright/test'
import type { State } from '../apps/web/src/store'
import type { AutomationState, RuleInput } from '../packages/protocol/automation.ts'

const id = 'personal-deepseek'
const model = 'deepseek-v4.1-flash'
const reservation = 36_864
const createdAt = '2026-12-01T00:00:00Z'
const legacy = {
  id: 'legacy',
  name: 'Other model',
  provider: 'legacy',
  models: ['old-model'],
  ready: true,
  monthlyLimit: 5,
  spent: 0.25,
}

async function setup(page: Page, withKey = false) {
  const managed = {
    id,
    provider: id,
    name: 'DeepSeek',
    models: [model],
    ready: true,
    host: 'model.example.com',
    settingsVersion: '1',
    managed: true as const,
    unit: 'tokens' as const,
    maxMonthlyLimit: 250_000,
    monthlyLimit: 250_000,
    reservation,
    spent: 38_098,
  }
  const state: State = {
    user: { id: 'owner', name: 'Owner', role: 'member', banned: false, avatar: null },
    users: [],
    boards: [],
    items: [],
    tasks: [],
    marks: [],
    notifications: [],
    tokens: [],
    agents: [],
    demo: false,
    githubReady: true,
    publicReady: false,
    answersReady: false,
    consent: { questions: false, outcomes: false },
    experienceMode: 'manual',
    models: [],
    modelsEnabled: withKey,
    personalReady: true,
    connections: withKey ? [managed, legacy] : [managed],
    modelProviders: withKey
      ? [
          {
            id: legacy.provider,
            name: 'Other provider',
            models: legacy.models,
            endpoint: 'https://other.example.com/v1/chat/completions',
            maxCost: 0.05,
          },
        ]
      : [],
  }
  // No real model, key or public inference is involved, even if an unexpected route is called.
  await page.route('**/api/v1/**', (route) => route.abort())
  await page.route('**/api/v1/state', (route) => route.fulfill({ json: state }))
  await page.setViewportSize({ width: 390, height: 844 })
  return { state, managed }
}

test('owner manages the personal budget and sees separate token and USD history', async ({
  page,
}) => {
  const { state, managed } = await setup(page, true)
  const updates: unknown[] = []
  await page.route('**/api/v1/connections/personal-deepseek/budget', (route) => {
    const input = route.request().postDataJSON()
    updates.push(input)
    if (input.settingsVersion !== managed.settingsVersion)
      return route.fulfill({
        status: 409,
        json: { error: 'Personal budget changed. Refresh and try again.' },
      })
    managed.settingsVersion = String(Number(managed.settingsVersion) + 1)
    managed.ready = input.enabled
    managed.monthlyLimit = input.monthlyLimit
    return route.fulfill({ json: { ok: true } })
  })
  const call = {
    purpose: 'interactive',
    provider: id,
    connectionId: id,
    model,
    runStatus: 'succeeded',
    billing: 'charged',
    unit: 'tokens',
    amount: 1234,
    reserved: reservation,
    createdAt,
    durationMs: 84,
  }
  await page.route('**/api/v1/model-runs', (route) =>
    route.fulfill({
      json: {
        runs: [
          { ...call, id: 'one', promptTokens: 1000, completionTokens: 234, totalTokens: 1234 },
          { ...call, id: 'two', purpose: 'automation', billing: 'uncertain', runStatus: 'failed' },
          {
            ...call,
            id: 'three',
            provider: 'legacy',
            connectionId: legacy.id,
            model: 'old-model',
            unit: 'usd',
            amount: 0.012,
            reserved: 0.05,
          },
          { ...call, id: 'public', purpose: 'answer', connectionId: null, model: 'public-model' },
        ],
      },
    }),
  )
  await page.goto('/settings')
  const budget = page.getByRole('region', { name: '个人 Token 额度' })
  const edit = budget.getByRole('button', { name: '管理个人额度' })
  const dialog = page.getByRole('dialog')
  const save = dialog.getByRole('button', { name: '保存更改' })
  await expect(budget).toContainText('38,098 / 250,000 Token')
  await expect(budget).toContainText('每次预留 36,864 Token')
  await expect(budget).toContainText('与公共预算分开')
  await expect(budget).not.toContainText(/\$|移除|密钥|OpenRouter/)
  await expect(page.locator('main')).toContainText('$0.25 / $5.00')
  await edit.click()
  const limit = dialog.getByLabel('个人每月限额')
  for (const value of ['36863', '250001', '99999.5']) {
    await limit.fill(value)
    await expect(save).toBeDisabled()
  }
  await limit.fill('60000')
  await expect(dialog).toContainText('本月余额不足')
  await save.click()
  await expect(budget).toContainText('38,098 / 60,000 Token')
  await expect(budget).toContainText('本月余额不足')
  await edit.click()
  await dialog.getByRole('switch').uncheck()
  await expect(dialog).toContainText('逐条恢复规则')
  await save.click()
  await expect(budget).toContainText('已停用')
  await expect(budget.getByRole('link', { name: '个人问答' })).toHaveCount(0)
  await edit.click()
  await dialog.getByRole('switch').check()
  await limit.fill('120000')
  await save.click()
  await expect(budget).toContainText('38,098 / 120,000 Token')
  // Another session saves a different limit while this edit is open.
  await edit.click()
  await limit.fill('110000')
  managed.settingsVersion = '5'
  managed.monthlyLimit = 125_000
  await save.click()
  await expect(budget).toContainText('38,098 / 125,000 Token')
  await expect(page.getByRole('status')).toContainText('个人额度设置已变更')
  expect(updates).toEqual([
    { settingsVersion: '1', enabled: true, monthlyLimit: 60_000 },
    { settingsVersion: '2', enabled: false, monthlyLimit: 60_000 },
    { settingsVersion: '3', enabled: true, monthlyLimit: 120_000 },
    { settingsVersion: '4', enabled: true, monthlyLimit: 110_000 },
  ])
  await page.getByRole('button', { name: '最近模型调用' }).click()
  const rows = page.getByRole('region', { name: '最近模型调用' }).getByRole('listitem')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(0)).toContainText('已用 1,234 Token')
  await expect(rows.nth(0)).toContainText('输入 1,000 · 输出 234')
  await expect(rows.nth(0)).not.toContainText(/\$|personal-deepseek/)
  await expect(rows.nth(1)).toContainText('待核对 · 已预留 36,864 Token')
  await expect(rows.nth(2)).toContainText('已结算 $0.012')
  await page.getByRole('switch', { name: 'English' }).check()
  const translated = page.getByRole('region', { name: 'Personal token budget' })
  await expect(translated).toContainText('38,098 / 125,000 tokens')
  await expect(page.getByRole('region', { name: 'Recent model calls' })).toContainText(
    'Used 1,234 tokens',
  )
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await translated.screenshot({ path: test.info().outputPath('personal-budget.png') })
  state.connections = [legacy]
  await page.reload()
  await expect(page.locator('main')).toContainText('$0.25 / $5.00')
  await expect(translated).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText('model.example.com')
})

test('chat sends an explicit personal model and never switches a conversation when disabled', async ({
  page,
}) => {
  const { state, managed } = await setup(page)
  const requests: unknown[] = []
  await page.route('**/api/v1/ask', (route) => {
    requests.push(route.request().postDataJSON())
    managed.spent += 1234
    return route.fulfill({
      json: { answer: '已收到', draft: '测试', sources: [], practiceSources: [] },
    })
  })
  await page.goto('/settings')
  await expect(page.locator('main')).not.toContainText(/OpenRouter|尚未启用个人模型授权/)
  await page.getByRole('link', { name: '个人问答', exact: true }).click()
  const main = page.locator('main')
  const select = main.getByLabel('选择模型')
  const send = main.getByRole('button', { name: '发送' })
  await expect(select).toHaveValue(JSON.stringify([id, model, managed.host]))
  await expect(main).toContainText('model.example.com')
  await expect(main).toContainText('38,098 / 250,000 Token')
  await expect(main).not.toContainText('$')
  await main.getByLabel('输入问题').fill('测试')
  await send.click()
  await expect(main).toContainText('39,332 / 250,000 Token')
  await expect(select).toBeDisabled()
  expect(requests).toEqual([
    expect.objectContaining({ message: '测试', connectionId: id, model, settingsVersion: '1' }),
  ])
  managed.host = 'different.example.com'
  managed.settingsVersion = '2'
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(main).toContainText('原连接不可用')
  await main.getByLabel('输入问题').fill('继续')
  await expect(send).toBeDisabled()
  managed.host = 'model.example.com'
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(send).toBeEnabled()
  state.connections.push(legacy)
  managed.ready = false
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(main).toContainText('原连接不可用')
  await expect(send).toBeDisabled()
  state.connections = [managed]
  state.personalReady = false
  await page.reload()
  await expect(main.getByRole('link', { name: /前往设置启用/ })).toBeVisible()
  await expect(select).toHaveCount(0)
  managed.ready = state.personalReady = true
  managed.monthlyLimit = 60_000
  await page.reload()
  await expect(main).toContainText('本月个人额度不足')
  await main.getByLabel('输入问题').fill('再试一次')
  await expect(send).toBeDisabled()
  expect(requests).toHaveLength(1)
})

test('automation keeps token and USD limits distinct through preview, job and draft', async ({
  page,
}) => {
  const { managed } = await setup(page, true)
  const project = {
    id: 'project',
    name: 'Night photos',
    sources: [
      {
        id: 'source',
        kind: 'step' as const,
        title: 'Test shot',
        body: 'Lock exposure',
        expiresAt: null,
      },
    ],
  }
  const data: AutomationState = {
    enabled: true,
    worker: 'wake',
    projects: [project],
    rules: [],
    jobs: [],
    drafts: [],
  }
  const previews: RuleInput[] = []
  const activations: RuleInput[] = []
  await page.route('**/api/v1/automations', (route) => route.fulfill({ json: data }))
  await page.route('**/api/v1/rules/preview', (route) => {
    const input: RuleInput = route.request().postDataJSON()
    previews.push(input)
    const tokens = input.connectionId === id
    return route.fulfill({
      json: {
        previewId: 'rule',
        sources: project.sources,
        nextRunAt: null,
        provider: tokens ? 'DeepSeek (model.example.com)' : 'Other provider',
        unit: tokens ? 'tokens' : 'usd',
        reservation: tokens ? reservation : 0.05,
      },
    })
  })
  await page.route('**/api/v1/rules', (route) => {
    const input: RuleInput = route.request().postDataJSON()
    activations.push(input)
    data.rules.push({
      ...input,
      id: 'rule',
      spent: 1234,
      paused: false,
      reason: null,
      nextRunAt: null,
    })
    data.jobs.push({
      id: 'job',
      ruleId: 'rule',
      trigger: 'enabled',
      status: 'done',
      attempts: 1,
      error: null,
      amount: 1234,
      unit: 'tokens',
      billing: 'charged',
      createdAt,
      sourceIds: ['source'],
    })
    data.drafts.push({
      id: 'draft',
      jobId: 'job',
      action: 'summary',
      status: 'pending',
      revision: 1,
      itemId: null,
      title: 'Review',
      originalTitle: 'Review',
      body: 'Test',
      originalBody: 'Test',
      createdAt,
    })
    return route.fulfill({ json: { id: 'rule' } })
  })
  await page.addInitScript(() => localStorage.setItem('symbia-lang', 'en'))
  await page.goto('/agent')
  const main = page.locator('main')
  const button = (name: string) => main.getByRole('button', { name, exact: true })
  const legacyModel = JSON.stringify([legacy.id, legacy.models[0]])
  const personalModel = JSON.stringify([id, model, managed.host])
  await expect(main.getByLabel('Model', { exact: true })).toHaveValue(legacyModel)
  await page.goto('/automations')
  await button('Projects & rules').click()
  await button('New rule').click()
  const dialog = page.getByRole('dialog')
  const picker = dialog.getByLabel('Model connection')
  const usd = dialog.getByLabel('Monthly rule limit (USD)')
  const limit = dialog.getByLabel('Monthly rule limit (tokens)')
  await expect(picker).toHaveValue(legacyModel)
  await usd.fill('1.5')
  await button('Preview rule').click()
  await expect(dialog).toContainText('$1.50')
  expect(previews[0]).not.toHaveProperty('unit')
  await button('Go back').click()
  await picker.selectOption(personalModel)
  await expect(limit).toHaveValue('250000')
  await limit.fill('50000')
  await picker.selectOption(legacyModel)
  await expect(usd).toHaveValue('')
  await picker.selectOption(personalModel)
  await expect(dialog).toContainText('38,098 / 250,000 tokens')
  for (const value of ['36863', '250001', '66000.5']) {
    await limit.fill(value)
    await expect(button('Preview rule')).toBeDisabled()
  }
  await limit.fill('90000')
  await button('Preview rule').click()
  await expect(dialog).toContainText('Per call 36,864 tokens')
  await expect(dialog).toContainText('Monthly limit (UTC) 90,000 tokens')
  await expect(dialog).toContainText('personal token budget')
  await expect(dialog).not.toContainText('$')
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  expect(previews[1]).toMatchObject({
    unit: 'tokens',
    connectionId: id,
    model,
    monthlyLimit: 90000,
  })
  expect(activations).toHaveLength(0)
  await page.screenshot({ path: test.info().outputPath('personal-rule.png') })
  await button('Enable rule').click()
  await expect(main).toContainText('1,234 / 90,000 tokens')
  expect(activations).toEqual([{ ...previews[1], confirmed: true, previewId: 'rule' }])
  await button('Jobs').click()
  await expect(main).toContainText('Used · 1,234 tokens')
  await button('Inbox · 1').click()
  await button('Review draft').click()
  await expect(dialog).toContainText('Used 1,234 tokens')
  await expect(dialog).not.toContainText('$')
  await page.keyboard.press('Escape')
  managed.ready = false
  data.rules[0].paused = true
  data.rules[0].reason = 'connection'
  await button('Refresh').click()
  await button('Projects & rules').click()
  await expect(button('Resume rule')).toBeDisabled()
  managed.ready = true
  await button('Refresh').click()
  await expect(button('Resume rule')).toBeEnabled()
  await expect(main).toContainText('Resume the rule manually')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
