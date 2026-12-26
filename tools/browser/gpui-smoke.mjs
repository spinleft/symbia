import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'

const origin = new URL(process.env.SYMBIA_READER_TEST_URL)
assert(
  ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname),
  'Use an isolated loopback demo',
)
const url = new URL('/', origin).href
const folder = 'target/gpui-smoke'
await mkdir(folder, { recursive: true })
const browser = await chromium.launch({
  channel: process.platform === 'win32' ? 'msedge' : undefined,
  args: ['--enable-unsafe-swiftshader', '--disable-features=Vulkan'],
})
try {
  const plain = await browser.newPage({ javaScriptEnabled: false })
  await plain.goto(url)
  await plain.locator('main').waitFor()
  const { instanceId } = await (await plain.request.get(new URL('/api/v1/changes?cursor=0',origin).href)).json()
  assert(instanceId)
  const graph = await plain.request.get(new URL('/api/v1/graph',origin).href)
  assert(graph.ok())
  assert(Array.isArray((await graph.json()).claims))
  await plain.goto(new URL('/connect', origin).href)
  await plain.locator('details[open] code').filter({hasText: /\/mcp$/}).waitFor()
  await plain.locator('#local summary').click()
  await plain.locator('#local code').filter({hasText: '--prepare-plugin'}).waitFor()
  await plain.locator('#local code').filter({hasText: 'cargo build --locked --release -p symbia-mcp'}).waitFor()
  await plain.goto(new URL('/settings', origin).href)
  await plain.locator('main [data-workspace]').waitFor()
  await plain.locator('a[href="/questions"]').first().click()
  await plain.locator('h1').filter({hasText:'问题'}).waitFor()
  await plain.close()
  const broken = await browser.newPage()
  await broken.route('**/*.wasm', (route) => route.abort())
  await broken.goto(url)
  await broken.locator('#symbia-interactive').click()
  await broken.locator('html[data-gpui="error"] main').first().waitFor({ timeout: 10000 })
  await broken.close()
  const page = await browser.newPage({
    viewport: { width: 1280, height: 880 },
  })
  const requests = []
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type())) console.log(m.type(), m.text().slice(0, 300))
  })
  page.on('pageerror', (e) => console.log('page error', e.message.slice(0, 500)))
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/')) requests.push(path)
  })
  await page.goto(url)
  // Populate a browser-only fixture after checking the real anonymous landing page.
  // No seed data or server writes are required to exercise discussion and citation views.
  await page.route('**/api/v1/changes?*',route=>route.fulfill({json:{instanceId,cursor:'0',changes:[],hasMore:false,reset:false}}))
  const id = 'browser-entry'
  const entry = {id, title: '测试记录', body: '测量与对照', author:'writer', questions:[], version:1, status:'published', conditions:'', tags:[]}
  await page.route('**/api/v1/items', (route) => route.fulfill({ json: { items:[entry] } }))
  await page.route('**/api/v1/items/' + id, (route) => route.fulfill({ json:{
    item: entry, evidence: [], comments: [], practices: [], answers: [], revisions: [], related: [],
    links: [{target:'source',title:'参考资料',purpose:'evidence',version:1,currentVersion:2,status:'changed'}],
    graph:{concepts:[],claims:[{id:'point',title:entry.title,item:id,author:'writer',kind:'observation',status:'candidate',body:entry.body,excerpt:'测量',conditions:'',sourceRef:id,sourceId:id,sourceKind:"item",version:1,sourceVersion:1,concepts:[{id:'control',name:'对照'}]}],relations:[],nextCursor:null},
  }}))
  await page.route('**/api/v1/items/' + id + '/progress',(route)=>route.fulfill({json:{pending:false,history:[]}}))
  const feed=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/items' && r.ok(), {timeout:45000})
  await page.locator('#symbia-interactive').click()
  await page.locator('html[data-gpui="ready"] body > canvas').waitFor({ timeout: 40000 })
  await feed
  await page.waitForTimeout(1800)
  await page.screenshot({ path: folder + '/home.png' })
  console.log('GPUI loaded', requests)
  const item = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/v1/items/' + id && r.ok(),
    { timeout: 10000 },
  )
  await page.mouse.click(360, 225)
  await item
  assert.equal(new URL(page.url()).pathname, '/i/' + id)
  await page.waitForTimeout(700)
  await page.screenshot({ path: folder + '/detail.png' })
  await page.mouse.click(462, 127)
  await page.waitForTimeout(450)
  await page.screenshot({ path: folder + '/timeline.png' })
  await page.mouse.click(545, 127)
  await page.waitForTimeout(400)
  await page.screenshot({path:folder+'/map.png'})
  await page.mouse.click(634, 127)
  await page.waitForTimeout(350)
  await page.screenshot({ path: folder + '/sources.png' })
  await page.goBack()
  await page.waitForURL(url)
  await page.waitForTimeout(650)
  const graphReady = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/graph' && r.ok())
  await page.mouse.click(173, 169)
  await graphReady
  await page.waitForTimeout(500)
  await page.screenshot({path:folder + '/explore.png'})
  await page.goBack()
  await page.waitForURL(url)
  await page.waitForTimeout(450)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(500)
  await page.screenshot({ path: folder + '/phone.png' })
  await page.setViewportSize({ width: 1280, height: 880 })
  await page.waitForTimeout(350)
  await page.keyboard.press('Control+k')
  await page.waitForTimeout(180)
  // Drive the browser composition bridge rather than just inserting final text.
  const ime = await page.context().newCDPSession(page)
  await ime.send('Input.imeSetComposition', { text: 'shice', selectionStart: 5, selectionEnd: 5 })
  await ime.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  })
  await ime.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  })
  await page.waitForTimeout(150)
  assert(!requests.includes('/api/v1/search'), 'IME confirmation must not submit a search')
  await ime.send('Input.insertText', { text: '实测' })
  await ime.detach()
  await page.waitForTimeout(250)
  await page.screenshot({ path: folder + '/search-input.png' })
  const search = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/v1/search' && r.ok(),
    { timeout: 8000 },
  )
  await page.keyboard.press('Enter')
  const searchUrl = new URL((await search).url())
  assert.equal(searchUrl.searchParams.get('q'), '实测')
  assert(!requests.includes('/api/v1/state'))
  await page.waitForTimeout(550)
  await page.screenshot({ path: folder + '/search.png' })
  // The isolated fixture below cannot write to the live API.
  const session = {
    user: { id: 'reader', role: 'admin', name: 'Test reader', banned: false },
    instanceId,
    marks: [],
    items: [],
    connections: [
      {
        name: 'Demo',
        provider: 'demo',
        ready: true,
        unit: 'tokens',
        monthlyLimit: 3000,
        spent: 180,
      },
    ],
    experienceMode: 'manual',
    notifications: [{ itemId: id, read: false, title: '对照记录', text: '收到新评论' }],
  }
  const automation = {
    enabled: true,
    worker: 'wake',
    projects: [{ id: 'experiment', name: '测量练习' }],
    rules: [
      {
        id: 'trial-rule',
        projectId: 'experiment',
        action: 'weekly',
        model: 'test-model',
        paused: false,
        spent: 180,
        monthlyLimit: 3000,
        unit: 'tokens',
        nextRunAt: '2026-12-27T10:00:00Z',
        expiresAt: '2027-01-31T10:00:00Z',
      },
    ],
    drafts: [
      {
        id: 'draft-42',
        action: 'post',
        revision: 2,
        title: '实测实测回顾',
        body: '私密草稿\n请先核对',
        status: 'pending',
      },
    ],
    jobs: [{ trigger: 'weekly', status: 'done' }],
  }
  const accounts = []
  const writes = []
  let conflict = false
  let stale = true
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname.slice(8)
    if (
      req.method() === 'GET' &&
      ['changes', 'items', 'items/' + id, 'items/' + id + '/progress'].includes(path)
    )
      return route.fallback()
    accounts.push([path, req.headers()['x-symbia-account']])
    if (path === 'state') {
      if (conflict)
        return route.fulfill({
          status: 409,
          json: { error: 'Account changed' },
        })
      return route.fulfill({ json: session })
    }
    if (path === 'practices/search') return route.fulfill({ json:{practices:[], nextOffset:null} })
    if (path === 'automations') return route.fulfill({ json: automation })
    if (path === 'admin')
      return route.fulfill({
        json: {
          queue: [{ status: 'pending', count: 1 }],
          reports: [],
          audit: [],
          runs: [],
        },
      })
    if (path === 'model-runs')
      return route.fulfill({
        json: {
          runs: [
            {
              purpose: 'automation',
              provider: 'demo',
              model: 'test',
              unit: 'tokens',
              runStatus: 'succeeded',
              billing: 'charged',
              amount: 180,
              reserved: 700,
              createdAt: '2026-12-20T10:00:00Z',
            },
          ],
        },
      })
    if (req.method() === 'POST') {
      writes.push([path, req.postDataJSON(), req.headers()['x-symbia-account']])
      if (path === 'rules/trial-rule/pause') automation.rules[0].paused = true
      if (path === 'notifications/read') session.notifications[0].read = true
      if (path === 'drafts/draft-42/review') {
        const d = automation.drafts[0]
        const input = req.postDataJSON()
        if (input.action === 'edit') {
          Object.assign(d, { title: input.title, body: input.body, revision: d.revision + 1 })
          return route.fulfill({ json: { id: d.id, revision: d.revision, status: 'pending' } })
        }
        if (stale) {
          stale = false
          d.revision++
          return route.fulfill({
            status: 409,
            json: { error: 'Draft changed. Refresh before reviewing.' },
          })
        }
        d.status = 'approved'
        return route.fulfill({
          json: { id: d.id, revision: d.revision, status: d.status, itemId: id },
        })
      }
      return route.fulfill({ json: { ok: true } })
    }
    return route.abort()
  })
  let posted
  await page.route('**/api/v1/items', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    posted = route.request()
    await route.fulfill({ json: { item: { id } } })
  })
  await page.mouse.click(160, 493)
  await page.waitForTimeout(500)
  await page.screenshot({ path: folder + '/compose.png' })
  const editor = page.getByRole('dialog')
  await editor.getByLabel('标题', { exact: true }).fill('试验帖子标题')
  await editor.getByLabel('正文', { exact: true }).fill('只有确认后才发布。')
  assert.equal(posted, undefined)
  await page.screenshot({ path: folder + '/draft.png' })
  await editor.getByRole('button', { name:'预览公开内容', exact:true }).click()
  await editor.getByRole('button', { name:'确认公开发布' }).waitFor()
  assert.equal(posted, undefined)
  await page.screenshot({ path: folder + '/preview.png' })
  await editor.getByRole('button', { name:'确认公开发布' }).click()
  await editor.getByText('操作已完成', { exact:true }).waitFor()
  assert.deepEqual(posted?.postDataJSON(), {
    title: '试验帖子标题',
    body: '只有确认后才发布。',
    conditions: '',
    questions: [],
  })
  await editor.getByRole('button',{name:'返回', exact:true}).click()
  await editor.waitFor({state:'hidden'})
  // Closing the DOM editor invalidates the GPUI canvas. Wait for the restored
  // sidebar to be painted before sending the next pointer event.
  await page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
  assert(posted.headers()['idempotency-key'])
  assert.equal(posted.headers()['x-symbia-account'], 'reader')
  const visit = async (x, y, label) => {
    await page.mouse.click(x, y)
    await page.waitForTimeout(540)
    await page.screenshot({ path: folder + '/' + label + '.png' })
  }
  const workspace = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/v1/state' && r.ok(),
    { timeout: 8000 },
  )
  await visit(170, 450, 'workspace')
  await workspace
  await visit(470, 94, 'ledger')
  await visit(552, 94, 'automation')
  await visit(95, 344, 'pause')
  assert.equal(writes.length, 0)
  await visit(90, 227, 'paused')
  assert.deepEqual(writes, [['rules/trial-rule/pause', { paused: true }, 'reader']])
  await visit(165, 94, 'notifications')
  await visit(105, 190, 'read-review')
  assert.equal(writes.length, 1)
  await visit(90, 185, 'read')
  assert.deepEqual(writes[1], ['notifications/read', {}, 'reader'])
  await visit(398, 94, 'settings')
  await visit(618, 94, 'admin')
  assert(accounts.some(([path, owner]) => path === 'admin' && owner === 'reader'))
  await visit(552, 94, 'draft-list')
  await visit(90, 418, 'draft-editor')
  const replace = async (y, value) => {
    await page.mouse.click(78, y)
    await page.waitForTimeout(150)
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Backspace')
    await page.waitForTimeout(180)
    await page.keyboard.insertText(value)
    await page.waitForTimeout(150)
  }
  const title = '保持测试条件一致'
  const body = '先测量对照组，再记录实验组的结果。'
  await replace(129, title)
  await replace(179, body)
  await visit(90, 228, 'draft-private')
  assert.equal(writes.length, 2)
  await visit(90, 258, 'draft-saved')
  assert.deepEqual(writes[2], [
    'drafts/draft-42/review',
    { action: 'edit', revision: 2, title, body },
    'reader',
  ])
  await visit(90, 228, 'draft-public')
  assert.equal(writes.length, 3)
  await visit(90, 258, 'draft-stale')
  const approve = (revision) => [
    'drafts/draft-42/review',
    { action: 'approve', revision, confirmed: true },
    'reader',
  ]
  assert.deepEqual(writes[3], approve(3))
  await visit(90, 258, 'draft-no-retry')
  assert.equal(writes.length, 4)
  await visit(90, 129, 'draft-refreshed')
  await visit(90, 418, 'draft-editor-new')
  await visit(90, 228, 'draft-preview-new')
  assert.equal(writes.length, 4)
  await visit(90, 258, 'draft-approved')
  assert.deepEqual(writes[4], approve(4))
  session.notifications[0].read = false
  await visit(170, 450, 'reopen')
  await visit(165, 94, 'inbox-again')
  await visit(105, 190, 'notifications-review')
  conflict = true
  const beforeConflict = accounts.length
  await visit(90, 185, 'account-changed')
  assert.equal(accounts.length, beforeConflict + 1)
  assert.deepEqual(accounts.at(-1), ['state', 'reader'])
  assert.equal(writes.length, 5)
  assert.deepEqual(
    accounts.filter(([, owner]) => owner === undefined),
    [
      ['state', undefined],
      ['state', undefined],
      ['state', undefined],
    ],
  )
  await page.mouse.click(1227, 42)
  await page.waitForTimeout(320)
  await page.mouse.click(172, 127)
  await page.waitForURL(url)
  await page.locator('#symbia-html').click()
  await page.locator('main').first().waitFor()
  console.log(
    'HTML fallback, GPUI discussion, revisions, back, search, intercepted post, account views, pause, inbox and account switch passed',
  )
} finally {
  await browser.close()
}
