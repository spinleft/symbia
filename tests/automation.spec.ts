import { test, expect } from '@playwright/test'
import type { AutomationState } from '../packages/protocol/automation.ts'

test('night photography automation keeps drafts private through edits and approves one reviewed board', async ({
  page,
}) => {
  const marker = '私人测试标记'
  const errors: string[] = []
  const approvals: unknown[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (
      r.method() === 'POST' &&
      /\/drafts\/[^/]+\/review$/.test(r.url()) &&
      r.postDataJSON().action === 'approve'
    )
      approvals.push(r.postDataJSON())
  })
  const post = async (path: string, data: object) => {
    const response = await page.request.post('/api/v1' + path, { data })
    expect(response.ok(), path).toBeTruthy()
  }
  const state = async (): Promise<AutomationState> =>
    (await page.request.get('/api/v1/automations')).json()
  await post('/auth/demo', { userId: 'carol' })
  await post('/experiences', {
    title: '夜景对照组',
    summary: '固定机位，调慢快门。',
    outcome: 'partial',
  })
  await post('/experiences', { title: '无关记录', summary: '本次不应读取', outcome: 'unverified' })
  await page.goto('/agent')
  const main = page.locator('main')
  const dialog = page.getByRole('dialog')
  const button = (name: string | RegExp) =>
    main.getByRole('button', { name, exact: typeof name === 'string' })
  await main.getByRole('link', { name: '自动化与待审稿' }).click()
  await expect(main.getByText(/休眠期间/)).toBeVisible()
  await button('新建项目').click()
  await dialog.getByLabel('项目名称').fill('夜景摄影')
  await button('创建项目').click()
  await button('添加资料').click()
  await dialog.getByRole('button', { name: /夜景对照组/ }).click()
  await button('确认加入项目').click()
  await expect(main.getByText('项目资料 · 1/4')).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  for (const [kind, label] of [
    ['step', '工作步骤'],
    ['chat', '对话选段'],
  ]) {
    await button('添加资料').click()
    await dialog.getByLabel('资料类型').selectOption(kind)
    await dialog.getByLabel('资料标题').fill('路灯试拍' + label)
    await dialog.getByRole('textbox', { name: label }).fill('同一盏灯下复验。' + marker)
    const before = (await state()).projects[0].sources.length
    await button('预览选段').click()
    await expect(dialog).toContainText(marker)
    expect((await state()).projects[0].sources).toHaveLength(before)
    await button('确认加入项目').click()
    await expect(main.getByText('项目资料 · ' + (before + 1) + '/4')).toBeVisible()
  }

  await button('新建规则').click()
  await dialog.getByLabel('生成内容').selectOption('post')
  await dialog.getByLabel('此规则每月限额').fill('2')
  await button('预演规则').click()
  await expect(dialog).toContainText('夜景对照组')
  await expect(dialog).not.toContainText('无关记录')
  await expect(dialog).toContainText('$2.00')
  await expect(dialog).toContainText('私密收件箱')
  expect((await state()).jobs).toHaveLength(0)
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('rule-preview.png') })
  await button('确认启用规则').click()
  await expect(button('收件箱 · 1')).toBeVisible({ timeout: 10000 })
  await button('暂停规则').click()
  await expect(button('恢复规则')).toBeVisible()
  expect((await state()).rules[0].paused).toBe(true)
  await button('恢复规则').click()
  await expect(button('暂停规则')).toBeVisible()
  await button('任务记录').click()
  await expect(main).toContainText('已完成')
  await button('收件箱 · 1').click()
  await button('审核草稿').click()
  await expect(dialog.getByLabel('草稿正文')).toHaveValue(new RegExp(marker))
  await dialog.getByLabel('草稿标题').fill('夜景横纹对照记录')
  const body = '机位固定，第一次的条纹减轻，复验仍能看到。'
  await dialog.getByLabel('草稿正文').fill(body)
  await expect(dialog.locator('del').filter({ hasText: marker })).toBeVisible()
  await expect(button('预览公开帖子')).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('draft-changes.png') })
  await button('保存修改').click()
  await expect(dialog).toContainText('v2')
  await expect(button('预览公开帖子')).toBeDisabled()
  await dialog.getByLabel('发布版块').selectOption('tech')
  await button('预览公开帖子').click()
  await expect(dialog).toContainText('技术 · v2')
  await button('返回修改').click()
  expect(approvals).toEqual([])
  await dialog.getByLabel('发布版块').selectOption('photo')
  await button('预览公开帖子').click()
  await expect(dialog).toContainText('摄影 · v2')
  await expect(dialog).not.toContainText(marker)
  await button('确认公开发布').click()
  await expect(page).toHaveURL(/\/i\//)
  expect(approvals).toEqual([{ action: 'approve', revision: 2, boardId: 'photo', confirmed: true }])
  await expect(main).toContainText(body)
  await expect(main).not.toContainText(marker)
  const itemId = new URL(page.url()).pathname.split('/').at(-1)
  await page.goto('/automations')
  await page.getByRole('button', { name: '菜单', exact: true }).click()
  await page.getByRole('button', { name: 'English' }).first().click()
  await page.keyboard.press('Escape')
  await expect(main.getByRole('heading', { name: 'Automations' })).toBeVisible()
  await button('Projects & rules').click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ fullPage: true, path: test.info().outputPath('mobile-project.png') })
  await button('New rule').click()
  await dialog.getByLabel('Draft type').selectOption('weekly')
  await button('Preview rule').click()
  await expect(dialog).toContainText('First run')
  await button('Enable rule').click()
  await expect(main).toContainText('Next recap')
  await button('Delete project').click()
  await expect(dialog).toContainText('夜景横纹对照记录')
  await button('Delete permanently').click()
  await expect(main.getByText('New project')).toBeVisible()
  expect((await state()).drafts).toHaveLength(0)
  const copy = await (await page.request.get('/api/v1/items/' + itemId)).json()
  expect(copy.item).toMatchObject({ author: 'carol', boards: ['photo'], body, analyze: false })
  expect(JSON.stringify(copy)).not.toContain(marker)
  await post('/items/' + itemId + '/review', { status: 'withdrawn', reason: 'Finished test' })
  expect(errors).toEqual([])
})

