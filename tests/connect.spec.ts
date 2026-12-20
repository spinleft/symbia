import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

test('visitors can download a checked MCP bridge and copy the current site without secrets', async ({
  page,
  baseURL,
}) => {
  await page.request.post('/api/v1/logout', { data: {} })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (value: string) => {
          document.body.dataset.copied = value
        },
      },
    })
  })
  await page.goto('/')
  await page.getByRole('link', { name: 'MCP 与插件', exact: true }).first().click()
  await expect(page).toHaveURL(/\/connect$/)
  const main = page.locator('main')
  await expect(main.getByText(/只搜索公开内容/)).toBeVisible()
  await expect(main.getByLabel('令牌名称')).toHaveCount(0)
  await main.getByRole('button', { name: '复制命令', exact: true }).click()
  await expect(page.locator('body')).toHaveAttribute(
    'data-copied',
    'codex mcp add symbia --env "SYMBIA_URL=' + baseURL + '" -- node "$PWD/symbia-mcp.mjs"',
  )
  await expect(main.getByText('已复制')).toBeVisible()
  const download = page.waitForEvent('download')
  await main.getByRole('link', { name: /下载 symbia-mcp/ }).click()
  const file = await download
  expect(file.suggestedFilename()).toBe('symbia-mcp.mjs')
  const digest = createHash('sha256')
    .update(await readFile(await file.path()))
    .digest('hex')
  expect(await (await page.request.get('/downloads/symbia-mcp.sha256')).text()).toBe(
    digest + '  symbia-mcp.mjs\n',
  )
  await expect(main).toContainText('search_knowledge')
  await main.getByRole('button', { name: '让 Agent 帮我安装' }).click()
  const instructions = page.getByRole('dialog')
  await expect(instructions).toContainText(baseURL + '/downloads/symbia-mcp.mjs')
  await expect(instructions).toContainText('SHA-256')
  await expect(instructions).not.toContainText('SYMBIA_TOKEN')
  await instructions.getByRole('button', { name: '复制安装说明' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-copied', /search_knowledge/)
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: test.info().outputPath('connect-desktop.png'), fullPage: true })
  await main.getByRole('button', { name: /Codex 插件/ }).click()
  await expect(page).toHaveURL(/mode=plugin/)
  await expect(main.getByText('登录演示')).toBeVisible()
  await expect(main.getByLabel('令牌名称')).toHaveCount(0)
  await expect(main).toContainText('experience_policy')
})

test('scoped MCP config escapes paths, includes attempts only by choice, and stays local', async ({
  page,
  baseURL,
}) => {
  await page.request.post('/api/v1/auth/demo', { data: { userId: 'alice' } })
  await page.goto('/settings')
  const main = page.locator('main')
  await main.getByRole('link', { name: /接入 MCP 与插件/ }).click()
  await main.getByLabel('配置方式').selectOption('json')
  const path = main.getByLabel('文件的完整路径')
  const pathRequests: string[] = []
  page.on('request', (r) => {
    if ((r.url() + (r.postData() ?? '')).includes('local-private-folder'))
      pathRequests.push(r.url())
  })
  await path.fill('./symbia-mcp.mjs')
  await expect(main.getByRole('alert')).toBeVisible()
  await expect(main.getByRole('button', { name: '复制配置' })).toHaveCount(0)
  await path.fill('"C:\\local-private-folder\\Symbia Tool\\symbia-mcp.mjs"')
  const code = main.locator('pre').first()
  const expected = 'C:/local-private-folder/Symbia Tool/symbia-mcp.mjs'
  expect(JSON.parse(await code.innerText()).mcpServers.symbia).toEqual({
    command: 'node',
    args: [expected],
    env: { SYMBIA_URL: baseURL },
  })
  await main.getByLabel(/使用访问令牌/).check()
  await expect(main.getByLabel('读取社区内容')).toBeChecked()
  await expect(main.getByLabel('读取私密经验')).not.toBeChecked()
  await main.getByLabel('读取个人尝试').check()
  await main.getByRole('button', { name: '让 Agent 帮我安装' }).click()
  await expect(page.getByRole('dialog')).toContainText('--attempts')
  await expect(page.getByRole('dialog')).not.toContainText('local-private-folder')
  await page.keyboard.press('Escape')
  expect(JSON.parse(await code.innerText()).mcpServers.symbia.args).toEqual([
    expected,
    '--attempts',
  ])
  await main.getByLabel('配置方式').selectOption('toml')
  await expect(code).toContainText('env_vars = ["SYMBIA_TOKEN"]')
  await expect(code).toContainText('--attempts')
  await main.getByLabel(/使用访问令牌/).uncheck()
  await expect(code).not.toContainText('SYMBIA_TOKEN')
  await expect(code).not.toContainText('--attempts')
  expect(pathRequests).toEqual([])
})

