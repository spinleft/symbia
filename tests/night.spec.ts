import { test, expect, type APIRequestContext } from '@playwright/test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'

async function post(ctx: APIRequestContext, route: string, data: object) {
  const res = await ctx.post('/api/v1' + route, { data })
  expect(res.ok(), route + ' ' + res.status()).toBeTruthy()
  return res.json()
}

test('a private chat stays private when previewing, cancelling and publishing a new public question', async ({
  page,
}) => {
  await post(page.request, '/auth/demo', { userId: 'carol' })
  const sent: unknown[] = []
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().includes('/api/v1/public-'))
      sent.push(req.postDataJSON())
  })
  const main = page.locator('main')
  await page.goto('/agent')
  await main.getByLabel('输入问题').fill('私密测试标记。夜景条纹如何比较？')
  await main.getByRole('button', { name: '发送', exact: true }).click()
  await expect(main.getByText('参考内容', { exact: true })).toBeVisible()
  await expect(main.getByLabel('选择模型')).toBeDisabled()
  await main.getByLabel('我实际试过的内容').selectOption({ index: 2 })
  const target = await main.getByLabel('我实际试过的内容').inputValue()
  await expect(main.getByRole('link', { name: '手动反馈' })).toHaveAttribute(
    'href',
    '/i/' + target + '#feedback',
  )
  await main.getByRole('link', { name: '请社区一起解答' }).click()
  await expect(main.getByLabel('公开问题')).toHaveValue('')
  const title = '晴天和阴天拍摄霓虹招牌时如何保持取景一致？'
  await main.getByLabel('公开问题').fill(title)
  await main.getByLabel('补充条件').fill('固定三脚架')
  await main.locator('fieldset').getByRole('button', { name: '摄影', exact: true }).click()
  await main.getByRole('button', { name: '预览公开内容' }).click()
  await main.getByRole('button', { name: '取消' }).click()
  expect(sent).toEqual([])
  await main.getByRole('button', { name: '预览公开内容' }).click()
  await main.getByRole('button', { name: '确认公开解答' }).click()
  await expect(page).toHaveURL(/\/answers\//)
  await expect(main.getByRole('heading', { name: '公开来源' })).toBeVisible()
  expect(sent).toEqual([
    { title, body: '固定三脚架', boards: ['photo'], confirmed: true },
    { questionId: expect.any(String), version: 1, confirmed: true },
  ])
  const path = new URL(page.url()).pathname
  page.once('dialog', (dialog) => dialog.accept())
  await main.getByRole('button', { name: '撤回答复' }).click()
  await expect(page).toHaveURL(/\/i\//)
  expect(
    (await page.request.get('/api/v1' + path.replace('/answers/', '/public-answers/'))).status(),
  ).toBe(404)
})

