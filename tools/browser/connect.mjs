// Read-only Playwright checks for the local Symbia setup guide.
// Never activate a custom URI or touch the system clipboard.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright'

const origin = new URL(process.env.SYMBIA_READER_TEST_URL)
assert(['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname))
assert(!origin.username && !origin.password)
const folder = 'target/connect'
await mkdir(folder, {recursive: true})
const browser = await chromium.launch({
  channel: process.platform === 'win32' ? 'msedge' : undefined,
  args: ['--enable-unsafe-swiftshader', '--disable-features=Vulkan'],
})

async function checkLaunch(page, agent, endpoint) {
  const link = new URL(await page.locator('#launch').getAttribute('href'))
  assert.equal(await page.locator('#endpoint').textContent(), endpoint)
  if (agent === 'vscode-copilot') {
    assert.equal(link.protocol + link.pathname, 'vscode:mcp/install')
    const config = JSON.parse(decodeURIComponent(link.search.slice(1)))
    assert.equal(config.name, 'symbia')
    assert.equal(config.url, endpoint)
    return
  }
  const qoder = agent === 'qoder-ide'
  assert.equal(link.protocol + '//' + link.host + link.pathname, qoder
    ? 'qoder://aicoding.aicoding-deeplink/mcp/add'
    : 'cursor://anysphere.cursor-deeplink/mcp/install')
  assert.equal(link.searchParams.get('name'), 'symbia')
  const data = Buffer.from(link.searchParams.get('config'), 'base64').toString()
  const config = JSON.parse(qoder ? decodeURIComponent(data) : data)
  assert.equal(config.url, endpoint)
}

async function checkZip(page, href, sha256) {
  const url = new URL(href, origin)
  assert.equal(url.origin, origin.origin)
  const reply = await page.request.get(url.href, {maxRedirects: 0})
  assert.equal(reply.status(), 200)
  assert.equal(reply.headers()['content-type'], 'application/zip')
  const bytes = await reply.body()
  assert.equal(bytes.readUInt32LE(), 0x04034b50)
  if (sha256) assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, href)
}

const page = await browser.newPage({viewport:{width:1280,height:960}})
page.setDefaultTimeout(12_000)
const errors = []
page.on('pageerror', error => errors.push(error.message))
await page.addInitScript(() => {
  Object.defineProperty(navigator, 'clipboard', {value:{
    async writeText(text) { window.copied = text },
  }})
})
const agent = id => page.locator('#agents button[data-agent="' + id + '"]')
async function reveal(selector) {
  const control = page.locator(selector)
  const collapsed = control.locator('xpath=ancestor::details[not(@open)]')
  for (let n = await collapsed.count(); n > 0; --n) {
    await collapsed.first().locator('summary').first().click()
  }
  return control
}
async function checkProfile(profile) {
  assert.equal(await page.locator('#agent-name').innerText(), profile.name)
  assert.equal(await page.locator('#agent-select').inputValue(), profile.id)
  for (const [selector, value] of [
    ['#install-prompt', profile.prompt],
    ['#skill-guide', profile.skillGuide],
    ['#plugin-guide', profile.pluginGuide],
    ['#config', profile.config],
  ]) {
    assert(value.trim(), profile.id)
    const shown = await page.locator(selector).evaluate(node => node.value ?? node.textContent)
    assert.equal(shown.trim(), value.trim(), profile.id)
  }
  const kit = new URL(await page.locator('#kit').getAttribute('href'), origin)
  assert.equal(kit.href, new URL('/connect/kits/' + profile.id + '.zip', origin).href)
  assert.match(profile.sha256, /^[a-f0-9]{64}$/)
  assert.equal(await page.locator('#kit-name').textContent(), profile.id + '.zip · SHA-256')
  assert.equal(await page.locator('#kit-hash').textContent(), profile.sha256)
  assert.equal(await page.locator('#copy-prompt').innerText(), '复制接入提示词')
  await page.evaluate(() => { window.copied = '' })
  await (await reveal('#copy-prompt')).click()
  await page.waitForFunction(() => Boolean(window.copied))
  assert.equal(await page.evaluate(() => window.copied), profile.prompt, profile.id)
}
async function checkRelease(release) {
  assert.match(release.version, /^\d+\.\d+\.\d+/)
  assert.equal(release.checkIntervalDays, 7)
  assert(await page.locator('#release-version').isVisible())
  assert.equal(await page.locator('#release-version').innerText(), release.version)
  assert(await page.locator('#release-notes').isHidden())
  await page.locator('#release summary').click()
  assert.equal(await page.locator('#release-notes').textContent(), release.notes)
  assert.equal(await page.locator('#check-interval').textContent(), String(release.checkIntervalDays))
  assert.match(await page.locator('#release').innerText(), /无法读取本机版本/)
  assert.equal(await page.locator('#manifest').getAttribute('href'), '/connect/manifest.json')
  const status = await page.locator('#signing-status').innerText()
  if (release.signingKey) {
    assert.match(release.signingKey, /^[a-f0-9]{64}$/i)
    assert.match(status, /未验证签名/)
    assert.equal(await page.locator('#signing-key').innerText(), release.signingKey)
    assert(await page.locator('#signature').isVisible())
    assert.equal(await page.locator('#signature').getAttribute('href'), '/connect/manifest.sig')
  } else {
    assert.match(status, /不能自动更新.*手动核对/)
    assert(await page.locator('#signing-guide').isHidden())
    assert(await page.locator('#signature').isHidden())
    assert.equal(await page.locator('#signature').getAttribute('href'), null)
  }
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  await page.locator('#release summary').click()
}
const shot = async name => {
  await page.evaluate(() => window.scrollTo(0, 0))
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  await page.screenshot({path:folder + '/' + name + '.png', animations:'disabled'})
}
try {
  await page.goto(new URL('/connect', origin).href)
  await page.locator('#setup').waitFor()
  const profileUrl = new URL('/connect/profiles', origin).href
  const data = await (await page.request.get(profileUrl)).json()
  const {origin: site, profiles, release} = data
  assert(['localhost','127.0.0.1','[::1]'].includes(new URL(site).hostname))
  const endpoint = site + '/mcp'
  const byId = new Map(profiles.map(profile => [profile.id, profile]))
  const harness = byId.get('deepseek-harness')
  assert.equal(byId.size, 12)
  assert.equal(new Set(profiles.map(profile => profile.prompt)).size, 12)
  assert.equal(await page.locator('#agents button').count(), 12)
  assert(await page.locator('#agent-select').isHidden())
  await checkRelease(release)
  const manifest = await page.request.get(new URL('/connect/manifest.json', origin).href, {maxRedirects:0})
  assert.equal(manifest.status(), 200)
  assert((await manifest.text()).includes(harness.sha256))
  if (release.signingKey) {
    const signature = await page.request.get(new URL('/connect/manifest.sig', origin).href, {maxRedirects:0})
    assert.equal(signature.status(), 200)
    assert.match((await signature.text()).trim(), /^[a-f0-9]{128}$/i)
  }
  await checkProfile(harness)
  assert.equal(new URL(page.url()).search, '?agent=deepseek-harness')
  await page.locator('#result[data-state=ok]').waitFor()
  assert.equal(await page.locator('#stages [data-state=ok]').count(), 5)
  assert.equal(await page.locator('#stages li').nth(2).locator('span').innerText(), 'v' + release.version)
  await shot('desktop')
  const mcp = new URL('/mcp', origin).href
  const mismatchedVersion = route => {
    const request = route.request().postDataJSON()
    if (request.params?.name !== 'get_symbia_capabilities') return route.continue()
    return route.fulfill({json:{jsonrpc:'2.0', id:request.id, result:{structuredContent:{integrationVersion:'0.0.0'}}}})
  }
  await page.route(mcp, mismatchedVersion)
  await page.locator('#run-test').click()
  await page.locator('#result[data-state=failed]').waitFor()
  assert.equal(await page.locator('#stages [data-state=ok]').count(), 2)
  assert.match(await page.locator('#result').innerText(), /版本不一致/)
  await page.unroute(mcp, mismatchedVersion)
  await page.route('**/.well-known/oauth-protected-resource/mcp', route => route.fulfill({status:200, json:{}}), {times:1})
  await page.locator('#run-test').click()
  await page.locator('#result[data-state=failed]').waitFor()
  assert.equal(await page.locator('#stages [data-state=ok]').count(), 4)
  for (const profile of profiles) {
    await agent(profile.id).click()
    await checkProfile(profile)
    await checkZip(page, await page.locator('#kit').getAttribute('href'), profile.sha256)
    if (['qoder-ide','vscode-copilot','cursor'].includes(profile.id)) {
      await checkLaunch(page, profile.id, endpoint)
    }
  }
  await page.goto(new URL('/connect?agent=qoder-ide', origin).href)
  await page.locator('#setup').waitFor()
  await checkProfile(byId.get('qoder-ide'))
  await checkLaunch(page, 'qoder-ide', endpoint)
  await (await reveal('#copy-url')).click()
  await page.waitForFunction(url => window.copied === url, endpoint)
  await page.locator('#result[data-state=ok]').waitFor()

  // A failed request must replace the prior success, then a copy can retry.
  await page.route('**/mcp', route => route.fulfill({status:503, json:{error:'offline'}}), {times:1})
  await page.locator('#run-test').click()
  await page.locator('#result[data-state=failed]').waitFor()
  await agent('deepseek-harness').click()
  await page.evaluate(() => { window.copied = '' })
  await (await reveal('#copy')).click()
  await page.locator('#result[data-state=ok]').waitFor()
  const config = await page.evaluate(() => window.copied)
  assert(config.includes(endpoint) && config.includes('@deepseek-ai/dsh-mcp-client'))
  await (await reveal('#proof')).click()
  await page.locator('#challenge').waitFor()
  const query = (await page.locator('#challenge').innerText()).match(/symbia-check-[a-f0-9]{32}/)?.[0]
  assert(query)
  await page.waitForFunction(value => window.copied.includes(value), query)
  assert.equal(await page.locator('#receipt[data-state=ok]').count(), 0)
  const search = await page.request.post(new URL('/mcp', origin).href, {
    headers:{accept:'application/json, text/event-stream'},
    data:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'search_knowledge',arguments:{query}}},
    maxRedirects:0,
  })
  assert.equal(search.status(), 200)
  assert(Array.isArray((await search.json()).result.structuredContent.items))
  await page.locator('#receipt[data-state=ok]').waitFor()

  for (const [id, cli] of [['gemini-cli','gemini'], ['claude-code','claude']]) {
    await agent(id).click()
    assert.equal(await page.locator('#snippet').textContent(), cli + ' mcp add --transport http symbia ' + endpoint)
  }
  await agent('codex').click()
  await (await reveal('#copy')).click()
  await page.waitForFunction(url => window.copied === 'codex mcp add symbia --url ' + url, endpoint)
  await page.locator('#result[data-state=ok]').waitFor()
  assert(await page.locator('#receipt').isHidden())
  await agent('workbuddy').click()
  const skills = page.locator('#wb-skills a[download]')
  assert.equal(await skills.count(), 3)
  for (const link of await skills.all()) await checkZip(page, await link.getAttribute('href'))
  await page.setViewportSize({width:390,height:844})
  await page.locator('#agent-select').waitFor()
  assert(await page.locator('#agents').isHidden())
  await page.locator('#agent-select').selectOption('deepseek-harness')
  assert.equal(await page.locator('#agent-name').innerText(), 'DeepSeek Harness')
  await page.locator('#agent-select').selectOption('workbuddy')
  await checkProfile(byId.get('workbuddy'))
  await (await reveal('#wb-skills')).waitFor()
  await page.locator('#agent-select').selectOption('deepseek-harness')
  await checkProfile(harness)
  await shot('mobile')
  await checkRelease(release)
  // No access to the system clipboard must leave a usable selected address.
  await page.locator('#agent-select').selectOption('workbuddy')
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('denied') } })
  await page.locator('#copy-prompt').click()
  await page.locator('#prompt-note[data-state=failed]').waitFor()
  assert(await page.locator('#install-prompt').isVisible())
  assert.equal(await page.evaluate(() => getSelection().toString()), byId.get('workbuddy').prompt)
  await (await reveal('#copy')).click()
  await page.locator('#action-note[data-state=failed]').waitFor()
  assert.equal(await page.evaluate(() => getSelection().toString()), endpoint)
  await page.locator('#result[data-state=ok]').waitFor()
  // Exercise the other signing state without changing the server's configuration.
  const alternate = {...release, signingKey:release.signingKey ? null : 'ab'.repeat(32)}
  await page.route(profileUrl, route => route.fulfill({json:{...data, release:alternate}}), {times:1})
  await page.goto(new URL('/connect?agent=unknown&url=https://evil.invalid',origin).href)
  await page.locator('#setup').waitFor()
  await checkRelease(alternate)
  await checkProfile(harness)
  assert.equal(new URL(page.url()).search, '?agent=deepseek-harness')
  assert.equal(await page.locator('#endpoint').textContent(),endpoint)
  assert.deepEqual(errors, [])
  console.log('Verified 12 setup prompts and ZIP hashes, signing guidance, launch links, five service checks, version mismatch, retry, live MCP receipt and 390px setup.')
} catch (error) {
  await page.screenshot({path:folder + '/error.png'}).catch(() => {})
  throw error
} finally {
  await browser.close()
}