test('the Codex plugin guide grants library access only and never embeds the issued token', async ({
  page,
}) => {
  await page.request.post('/api/v1/auth/demo', { data: { userId: 'bob' } })
  await page.request.post('/api/v1/experiences/mode', { data: { mode: 'manual' } })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/connect?mode=plugin')
  const main = page.locator('main')
  await expect(main).toContainText('node symbia-mcp.mjs --prepare-plugin')
  await expect(main).toContainText('codex plugin add symbia@symbia-local')
  await expect(main.getByRole('checkbox')).toHaveCount(2)
  await expect(main.getByLabel('读取私密经验')).toBeChecked()
  await expect(main.getByLabel('写入私密经验')).not.toBeChecked()
  await main.getByLabel('写入私密经验').check()
  await expect(main.getByText(/要保存经验，还需/)).toBeVisible()
  await main.getByLabel('写入私密经验').uncheck()
  expect(await page.locator('html').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: test.info().outputPath('connect-mobile.png'), fullPage: true })
  await main.getByLabel('令牌名称').fill('guide-plugin-test')
  const created = page.waitForResponse(
    (r) => r.url().endsWith('/tokens') && r.request().method() === 'POST',
  )
  await main.getByRole('button', { name: '创建令牌' }).click()
  expect((await created).request().postDataJSON()).toEqual({
    name: 'guide-plugin-test',
    scopes: ['experience:read'],
  })
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  const value = await dialog.locator('input').inputValue()
  expect(value.startsWith('sym_')).toBe(true)
  await dialog.getByRole('button', { name: '已保存，继续' }).click()
  await expect(dialog).toHaveCount(0)
  await main.getByRole('button', { name: '让 Agent 帮我安装' }).click()
  await expect(dialog).toContainText('codex plugin add symbia@symbia-local')
  expect((await dialog.innerText()).includes(value)).toBe(false)
  await page.keyboard.press('Escape')
  await main.getByText(/用 Codex CLI 临时连接/).click()
  expect(
    await page.evaluate(
      (key) =>
        [
          document.documentElement.outerHTML,
          location.href,
          JSON.stringify(localStorage),
          JSON.stringify(sessionStorage),
        ].every((v) => !v.includes(key)),
      value,
    ),
  ).toBe(true)
  await main.getByRole('link', { name: /管理或撤销已有令牌/ }).click()
  await expect(page).toHaveURL(/settings#mcp-tokens/)
  const row = main.locator('#mcp-tokens .row').filter({ hasText: 'guide-plugin-test' }).first()
  await row.getByRole('button', { name: '撤销' }).click()
  await expect(row).toHaveCount(0)
  await page.evaluate(() => {
    localStorage.setItem('symbia-lang', 'en')
    localStorage.setItem('symbia-theme', 'dark')
  })
  await page.goto('/connect?mode=plugin')
  await expect(main.getByRole('heading', { name: 'Connect MCP and plugins' })).toBeVisible()
  expect(await page.locator('html').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
})
