// This test is only for a fresh, disposable Rust --demo database. Writes
// require a separate opt-in and a server-side demo flag on loopback.
import { chromium } from 'playwright'
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'

// Called only by the --write-demo branch after checking the server's demo flag.
// Use the browser session for review and a separate, cookie-free agent request
// for drafting. Never log the credential or capture a screenshot of this flow.
async function proposalRoundTrip(origin, page, form, click, submitted) {
  const suffix = randomUUID().slice(0, 8)
  const grant = { name: '演示投稿助手 ' + suffix, space: 'trial_' + suffix, scopes: ['draft:create'] }
  const title = '对照记录 ' + suffix
  const body = '比较两次观察，已完成复测。'
  const reason = '仅本人核对的草稿说明'
  const request = {
    eventId: 'demo-' + suffix,
    target: { action: 'article' },
    publicPayload: { title, body: '初稿尚未核实' },
    reason,
  }
  const headers = { 'X-Symbia-Account': 'alice' }
  const getGrant = async () => {
    const response = await page.request.get(origin + '/api/v1/state', { headers, maxRedirects: 0 })
    assert.equal(response.status(), 200)
    return (await response.json()).tokens.find(row => row.name === grant.name && row.space === grant.space)
  }
  const search = async () => {
    const response = await fetch(origin + '/api/v1/search?q=' + suffix, { redirect: 'error' })
    assert.equal(response.status, 200)
    return (await response.json()).items.filter(row => row.title === title)
  }
  await page.goto(origin + '/settings#mcp-tokens')
  await form.getByLabel('设备或助手名称').fill(grant.name)
  await form.getByLabel('私密空间', { exact:true }).fill(grant.space)
  await form.getByLabel('创建私密投稿草稿').check()
  await click('核对令牌权限')
  const issued = submitted('tokens')
  let credential
  try {
    await click('确认权限变更')
    const response = await issued
    assert.equal(response.status(), 200)
    assert.deepEqual(response.request().postDataJSON(), grant)
    credential = (await response.json()).token
    assert(typeof credential === 'string' && credential.length > 0)
    await form.getByText('操作已完成', { exact:true }).waitFor()
    assert.deepEqual((await getGrant()).scopes, grant.scopes)
    const propose = async () => {
      const result = await fetch(origin + '/api/v1/proposals', {
        method:'POST',
        redirect:'error',
        headers:{ authorization:'Bearer ' + credential, 'content-type':'application/json' },
        body:JSON.stringify(request),
      })
      assert.equal(result.status, 200)
      return result.json()
    }
    const proposal = await propose()
    assert.equal(proposal.status, 'pending')
    assert.equal(proposal.revision, 1)
    assert.match(proposal.id, /^[A-Za-z0-9_-]+$/)
    assert.equal(proposal.reviewUrl, '/proposals?id=' + proposal.id)
    assert.equal((await propose()).id, proposal.id)
    assert.equal((await search()).length, 0)
    await page.goto(origin + proposal.reviewUrl)
    const selected = form.locator('details.card[open]')
    await selected.getByText(reason, { exact:true }).waitFor()
    assert((await selected.innerText()).includes(grant.name))
    assert((await selected.innerText()).includes(grant.space))
    await click('编辑投稿')
    await form.getByRole('textbox', {name:'正文',exact:true}).fill(body)
    await click('核对投稿修改')
    const review = 'proposals/' + proposal.id + '/review'
    const edit = submitted(review)
    await click('确认私密保存')
    const editResponse = await edit
    assert.equal(editResponse.status(), 200)
    assert.deepEqual(editResponse.request().postDataJSON(), {
      action:'edit',revision:1,publicPayload:{title, body, conditions:'',questions:[]},
    })
    assert.equal((await editResponse.json()).revision, 2)
    await click('刷新工作区')
    await click('核对公开投稿')
    const preview = await form.locator('#tools-review').innerText()
    assert(preview.includes(body) && preview.includes(title) && preview.includes('v2'))
    assert(!preview.includes(reason) && !preview.includes(grant.space) && !preview.includes(grant.name))
    assert.equal((await search()).length, 0)
    const approval = submitted(review)
    await click('确认公开发布')
    const published = await approval
    assert.equal(published.status(), 200)
    assert.deepEqual(published.request().postDataJSON(), { action:'approve', revision:2 })
    assert.equal(published.request().headers()['x-symbia-account'], 'alice')
    assert(published.request().headers()['idempotency-key'])
    const receipt = await published.json()
    assert.equal(receipt.status, 'approved')
    await form.getByRole('link', {name:'查看公开条目'}).waitFor()
    const guest = await fetch(origin + '/api/v1/items/' + receipt.itemId, {redirect:'error'})
    assert.equal(guest.status, 200)
    const detail = await guest.json()
    assert.equal(detail.item.author, 'alice')
    assert.equal(detail.item.title, title)
    assert.equal(detail.item.body, body)
    assert(!JSON.stringify(detail).includes(reason))
    assert(!JSON.stringify(detail).includes(request.publicPayload.body))
    assert.equal((await search()).length, 1)
    await click('刷新工作区')
    await form.getByRole('heading', {name:'投稿待审箱',exact:true}).waitFor()
    assert.equal(await form.locator('summary').filter({ hasText:title }).count(),0)
  } finally {
    const active = await getGrant()
    if (active) {
      const removed = await page.request.delete(origin + '/api/v1/tokens/' + encodeURIComponent(active.id), {
        headers, maxRedirects:0,
      })
      assert.equal(removed.status(), 200)
      assert(!(await getGrant()))
    }
  }
  console.log('Verified agent proposal, private revision, browser approval, anonymous publication and grant revocation')
}

