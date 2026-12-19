import sharp from 'sharp'
import { test, expect } from '@playwright/test'
test('create a cross-board post, comment, use the agent, browse in English', async ({ page }) => {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  await page.goto('/')
  await expect(page.getByText('夜景摄影里，这些明暗相间的条纹从哪来？').first()).toBeVisible()
  await page.getByRole('link', { name: '发布', exact: true }).click()
  await page.getByPlaceholder('用一句话概括主题').fill('新手夜景摄影实验')
  await page.locator('form textarea').fill('同一个路口，我做了三次对比。')
  for (const name of ['技术', '摄影'])
    await page.locator('fieldset').getByRole('button', { name, exact: true }).click()
  await page.getByRole('button', { name: '发布', exact: true }).click()
  await expect(page.getByRole('heading', { name: '新手夜景摄影实验' }).first()).toBeVisible()
  await page.getByPlaceholder('写下你的看法或经验…').fill('补充一条独立观察')
  await page.getByRole('button', { name: '发表评论' }).click()
  await expect(page.getByText('补充一条独立观察', { exact: true })).toBeVisible()
  await page.goto('/agent')
  await page.getByLabel('输入问题').fill('夜景照片为什么有条纹？')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.getByText('参考内容', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'English' }).first().click()
  await expect(page.getByText('Sources', { exact: true })).toBeVisible()
  await page.goto('/tasks')
  const task = page.locator('article').filter({ hasText: 'Claim task' }).first()
  await task.getByRole('button', { name: 'Claim task' }).click()
  const claimed = page.locator('article').filter({ hasText: 'Release task' }).first()
  const title = await claimed.locator('h2').innerText()
  await claimed.getByRole('button', { name: 'Release task' }).click()
  await expect(
    page
      .locator('article')
      .filter({ hasText: title })
      .first()
      .getByRole('button', { name: 'Claim task' }),
  ).toBeVisible()
  expect(problems).toEqual([])
})
test('mobile, language and theme', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.getByRole('button', { name: '菜单', exact: true }).click()
  await page.getByRole('button', { name: 'English' }).first().click()
  await page.locator('button[title="Dark"]').first().click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  for (const path of [
    '/',
    '/explore',
    '/knowledge',
    '/practices',
    '/new',
    '/i/p-night',
    '/questions',
    '/tasks',
    '/agent',
    '/ask',
    '/attempts',
    '/experiences',
    '/i/k-night',
    '/settings',
    '/admin',
  ]) {
    await page.goto(path)
    await expect(page.locator('main:not(.splash) h1').first()).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
      path,
    ).toBeLessThanOrEqual(390)
  }
})
test('private library, review, temporary chat and opt-out', async ({ page }) => {
  await page.goto('/experiences')
  await page.getByRole('button', { name: '记一条' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('标题').fill('夜景手动笔记')
  await dialog.getByLabel('经验摘要').fill('更换光源后再测试')
  await dialog.getByRole('button', { name: '私密保存' }).click()
  await expect(page.getByRole('heading', { name: '夜景手动笔记' })).toBeVisible()
  await page.getByPlaceholder('搜索我的标题').fill('测试')
  await page.getByRole('button', { name: '搜索我的经验' }).click()
  await expect(page).toHaveURL(/\/experiences$/)
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  await dialog.getByLabel('经验摘要').fill('不同灯具下结果不同')
  await dialog.getByRole('button', { name: '私密保存' }).click()
  await expect(page.getByText('不同灯具下结果不同')).toBeVisible()
  await page.getByRole('button', { name: '分享为公开实践' }).click()
  await dialog.getByLabel('标题').fill('夜景公开版')
  await dialog.getByRole('button', { name: '摄影', exact: true }).click()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '发布公开副本' }).click()
  await expect(page.getByRole('heading', { name: '夜景公开版', exact: true })).toBeVisible()
  await page.goto('/experiences')
  await expect(page.getByRole('heading', { name: '夜景手动笔记' })).toBeVisible()
  await page.getByRole('button', { name: '删除', exact: true }).click()
  await dialog.getByRole('button', { name: '确认删除' }).click()
  await expect(page.getByText('给下次遇到这个问题的自己')).toBeVisible()
  await page.getByRole('radio', { name: /自动私密保存/ }).click()
  await expect(page.getByRole('radio', { name: /自动私密保存/ })).toBeChecked()
  await page.getByText('用摄影示例体验自动摘要').click()
  await page.getByRole('switch', { name: /临时会话/ }).check()
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.locator('.message')).toBeVisible()
  await page.goto('/experiences')
  await page.getByText('用摄影示例体验自动摘要').click()
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await page.getByText('摘要已存入个人经验库').click()
  await expect(page.getByRole('heading', { name: '夜景横纹与快门' })).toBeVisible()
  await page.getByRole('radio', { name: /不保留新经验/ }).click()
  await expect(page.getByRole('radio', { name: /不保留新经验/ })).toBeChecked()
  await expect(page.getByRole('button', { name: '记一条' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '夜景横纹与快门' })).toBeVisible()
})
test('posts lead the feed, public evidence is optional, replies and focused reading work', async ({
  page,
}) => {
  await page.goto('/')
  const main = page.locator('main')
  await expect(main.locator('.feed-card').first()).toBeVisible()
  await expect(page.locator('.menu-stack').getByText('个人经验库')).toHaveCount(0)
  await expect(main.locator('.feed-card .post-main[href*="/i/k-"]')).toHaveCount(0)

  await page.goto('/i/p-night')
  await expect(main.getByText('横纹变浅', { exact: true })).toHaveCount(0)
  await main.getByRole('button', { name: '查看相关经验' }).click()
  await expect(main.getByText('人的推测', { exact: false })).toBeVisible()
  await main.getByRole('button', { name: '收起记录' }).click()
  await main.getByRole('button', { name: '回复', exact: true }).first().click()
  await main.getByPlaceholder('写下你的看法或经验…').fill('想再试一次慢速快门')
  await main.getByRole('button', { name: '发布回复' }).click()
  await expect(main.locator('.comment.nested .reply-quote').first()).toBeVisible()
  await main.getByRole('link', { name: /适合我吗/ }).click()
  await expect(main.getByLabel(/本次参考我的私密经验/)).not.toBeChecked()
  await main.getByLabel(/本次参考我的私密经验/).check()
  await main.getByRole('button', { name: '发送', exact: true }).click()
  await expect(main.getByText(/本次参考的私密经验/)).toBeVisible()
  await expect(main.getByText('参考实践', { exact: true })).toBeVisible()
  await expect(main.getByText('预览问题草稿')).toHaveCount(0)
  await page.goto('/new')
  await main.getByPlaceholder('用一句话概括主题').fill('小小的色块')
  await main.getByLabel('正文').fill('今天调了一种新的绿色。')
  const png = await sharp({ create: { width: 24, height: 24, channels: 3, background: '#80BC8D' } })
    .png()
    .toBuffer()
  await main
    .locator('input[type=file]')
    .setInputFiles({ name: 'test.png', mimeType: 'image/png', buffer: png })
  await main.getByPlaceholder('添加图片说明').fill('春日的绿色')
  await main.locator('fieldset').getByRole('button', { name: '摄影', exact: true }).click()
  await main.getByRole('button', { name: '预览', exact: true }).click()
  await expect(main.getByText('春日的绿色')).toBeVisible()
  await main.getByRole('button', { name: '发布', exact: true }).click()
  const img = main.locator('.gallery img')
  await expect(img).toBeVisible()
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(24)
  await expect(main.getByText('查看相关经验')).toHaveCount(0)
  await main.getByRole('button', { name: '喜欢', exact: true }).click()
  await expect(main.getByRole('button', { name: '喜欢', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(main.getByRole('button', { name: '我也试过' })).not.toBeVisible()
  await main.locator('.more-info > summary').click()
  await main.getByRole('button', { name: '我也试过' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('经验摘要').fill('同一块颜色在屏幕上有差别')
  await dialog.locator('summary').click()
  await dialog.getByRole('button', { name: '添加尝试' }).click()
  await dialog.getByLabel('具体操作').fill('更换屏幕')
  await dialog.getByLabel('实际观察').fill('明度有变化')
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '发布实践' }).click()
  await expect(main.getByText('明度有变化', { exact: true })).toBeVisible()
})
test('drafting a post uses only reviewed prose and keeps structured fields out of public data', async ({
  page,
}) => {
  await page.goto('/experiences')
  await page.getByRole('radio', { name: /手动保存/ }).click()
  await expect(page.getByRole('radio', { name: /手动保存/ })).toBeChecked()
  await expect(page.getByRole('button', { name: '记一条' })).toBeVisible()
  const dialog = page.getByRole('dialog')
  for (const title of ['两次观察之一', '两次观察之二']) {
    await page.getByRole('button', { name: '记一条' }).click()
    await dialog.getByLabel('标题').fill(title)
    await dialog.getByLabel('经验摘要').fill('一段尚未整理的文字')
    await dialog.locator('summary').click()
    await dialog.getByLabel('要解决的问题').fill('特定私密字段')
    await dialog.getByRole('button', { name: '私密保存' }).click()
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
  }
  await page.getByLabel('选择 两次观察之一').check()
  await page.getByLabel('选择 两次观察之二').check()
  await page.getByRole('button', { name: /合并写成帖子/ }).click()
  await expect(dialog.getByLabel('正文')).toHaveValue(/两次观察之一/)
  await expect(dialog.getByLabel('正文')).toHaveValue(/两次观察之二/)
  await expect(dialog.getByLabel('正文')).not.toHaveValue(/特定私密字段/)
  await dialog.getByLabel('标题').fill('给大家的观察手记')
  await dialog.getByLabel('正文').fill('这是整理后的两个发现。')
  await dialog.locator('fieldset').getByRole('button', { name: '摄影', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '发布', exact: true })).toBeDisabled()
  await dialog.getByLabel(/我已检查草稿/).check()
  const publishing = page.waitForRequest(
    (r) => r.method() === 'POST' && r.url().endsWith('/api/v1/items'),
  )
  await dialog.getByRole('button', { name: '发布', exact: true }).click()
  const payload = (await publishing).postDataJSON()
  expect(payload).toMatchObject({ type: 'post', analyze: false, practiceIds: [] })
  expect(JSON.stringify(payload)).not.toMatch(/特定私密字段|两次观察|尚未整理/)
  await expect(page.getByRole('heading', { name: '给大家的观察手记' })).toBeVisible()
  await page.goto('/experiences')
  await expect(page.getByText('一段尚未整理的文字')).toHaveCount(2)
})

test('model history opens on demand and separates personal calls from public spending', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const post = async (path: string, data: object) => {
    const response = await page.request.post('/api/v1' + path, { data })
    expect(response.ok(), path).toBeTruthy()
  }
  await post('/auth/demo', { userId: 'bob' })
  const message = '仅作个人对话的测试标记'
  await post('/ask', { message, temporary: true })
  await post('/public-answers', { questionId: 'q-art', version: 1, confirmed: true })

  let reads = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/api/v1/model-runs')) reads++
  })
  await page.goto('/settings')
  const personal = page.getByRole('region', { name: '最近模型调用' })
  const toggle = personal.getByRole('button', { name: '最近模型调用' })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(reads).toBe(0)
  await toggle.click()
  const latest = personal.locator('li').first()
  await expect(latest).toContainText('个人问答')
  await expect(latest).toContainText('本地演示')
  await expect(latest).toContainText('成功')
  await expect(latest).toContainText('已结算 $0.00')
  await expect(personal).not.toContainText(/公开解答|公共维护|仅作个人对话的测试标记/)
  expect(reads).toBe(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  const english = page.locator('main').getByRole('switch', { name: 'English', exact: true })
  await english.check()
  const translated = page.getByRole('region', { name: 'Recent model calls' })
  await expect(translated).toContainText('Personal chat')
  await expect(translated).toContainText('Settled $0.00')
  await english.uncheck()

  const refresh = personal.getByRole('button', { name: '刷新调用记录' })
  await page.route(
    '**/api/v1/model-runs',
    (route) => route.fulfill({ status: 503, json: { error: 'hidden diagnostic' } }),
    { times: 1 },
  )
  await refresh.click()
  await expect(personal.getByRole('alert')).toContainText('暂时无法读取记录')
  await expect(personal).not.toContainText('hidden diagnostic')
  await refresh.click()
  await expect(latest).toContainText('个人问答')
  expect(reads).toBe(3)

  await page.locator('main').getByRole('button', { name: 'alice', exact: true }).click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(personal.locator('li')).toHaveCount(0)
  await page.goto('/admin')
  await expect(page.getByRole('region', { name: '本月公共预算' })).toContainText('$0.00 / $1.00')
  const official = page.getByRole('region', { name: '最近公共模型调用' })
  await expect(official).toContainText('公开解答')
  await expect(official).not.toContainText(/个人问答|志愿任务草稿|仅作个人对话的测试标记/)
  expect(reads).toBe(3)
})

