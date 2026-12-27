// Run against an isolated, local Rust --demo server with SYMBIA_NATIVE_AUTH=on.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomBytes, createHash } from 'node:crypto'
import { chromium } from 'playwright'

const site = new URL(process.argv[2] ?? process.env.SYMBIA_READER_TEST_URL)
assert.equal(site.protocol, 'http:')
assert.ok(['127.0.0.1', 'localhost'].includes(site.hostname) && site.port)
const origin = site.origin
const callbackHost = site.hostname === 'localhost' ? '127.0.0.1' : '127.0.0.2'
const browser = await chromium.launch({
  channel:process.platform==='win32' && !process.env.PLAYWRIGHT_BROWSERS_PATH ? 'msedge' : undefined,
})
const ctx = await browser.newContext()
const page = await ctx.newPage()
const verifier = randomBytes(32).toString('base64url')
const challenge = createHash('sha256').update(verifier).digest('base64url')
let approved
const local = createServer((req, res) => {
  if (req.url.startsWith('/symbia-callback?')) {
    approved = { url: req.url, cookie: !!req.headers.cookie, referrer: !!req.headers.referer }
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Ready')
  } else res.writeHead(404).end()
})
const post = async (path, body) =>
  fetch(origin + path, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
try {
  await new Promise((resolve, reject) =>
    local.once('error', reject).listen(0, callbackHost, resolve),
  )
  const callback = 'http://' + callbackHost + ':' + local.address().port + '/symbia-callback'
  const signedIn = await ctx.request.post(origin + '/api/v1/auth/demo', { data: { userId: 'bob' } })
  assert.equal(signedIn.status(), 200)
  async function start() {
    const request = await post('/desktop/request', { challenge, callback })
    assert.equal(request.status, 200)
    const id = (await request.json()).request
    await page.goto(origin + '/desktop/authorize/' + id)
    assert.equal(await page.locator('code').textContent(), id.slice(0, 8))
    assert.match(await page.locator('main').textContent(), /bob/)
    assert.equal(await page.getByRole('checkbox').isChecked(), false)
  }
  await start()
  await page.locator('[data-do=deny]').click()
  await page.getByText(/Access denied/).waitFor()
  assert.equal(approved, undefined)
  await start()
  await page.getByRole('checkbox').check()
  await page.locator('[data-do=approve]').click()
  await page.getByText('Ready', { exact: true }).waitFor({ timeout: 8000 })
  assert.match(approved.url, /^\/symbia-callback\?ref=[a-zA-Z0-9_-]{43}$/)
  assert.equal(approved.cookie, false)
  assert.equal(approved.referrer, false)
  const reference = new URL(approved.url, callback).searchParams.get('ref')
  const exchange = await post('/desktop/exchange', { reference, verifier })
  assert.equal(exchange.status, 200)
  const { access, connection } = await exchange.json()
  assert.equal(connection.owner, 'bob')
  const status = () =>
    fetch(origin + '/desktop/status', { headers: { authorization: 'Bearer ' + access } })
  assert.equal((await (await status()).json()).canRecord, true)
  await page.goto(origin + '/desktop/connections')
  const row = page.locator('[data-grant="' + connection.id + '"]')
  await row.locator('[data-do=read]').click()
  await row.locator('p').filter({ hasText: /Read only/ }).waitFor()
  assert.equal((await (await status()).json()).canRecord, false)
  await row.locator('[data-do=revoke]').click()
  await row.waitFor({ state: 'detached' })
  assert.equal((await status()).status, 401)
  console.log(
    'Desktop browser consent, denial, cookie-free loopback, downgrade and revocation passed.',
  )

  // The external assistant uses the same personal library as the site. The
  // callback stays inside this browser test and never receives a site cookie.
  const redirectHost = site.hostname === 'localhost' ? '127.0.0.1' : 'localhost'
  const redirect = 'http://' + redirectHost + ':' + local.address().port + '/mcp-callback'
  const name = 'Permission test ' + randomBytes(8).toString('hex')
  const register = await post('/oauth/register', {client_name:name,redirect_uris:[redirect]})
  assert.equal(register.status,201)
  const {client_id} = await register.json()
  const metadata = await ctx.request.get(origin+'/.well-known/oauth-protected-resource/mcp')
  assert.equal(metadata.status(),200)
  const {resource} = await metadata.json()
  const query = new URLSearchParams({
    client_id,redirect_uri:redirect,response_type:'code',resource,
    code_challenge:challenge,code_challenge_method:'S256',scope:'experience:read experience:write',
  })
  let code
  await page.route(redirect+'?*',async route=>{
    const request=route.request()
    const headers=await request.allHeaders()
    assert.ok(!headers.cookie && !headers.referer)
    code=new URL(request.url()).searchParams.get('code')
    return route.fulfill({status:200,contentType:'text/plain',body:'Permission selected'})
  })
  await page.goto(origin+'/oauth/authorize?'+query)
  await page.getByText(/其他助手写入的记录/).waitFor()
  assert.equal(await page.locator('input:not([type=checkbox])').count(),0)
  const grant = page.getByRole('button',{name:'确认允许'})
  assert.ok(await grant.isDisabled())
  const current = async()=> (await ctx.request.get(origin+'/api/v1/state')).json()
  const before = await current()
  await page.getByText(before.experienceMode==='private'?/此助手即可写入/:/当前禁止助手写入/).waitFor()
  await page.getByRole('checkbox',{name:/读取私密经验/}).check()
  assert.ok(!await page.getByRole('checkbox',{name:/写入私密经验/}).isChecked())
  await grant.click()
  await page.getByText('Permission selected',{exact:true}).waitFor()
  assert.ok(code)
  const token = await fetch(origin+'/oauth/token',{
    method:'POST',redirect:'error',
    body:new URLSearchParams({grant_type:'authorization_code',client_id,code,redirect_uri:redirect,
      code_verifier:verifier,resource}),
  })
  assert.equal(token.status,200)
  const credential = await token.json()
  try {
    assert.equal(credential.scope,'experience:read')
    const state=await current()
    const issued=state.tokens.find(token=>token.name===name)
    assert.equal(issued?.space,'personal')
    assert.deepEqual(issued.scopes,['experience:read'])
    assert.equal(state.experienceMode,before.experienceMode)
  } finally {
    const revoke = await fetch(origin+'/oauth/revoke',{
      method:'POST',redirect:'error',body:new URLSearchParams({client_id,token:credential.access_token}),
    })
    assert.equal(revoke.status,200)
  }
  assert.ok(!(await current()).tokens.some(token=>token.name===name))
  console.log('Personal library consent, independent read access, privacy mode and OAuth revocation passed.')
} finally {
  await ctx.request.post(origin + '/api/v1/logout', { data: {} }).catch(() => {})
  await browser.close()
  local.close()
}