async function workspacePost(origin, source) {
  assert.equal(new URL(origin).hostname, '127.0.0.1')
  for (const path of [
    'new',
    'ask',
    'saved',
    'attempts',
    'experiences',
    'proposals',
    'agent',
    'automations',
    'notifications',
    'settings',
    'connect',
    'admin',
  ]) {
    const response = await fetch(origin + '/' + path)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const page = await response.text()
    assert(
      page.includes('data-workspace>') &&
        page.includes('noindex,nofollow') &&
        !page.includes('私人实验记录'),
      path,
    )
    assert(page.includes('/connect') && page.includes('/questions'), path)
  }
  const browser = await chromium.launch({
    channel: process.platform === 'win32' ? 'msedge' : undefined,
    args: ['--enable-unsafe-swiftshader', '--disable-features=Vulkan'],
  })
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
    page.setDefaultTimeout(14000)
    const login = await page.request.post(origin + '/api/v1/auth/demo', {
      data: { userId: 'alice' },
    })
    assert.equal(login.status(), 200)
    const writes = []
    page.on('request', (r) => {
      if (r.method() === 'POST' && !r.url().endsWith('/practices/search')) writes.push(r)
    })
    await page.goto(origin + '/new?evidence=' + source.id)
    const form = page.getByRole('dialog')
    const title = '数据对照 ' + randomUUID().slice(0, 8)
    await form.getByText(/社区 AI/).first().waitFor()
    assert(await form.locator('input[name="_evidence"][value="'+source.id+':'+source.version+'"]').isChecked())
    await form.locator('input[name=title]').first().fill(title)
    const body = '两组读数有差异。\n同一条件下重试。'
    await form.locator('textarea[name=body]').first().fill(body)
    {
      await form.getByText(/添加问题/).first().click()
      await form.locator('[name=question0]').fill('怎样控制实验条件？')
      await form.locator('[name=question1]').fill('怎样解释读数差异？')
      await form.getByText('图片与讨论邀请', { exact: true }).click()
      await form.getByLabel('讨论邀请',{exact:true}).fill('欢迎复测')
      for (const i of [1, 2]) {
        const png = await page.evaluate((index)=>{
          const canvas = document.createElement('canvas')
          canvas.width=250
          canvas.height=180
          const ctx=canvas.getContext('2d')
          ctx.fillStyle=index === 1 ? '#416954' : '#273851'
          ctx.fillRect(0,0,canvas.width,canvas.height)
          return canvas.toDataURL('image/png').split(',')[1]
        },i)
        const buffer=Buffer.from(png,'base64')
        await form
          .getByLabel('图片 ' + i, { exact: true })
          .setInputFiles({ name: 'test' + i + '.png', mimeType: 'image/png', buffer })
        await form.getByLabel('图片说明 ' + i, { exact: true }).fill('实验组 ' + i)
      }
    }
    await form.getByRole('button', { name: '预览公开内容' }).tap()
    const confirm = form.getByRole('button', { name: '确认公开发布' })
    await confirm.waitFor()
    assert.equal(await form.getByRole('img').count(), 2)
    assert.equal(writes.length, 0)
    assert(await form.evaluate((n) => n.scrollWidth <= innerWidth))
    const published = page.waitForResponse(
      (r) => r.url() === origin + '/api/v1/items' && r.request().method() === 'POST',
    )
    await confirm.tap()
    const response = await published
    assert.equal(response.status(), 200)
    assert.equal(writes.length, 1)
    assert(writes[0].headers()['idempotency-key'])
    assert.equal(writes[0].headers()['x-symbia-account'], 'alice')
    const { item } = await response.json()
    assert.deepEqual(writes[0].postDataJSON().links, [
      { target: source.id, version: source.version, purpose: 'evidence' },
    ])
    const detail = async (id) => (await fetch(origin + '/api/v1/items/' + id)).json()
    const target = await detail(item.id)
    assert(target.links.some((l) => l.target === source.id && l.status === 'current'))
    assert((await detail(source.id)).backlinks.some((l) => l.target === item.id))
    assert.deepEqual(writes[0].postDataJSON().questions,['怎样控制实验条件？','怎样解释读数差异？'])
    assert.deepEqual(item.questions.map(q=>q.body).sort(),[...writes[0].postDataJSON().questions].sort())
    assert.equal(new Set(item.questions.map(q=>q.id)).size,2)
    assert.equal(writes[0].postDataJSON().invite,'欢迎复测')
    assert.equal(item.body, body)
    assert.equal(item.title, title)
    {
      assert.equal(item.images.length, 2)
      for (const image of item.images) {
        const photo = await fetch(origin + '/api/v1/images/' + image.id)
        assert.equal(photo.status, 200)
        assert.equal(photo.headers.get('content-type'), 'image/webp')
        assert.equal(Buffer.from(await photo.arrayBuffer()).toString('ascii', 8, 12), 'WEBP')
      }
    }
    const html = await (await fetch(origin + '/i/' + item.id)).text()
    assert(html.includes(title))
    console.log(
      'Verified 12 Rust routes, 390px direct compose, a confirmed demo post and two re-encoded images',
    )
    const question = '如何测量装置 ' + randomUUID().slice(0, 8) + ' 的振动？'
    const click = (name) => form.getByRole('button', { name, exact: true }).click()
    const submitted = (route) =>
      page.waitForResponse(
        (r) => r.url() === origin + '/api/v1/' + route && r.request().method() === 'POST',
      )
    await page.goto(origin + '/ask?q=' + encodeURIComponent(question))
    const field = form.getByRole('textbox', { name: '公开问题', exact: true })
    await field.waitFor()
    assert.equal(await field.inputValue(), question)
    await click('预览公开问题')
    assert.equal(writes.length, 1)
    const created = submitted('items')
    await click('确认公开发布')
    const q = await created
    assert.equal(q.status(), 200)
    const { item: entry } = await q.json()
    await click('核对并申请公开解答')
    await click('申请公开模型解答')
    assert.equal(writes.length, 2)
    const pending = submitted('public-answers')
    await click('确认调用或授权费用')
    const answered = await pending
    assert.equal(answered.status(), 200)
    assert.equal(writes.length, 3)
    assert(writes[2].headers()['idempotency-key'])
    assert.equal(entry.questions.length,1)
    assert.equal(entry.questions[0].body,question)
    assert.equal(writes[2].postDataJSON().questionId, entry.questions[0].id)
    assert.equal(writes[2].postDataJSON().version, entry.version)
    const { answer } = await answered.json()
    assert.equal((await fetch(origin + '/answers/' + answer.id)).status, 200)
    await page.goto(origin + '/ask?item=' + entry.id)
    await form
      .locator('summary')
      .filter({ hasText: '公开解答 · ' + answer.id })
      .click()
    await click('撤回解答，保留问题')
    const removed = submitted('public-answers/' + answer.id + '/withdraw')
    await click('确认移除')
    assert.equal((await removed).status(), 200)
    assert.equal((await fetch(origin + '/answers/' + answer.id)).status, 404)
    assert.equal((await fetch(origin + '/i/' + entry.id)).status, 200)
    console.log(
      'Verified GPUI question → separate model approval → withdrawal, original question still visible',
    )
    await proposalRoundTrip(origin, page, form, click, submitted)
  } finally {
    await browser.close()
  }
}