test('night photography: choose source two on the web, use a real stdio host, review the older result', async ({
  page,
  playwright,
  baseURL,
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const admin = await playwright.request.newContext({ baseURL })
  await post(admin, '/auth/demo', { userId: 'alice' })
  await post(page.request, '/auth/demo', { userId: 'bob' })
  const read = async (route: string) => (await admin.get('/api/v1' + route)).json()
  const review = async (n: number) => {
    await post(admin, '/items/k-night/review', {
      status: 'reviewed',
      conditions: '固定设备与机位 · 第 ' + n + ' 版',
      reason: '夜景对照测试 ' + n,
    })
  }
  for (let n = 2; n <= 3; n++) await review(n)
  const initial = await read('/items/k-night')
  expect(initial.item.version).toBe(3)
  expect(initial.item.reports).toMatchObject({ total: 1, partial: 1, failure: 0 })
  await page.goto('/')
  const main = page.locator('main')
  await page.locator('#keyword').fill('夜景黑条')
  await page.locator('#keyword').press('Enter')
  await main.getByRole('button', { name: /^问题/ }).click()
  await main.locator('a[href="/i/q-night"]').first().click()
  await expect(page).toHaveURL(/\/i\/q-night$/)
  await main
    .getByRole('link', { name: /请社区一起解答/ })
    .first()
    .click()
  await page.getByRole('button', { name: '确认公开解答' }).click()
  await expect(page).toHaveURL(/\/answers\//)
  await expect(main.getByText(/横纹变浅/).first()).toBeVisible()
  await expect(main.getByText(/仍有明显条纹/).first()).toBeVisible()
  const { answers } = await read('/items/q-night')
  const answer = answers[0]
  expect(answer.sources[1]).toMatchObject({ id: 'k-night', version: 3 })
  await expect(main.locator('[data-source-id]')).toHaveCount(4)
  await expect(main).not.toContainText('苔藓')
  await page.screenshot({ fullPage: true, path: test.info().outputPath('night-answer.png') })
  await main.getByRole('link', { name: '结合我的情况继续' }).click()
  await expect(main.getByText('正在讨论这份公开解答')).toBeVisible()
  await main.getByRole('button', { name: '发送', exact: true }).click()
  await expect(main.getByText(/路灯记录缺少相机模式/).first()).toBeVisible()
  await main.getByRole('link', { name: /正在讨论这份公开解答/ }).click()
  await expect(main.locator('[data-source-id="k-night"]')).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  const method = main.locator('[data-source-id="k-night"]')
  await method.getByRole('button', { name: '我要试这条' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('操作步骤').first().fill('固定机位再调慢快门')
  await dialog.getByLabel('对照条件').fill('只在终端可见的测试条件')
  await dialog.getByRole('button', { name: '保存尝试' }).click()
  await expect(page).toHaveURL(/\/attempts/)
  const { token } = await post(page.request, '/tokens', {
    name: 'night walkthrough',
    scopes: ['read', 'attempt:read', 'attempt:write'],
  })
  const client = new Client({ name: 'night-camera', version: '1' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../apps/mcp/dist/index.js', import.meta.url)), '--attempts'],
      env: { SYMBIA_URL: baseURL!, SYMBIA_TOKEN: token },
    }),
  )
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args })
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
    return result.structuredContent as any
  }
  try {
    const details = await call('get_knowledge', { itemId: 'q-night' })
    expect(details.answers[0]).toEqual(answer)
    const { attempts } = await call('find_attempts', { itemId: 'k-night' })
    const attempt = attempts[0]
    expect(attempt).toMatchObject({
      usedVersion: 3,
      control: '只在终端可见的测试条件',
      steps: [{ action: '固定机位再调慢快门', observation: '' }],
    })
    expect((await post(admin, '/attempts/search', { id: attempt.id })).attempts).toEqual([])
    for (let n = 4; n <= 5; n++) await review(n)
    const result = await call('record_attempt', {
      id: attempt.id,
      expectedRevision: attempt.revision,
      outcome: 'failure',
      conditions: '地铁车厢，固定机位',
      steps: [{ action: '调慢快门', observation: '双次对照仍有横纹' }],
    })
    expect(result.revision).toBe(attempt.revision + 1)
    expect((await call('get_knowledge', { itemId: 'q-night' })).answers).toEqual([])
  } finally {
    await client.close()
  }

  await page.reload()
  await expect(main.getByText(/双次对照仍有横纹/).first()).toBeVisible()
  await expect(main.getByText('试用版本 v3 · 当前 v5')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect((await read('/items/k-night')).item.reports).toEqual(initial.item.reports)
  // The two public operations below must be reviewed in the browser, not the terminal.
  await main.getByRole('button', { name: '分享反馈' }).first().click()
  await dialog.getByLabel('公开说明').fill('车厢里仍有横纹')
  await dialog.getByRole('button', { name: '预览反馈' }).click()
  await expect(dialog).not.toContainText('只在终端可见的测试条件')
  await dialog.getByRole('button', { name: '确认公开反馈' }).click()
  await expect
    .poll(async () => (await read('/items/k-night')).item.reports.total)
    .toBe(initial.item.reports.total + 1)
  await main.getByRole('button', { name: '补充详细实践' }).first().click()
  await dialog.getByLabel('公开条件').fill('车厢内，固定机位')
  await dialog.getByLabel('实践摘要').fill('调整快门后仍有横纹')
  await dialog.getByRole('button', { name: '预览实践' }).click()
  await expect(dialog).toContainText('简短反馈和详细实践只计一次')
  await expect(dialog).toContainText('2 → 2')
  await expect(dialog).not.toContainText('只在终端可见的测试条件')
  await dialog.getByRole('button', { name: '确认公开实践' }).click()
  await expect(page).toHaveURL(/\/p\//)
  await expect(main.getByText(/与关联反馈合计一次实测/).first()).toBeVisible()
  await page.screenshot({ fullPage: true, path: test.info().outputPath('night-report.png') })
  await expect
    .poll(async () => (await read('/items/k-night')).practices.length)
    .toBe(initial.practices.length + 1)
  const final = await read('/items/k-night')
  const feedback = final.evidence.find((e: any) => e.author === 'bob' && e.usedVersion === 3)
  expect(feedback).toMatchObject({ outcome: 'failure', linkedVersion: 5 })
  const practice = final.practices.find((p: any) => p.author === 'bob')
  expect(practice.links).toContainEqual(
    expect.objectContaining({ id: 'k-night', usedVersion: 3, evidenceId: feedback.id }),
  )
  expect(final.item).toMatchObject({ version: 5, status: 'reviewed' })
  expect(final.item.reports.total).toBe(initial.item.reports.total + 1)
  expect(final.item.reports.failure).toBe(initial.item.reports.failure + 1)
  expect(JSON.stringify(final)).not.toContain('只在终端可见的测试条件')
  expect(errors).toEqual([])
  await admin.dispose()
})
