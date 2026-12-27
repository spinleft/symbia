// Sign into a disposable loopback Rust demo, then exercise packaged NSH without
// editing content. CI first runs agent-roundtrip.mjs to create a published post.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const site = new URL(process.env.SYMBIA_READER_TEST_URL)
assert.equal(site.protocol,'http:')
assert.ok(['127.0.0.1','localhost'].includes(site.hostname) && site.port)
assert.equal(site.href,site.origin+'/')
const browser = await chromium.launch({ channel: process.platform==='win32' ? 'msedge' : undefined })
try {
  const context=await browser.newContext({viewport:{width:1271,height:940}})
  const response=await context.request.get(site.origin+'/api/v1/state')
  assert.equal(response.status(),200)
  let state=await response.json()
  assert.ok(state.demo,'Use an isolated --demo instance')
  if (!state.user?.id) {
    const login=await context.request.post(site.origin+'/api/v1/auth/demo',{data:{userId:'alice'}})
    assert.equal(login.status(),200)
    state=await (await context.request.get(site.origin+'/api/v1/state')).json()
    assert.equal(state.user?.id,'alice')
  }
  const post=state.items.find(item=>item.status==='published')
  assert.ok(post,'The smoke test requires a published post')
  const page=await context.newPage()
  const problems=[]
  const assets=new Set()
  page.on('pageerror',err=>problems.push(err.name))
  page.on('response',r=>{
    const {origin,pathname}=new URL(r.url())
    if (origin===site.origin && r.ok()) assets.add(pathname)
  })
  page.on('request',r=>{
    const {origin,pathname}=new URL(r.url())
    if (/^\/(api|home)\//.test(pathname) && (origin!==site.origin || r.method()!=='GET')) {
      problems.push('unexpected API request: '+r.method()+' '+pathname)
    }
  })
  const home=await page.goto(site.href)
  assert.equal(home.status(),200)
  await page.locator('script#nsh-app').waitFor({state:'attached'})
  await page.getByRole('button',{name:'帖子排序'}).waitFor()
  await page.getByRole('link').filter({hasText:post.title}).first().click()
  await page.getByRole('heading',{name:post.title}).waitFor()
  await page.waitForURL(site.origin+'/#/read/'+encodeURIComponent(post.id))
  assert.ok(assets.has('/api/v1/state'))
  assert.ok(assets.has('/api/v1/items/'+encodeURIComponent(post.id)))
  assert.ok([...assets].some(path=>/^\/nsh\.[\da-f]+\.wasm$/.test(path)))
  await page.goto(site.origin+'/#/me/posts')
  await page.getByText('@'+state.user.id,{exact:true}).waitFor()
  await page.getByRole('button',{name:'发布',exact:true}).click()
  const editor=page.frameLocator('iframe[title="帖子编辑器"]')
  await editor.getByRole('textbox',{name:'标题',exact:true}).waitFor()
  await editor.getByRole('button',{name:'返回',exact:true}).click()
  await page.waitForURL(site.origin+'/#/me/posts')
  await page.setViewportSize({width:390,height:820})
  await page.reload()
  await page.getByText('@'+state.user.id,{exact:true}).waitFor()
  assert.deepEqual(problems,[])
  console.log('Verified the packaged NSH Web client, post, editor, and refreshed profile.')
} finally {
  await browser.close()
}
