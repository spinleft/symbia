// Disposable --demo instances only. Leaves a pending proposal belonging to alice.
// SYMBIA_READER_TEST_URL=http://127.0.0.1:3386 node tools/browser/nsh-review.mjs --write-demo [--defer]
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'

const {values}=parseArgs({options:{'write-demo':{type:'boolean'},defer:{type:'boolean'}}})
assert.ok(values['write-demo'],'Explicit --write-demo required')
const site=new URL(process.env.SYMBIA_READER_TEST_URL)
assert.equal(site.protocol,'http:')
assert.ok(['127.0.0.1','localhost'].includes(site.hostname) && site.port)
assert.equal(site.href,site.origin+'/')
const {origin}=site
const suffix=Array.from(randomBytes(12),b=>String.fromCharCode(97+b%26)).join('')
const title='图文草稿核对 '+suffix
const grantName='Review '+suffix
const browser=await chromium.launch({
  channel:process.platform==='win32' && !process.env.PLAYWRIGHT_BROWSERS_PATH ? 'msedge' : undefined,
})
try {
  const context=await browser.newContext({viewport:{width:1271,height:1024}})
  async function member(path,data,method=data?'POST':'GET') {
    const headers={Origin:origin,'Idempotency-Key':randomUUID()}
    if (path!=='/api/v1/auth/demo' && path!=='/api/v1/state') headers['X-Symbia-Account']='alice'
    const response=await context.request.fetch(origin+path,{method,headers,data,maxRedirects:0})
    assert.equal(response.status(),200,method+' '+path+' returned '+response.status())
    return response.json()
  }
  async function login(userId) {
    await member('/api/v1/auth/demo',{userId})
    assert.equal((await member('/api/v1/state')).user.id,userId)
  }
  assert.equal((await member('/api/v1/state')).demo,true,'Use a disposable --demo instance')
  await login('alice')
  const before=await member('/home/inbox')
  if (values.defer) assert.ok(!before.later?.length,'Restoring would also change other deferred reviews')

  // Give the agent permission to submit text only. It never receives a session
  // cookie or any image bytes, and its credential is revoked before editing.
  const {token}=await member('/api/v1/tokens',{name:grantName,scopes:['draft:create']})
  let proposal
  try {
    const response=await fetch(origin+'/api/v1/proposals',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{Origin:origin,Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':randomUUID()},
      body:JSON.stringify({eventId:'review-'+suffix,target:{action:'article'},publicPayload:{title,body:'请补充图片后核对。'}}),
    })
    assert.equal(response.status,200,'Could not submit the test proposal')
    proposal=await response.json()
    assert.equal(proposal.status,'pending')
  } finally {
    const grant=(await member('/api/v1/state')).tokens.find(t=>t.name===grantName)
    assert.ok(grant,'Test grant missing')
    await member('/api/v1/tokens/'+encodeURIComponent(grant.id),undefined,'DELETE')
  }
  async function image(file,caption) {
    const data=await readFile(new URL('../local/seed-content/'+file,import.meta.url),'base64')
    return {data,caption}
  }
  const review='/api/v1/proposals/'+encodeURIComponent(proposal.id)+'/review'
  const body='正文开始。\n\n![](attachment:2)\n\n正文结束。\n\n[symbia-cover]: attachment:1'
  const edited=await member(review,{
    action:'edit',revision:proposal.revision,publicPayload:{title,body},
    images:[await image('notes-cover.webp','笔记封面'),await image('sound.webp','声音插图')],
  })
  assert.equal(edited.revision,2)
  const urls=edited.images.map(i=>origin+'/api/v1/draft-images/'+encodeURIComponent(i.id))
  assert.equal(new Set(urls).size,2)
  const page=await context.newPage()
  const errors=[],photos=[],decisions=[]
  page.on('pageerror',e=>errors.push(e.name))
  page.on('request',r=>{if (r.url()===origin+review) decisions.push(r.method())})
  page.on('response',r=>{if (urls.includes(r.url())) photos.push(r)})
  const button=name=>page.getByRole('button',{name,exact:true})
  async function checkText() {
    const text=await page.locator('body').innerText()
    assert.doesNotMatch(text,/attachment:|symbia-cover|图片加载失败/)
    assert.match(text,/封面 · 笔记封面[\s\S]*正文开始。[\s\S]*插图 1 · 声音插图[\s\S]*正文结束。/)
  }
  await page.goto(site.href+'#/me/pending')
  await button(title).click()
  await button('审核发布').waitFor()
  await checkText()
  assert.equal(photos.length,0)
  const gate=Promise.withResolvers()
  await page.route(urls[1],async route=>{await gate.promise;await route.continue()})
  try {
    await button('审核发布').click()
    await page.getByRole('button',{name:'确认公开发布',disabled:true}).waitFor()
    await page.locator('[aria-label="封面 · 笔记封面"] img').waitFor()
    assert.equal(await button('确认公开发布').isDisabled(),true)
  } finally {
    gate.resolve()
  }
  await page.getByRole('button',{name:'确认公开发布',disabled:false}).waitFor()
  await checkText()
  for (const label of ['封面 · 笔记封面','插图 1 · 声音插图']) {
    const img=page.locator('[aria-label="'+label+'"] img')
    assert.ok(await img.evaluate(async i=>{await i.decode();return i.naturalWidth>0 && i.naturalHeight>0}))
  }
  assert.deepEqual(photos.map(r=>r.url()).sort(),[...urls].sort())
  for (const response of photos) {
    assert.equal(response.request().method(),'GET')
    assert.equal(response.request().headers()['x-symbia-account'],'alice')
    assert.equal(response.status(),200)
    assert.equal(response.headers()['content-type'],'image/webp')
    assert.match(response.headers()['cache-control'],/no-store/)
  }
  await button('取消').click()
  await button('审核发布').waitFor()
  assert.equal(await page.locator('[aria-label="封面 · 笔记封面"] img').count(),0)
  if (values.defer) {
    const slot='proposal/'+proposal.id+'/'+edited.revision
    const restore=page.getByRole('button',{name:/恢复稍后处理的草稿/})
    const badge=async()=>Number((await button('待确认').innerText()).replace(/\D/g,''))
    assert.equal(await badge(),before.pendingCount+1)
    await button('稍后处理').click()
    await restore.waitFor()
    const later=await member('/home/inbox')
    assert.deepEqual(later.later,[slot])
    assert.equal(later.pendingCount,before.pendingCount)
    assert.equal(await badge(),later.pendingCount)
    await page.reload()
    await restore.waitFor()
    assert.equal(await button(title).count(),0)
    assert.equal(await badge(),later.pendingCount)
    await restore.click()
    await button(title).waitFor()
    const restored=await member('/home/inbox')
    assert.ok(!restored.later?.length)
    assert.equal(restored.pendingCount,before.pendingCount+1)
    assert.equal(await badge(),restored.pendingCount)
    console.log('Verified deferral across reload, restoration and pending counts.')
  }
  assert.deepEqual(decisions,[])
  const pending=(await member('/api/v1/proposals')).proposals.find(p=>p.id===proposal.id)
  assert.equal(pending?.status,'pending')
  assert.equal(pending.revision,edited.revision)

  // Editing a proposal saves another pending revision, never an approval.
  const slot='proposal/'+proposal.id+'/'+pending.revision
  const revisedTitle=title+' 已修改'
  await page.goto(site.href+'#/draft/'+encodeURIComponent(slot))
  await button('查看大图').waitFor()
  await button('查看封面大图').click()
  await button('关闭图片').click()
  await page.getByRole('textbox',{name:'标题',exact:true}).fill(revisedTitle)
  await button('保存草稿').click()
  await page.waitForURL(site.href+'#/me/pending')
  await button(revisedTitle).waitFor()
  const revision=(await member('/api/v1/proposals')).proposals.find(p=>p.id===proposal.id)
  assert.equal(revision.status,'pending')
  assert.equal(revision.revision,pending.revision+1)
  assert.equal(revision.publicPayload.title,revisedTitle)
  assert.equal(revision.publicPayload.body,body)
  assert.deepEqual(revision.images,pending.images)
  assert.deepEqual(decisions,['POST'])
  await login('bob')
  await page.reload()
  await page.getByText('@bob',{exact:true}).waitFor()
  assert.equal(await button(title).count(),0)
  assert.equal(await button(revisedTitle).count(),0)
  for (const url of urls) {
    const other=await context.request.get(url,{headers:{'X-Symbia-Account':'bob'},maxRedirects:0})
    assert.equal(other.status(),404)
    assert.equal((await fetch(url,{redirect:'error'})).status,401)
  }
  assert.deepEqual(errors,[])
  console.log('Verified private cover and inline photo, review cancellation and account isolation.')
} finally {
  await browser.close()
}