test('the public token budget includes reservations and preserves historical USD calls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const call = {
    purpose: 'maintenance',
    provider: 'deepseek',
    model: 'deepseek-v3',
    connectionId: null,
    runStatus: 'succeeded',
    billing: 'charged',
    unit: 'tokens',
    reserved: 8192,
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
    failureCode: null,
    createdAt: '2026-12-01T00:00:00Z',
    finishedAt: '2026-12-01T00:00:01Z',
    durationMs: 1000,
  }
  await page.route('**/api/v1/admin', (route) =>
    route.fulfill({
      json: {
        budgetUnit: 'tokens',
        budget: 1_000_000,
        spent: 9426,
        answerBudget: 250_000,
        answerSpent: 1234,
        reservation: 8192,
        queue: [],
        metrics: {},
        audit: [],
        reports: [],
        runs: [
          {
            ...call,
            id: 'answer',
            purpose: 'answer',
            amount: 1234,
            promptTokens: 1000,
            completionTokens: 234,
            totalTokens: 1234,
          },
          { ...call, id: 'unknown', billing: 'uncertain', amount: 8192 },
          {
            ...call,
            id: 'legacy',
            provider: 'openrouter',
            model: 'legacy',
            unit: 'usd',
            amount: 0.003,
            reserved: 0.01,
          },
        ],
      },
    }),
  )
  await page.goto('/admin')
  const budget = page.getByRole('region', { name: '本月公共预算' })
  await expect(budget).toContainText('9,426 / 1,000,000 Token')
  await expect(budget).toContainText('1,234 / 250,000 Token')
  await expect(budget).toContainText('每次调用预留 8,192 Token')
  await expect(budget).not.toContainText('$')
  const rows = page.getByRole('region', { name: '最近公共模型调用' }).getByRole('listitem')
  await expect(rows.nth(0)).toContainText('已用 1,234 Token')
  await expect(rows.nth(0)).toContainText('输入 1,000 · 输出 234')
  await expect(rows.nth(0)).toContainText('原预留 8,192 Token')
  await expect(rows.nth(0)).not.toContainText('$')
  await expect(rows.nth(1)).toContainText('待核对 · 已预留 8,192 Token')
  await expect(rows.nth(1)).not.toContainText(/\$|输入|输出|已用/)
  await expect(rows.nth(2)).toContainText('已结算 $0.003')
  await expect(rows.nth(2)).toContainText('原预留 $0.01')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  await page.getByRole('button', { name: '菜单', exact: true }).click()
  await page.getByRole('button', { name: 'English' }).first().click()
  await page.keyboard.press('Escape')
  const translated = page.getByRole('region', { name: 'Monthly public model budget' })
  await expect(translated).toContainText('9,426 / 1,000,000 tokens')
  await expect(translated).toContainText('Each call reserves 8,192 tokens')
  const history = page.getByRole('region', { name: 'Recent public model calls' })
  await expect(history).toContainText('Used 1,234 tokens')
  await expect(history).toContainText('Unconfirmed · Reserved 8,192 tokens')
  await expect(history).toContainText('Settled $0.003')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