async function checkBundle(origin) {
  const home = await fetch(origin + '/')
  assert.equal(home.headers.get('cache-control'), 'no-store')
  const html = await home.text()
  const prefix = html.match(/src="(\/gpui\/[a-f0-9]{24}\/)reader\.js"/)?.[1]
  assert(prefix, 'Build GPUI first')
  const url = origin + prefix + 'symbia_web_bg.wasm'
  for (const [accept, encoding] of [
    ['br, gzip', 'br'],
    ['gzip, br;q=0', 'gzip'],
    ['gzip;q=0, br;q=0', null],
  ]) {
    const response = await fetch(url, { headers: { 'accept-encoding': accept } })
    assert.equal(response.headers.get('content-type'), 'application/wasm')
    assert.equal(response.headers.get('content-encoding'), encoding)
    assert.equal(response.headers.get('vary'), 'Accept-Encoding')
    assert.match(response.headers.get('cache-control'), /immutable/)
    const data = Buffer.from(await response.arrayBuffer())
    assert.equal(data.readUInt32LE(0), 0x6d736100)
    console.log(
      encoding || 'identity',
      response.headers.get('content-length'),
      'bytes over HTTP',
      data.length,
      'raw',
    )
  }
  for (const path of [
    '/gpui/current.txt',
    '/gpui/nonexistent.js',
    '/api/unknown',
    '/oauth/unknown',
    '/admin/unknown',
  ]) {
    const answer = await fetch(origin + path)
    assert.equal(answer.status, 404, path)
    assert.equal(answer.headers.get('cache-control'), 'no-store')
  }
}