test('keep a merge private, ignore the summary, and remove its source after opting out', async ({
  page,
}) => {
  const post = async (path: string, data: object) => {
    const response = await page.request.post('/api/v1' + path, { data })
    expect(response.ok(), path).toBeTruthy()
    return response.json()
  }
  await post('/auth/demo', { userId: 'carol' })
  const { id } = await post('/projects', { name: '路灯对照' })
  for (const title of ['高架桥', '隧道口']) {
    await post('/projects/' + id + '/sources', {
      kind: 'step',
      title,
      body: '锁定曝光，观察条纹。',
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      confirmed: true,
    })
  }
  await page.goto('/automations')
  const main = page.locator('main')
  const dialog = page.getByRole('dialog')
  const button = (name: string) => main.getByRole('button', { name, exact: true })
  await button('项目与规则').click()
  for (const action of ['summary', 'merge']) {
    await button('新建规则').click()
    await dialog.getByLabel('生成内容').selectOption(action)
    await button('预演规则').click()
    await button('确认启用规则').click()
    await expect(dialog).toHaveCount(0)
  }
  await button('收件箱 · 2').click()
  await expect(main.getByRole('article')).toHaveCount(2)
  await page.screenshot({ fullPage: true, path: test.info().outputPath('desktop-inbox.png') })
  const merge = main.getByRole('article').filter({ hasText: '合并建议' })
  await merge.getByRole('button', { name: '审核草稿' }).click()
  await expect(dialog.getByLabel('发布版块')).toHaveCount(0)
  await button('预览私密经验').click()
  await expect(dialog).toContainText('个人经验库 · 待验证')
  await button('确认私密保存').click()
  await expect(merge.getByText('已私密保存')).toBeVisible()
  const { experiences } = await post('/experiences/search', { query: '合并建议' })
  expect(experiences).toEqual(
    expect.arrayContaining([expect.objectContaining({ outcome: 'unverified' })]),
  )
  await button('忽略').click()
  await expect(main.getByText('已忽略')).toBeVisible()
  await post('/experiences/mode', { mode: 'off' })
  await page.reload()
  await expect(main.getByText(/已停存/)).toBeVisible()
  await button('项目与规则').click()
  await expect(button('添加资料')).toHaveCount(0)
  await expect(button('恢复规则')).toHaveCount(0)
  await button('移除资料 高架桥').click()
  await expect(dialog).toContainText('合并建议')
  await button('确认删除').click()
  await expect(main.getByText('项目资料 · 1/4')).toBeVisible()
  await button('收件箱 · 0').click()
  await expect(main.getByText('暂无草稿')).toBeVisible()
  await post('/experiences/mode', { mode: 'manual' })
  await page.request.delete('/api/v1/projects/' + id)
})
