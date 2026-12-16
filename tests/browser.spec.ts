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
    '/questions',
    '/tasks',
    '/agent',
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