async function publishTestPost(origin) {
  assert.equal(new URL(origin).hostname, '127.0.0.1')
  const browser = await chromium.launch({
    channel: process.platform === 'win32' ? 'msedge' : undefined,
    args: ['--enable-unsafe-swiftshader', '--disable-features=Vulkan'],
  })
  const folder = 'target/gpui-live'
  await mkdir(folder, { recursive: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 880 } })
    const api = page.request
    const login = await api.post(origin + '/api/v1/auth/demo', { data: { userId: 'alice' } })
    assert.equal(login.status(), 200)
    const posted = []
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/v1/items') posted.push(r)
    })
    await page.goto(origin + '/')
    await page.locator('#symbia-interactive').click()
    await page.locator('html[data-gpui="ready"] body > canvas').waitFor({ timeout: 40000 })
    await page.waitForTimeout(1200)
    const session = page.waitForResponse((r) => r.url() === origin + '/api/v1/state', {
      timeout: 8000,
    })
    await page.mouse.click(160, 493)
    assert.equal((await (await session).json()).user.id, 'alice')
    await page.waitForTimeout(700)
    await page.screenshot({ path: folder + '/account.png' })
    const title = '数据验证 ' + randomUUID().slice(0, 8)
    const editor=page.getByRole('dialog')
    await editor.getByLabel('标题',{exact:true}).fill(title)
    await editor.getByLabel('正文',{exact:true}).fill('在相同条件下比较两组实验。\n第二组仍有误差。')
    await editor.getByRole('button',{name:'预览公开内容',exact:true}).click()
    await page.waitForTimeout(400)
    await page.screenshot({ path: folder + '/preview.png' })
    assert.equal(posted.length, 0, 'No write before confirmation')
    const submitted = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url() === origin + '/api/v1/items',
      { timeout: 10000 },
    )
    await editor.getByRole('button',{name:'确认公开发布',exact:true}).click()
    const response = await submitted
    assert.equal(response.status(), 200)
    assert.equal(posted.length, 1)
    const headers = posted[0].headers()
    assert.equal(headers['x-symbia-account'], 'alice')
    assert(headers['idempotency-key'])
    const { item } = await response.json()
    assert.equal(item.author, 'alice')
    assert.equal(item.title, title)
    assert.equal(item.body, '在相同条件下比较两组实验。\n第二组仍有误差。')
    const guest = await fetch(origin + '/i/' + item.id)
    assert.equal(guest.status, 200)
    assert((await guest.text()).includes(title))
    await editor.getByRole('link',{name:'查看公开条目', exact:true}).click()
    await page.waitForURL(origin + '/i/' + item.id)
    await page.waitForTimeout(800)
    await page.screenshot({ path: folder + '/published.png' })
    console.log('Verified GPUI → session → one confirmed Rust write → anonymous HTML')
    return item
  } finally {
    await browser.close()
  }
}

const server = new URL(process.env.SYMBIA_READER_TEST_URL)
assert.equal(server.protocol, 'http:')
assert.equal(server.hostname, '127.0.0.1')
assert(server.port && !server.username && !server.password)
assert.equal(server.href, server.origin + '/')
const options = process.argv.slice(2)
assert(options.length === 0 || (options.length === 1 && options[0] === '--write-demo'))
await checkBundle(server.origin)
if (options.includes('--write-demo')) {
  // A new request has no credentials and cannot exercise another user's session.
  const answer = await fetch(server.origin + '/api/v1/state', {redirect:'error'})
  assert.equal(answer.status, 200)
  const session=await answer.json()
  assert.equal(session.demo, true, 'Requires a disposable --demo instance')
  assert.equal(session.answersReady, true, 'The local demo must supply mock public answers')
  const source = await publishTestPost(server.origin)
  await workspacePost(server.origin, source)
}
