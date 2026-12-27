// Populate a disposable loopback demo. The real provider exchange is covered
// separately in the identity fixture. This test never leaves the local site.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chromium} from 'playwright'

assert.ok(process.argv.includes('--write-demo'),'Explicit --write-demo required')
const site=new URL(process.env.SYMBIA_READER_TEST_URL)
assert.ok(['localhost','127.0.0.1'].includes(site.hostname) && site.protocol==='http:' && site.port)
const {origin}=site
const browser=await chromium.launch({
  channel:process.platform==='win32' && !process.env.PLAYWRIGHT_BROWSERS_PATH ? 'msedge' : undefined,
})
try {
  const context=await browser.newContext({baseURL:origin,viewport:{width:1240,height:900}})
  async function api(path,data) {
    const headers=data ? {Origin:origin,'X-Symbia-Account':'alice','Idempotency-Key':randomUUID()} : {}
    const res=await context.request.fetch('/api/v1/'+path,{method:data?'POST':'GET',data,headers,maxRedirects:0})
    assert.equal(res.status(),200,path)
    return res.json()
  }
  const initial=await api('state')
  assert.equal(initial.demo,true)
  await api('auth/demo',{userId:'alice'})
  const more=cursor=>api('feed?sort=latest&limit=50&cursor='+encodeURIComponent(cursor))
  const tag='分页验证 '+randomUUID().slice(0,8)
  let count=initial.items.length, cursor=initial.feedCursor
  while(cursor && count<251) {
    const page=await more(cursor)
    count+=page.items.length
    cursor=page.nextCursor
  }
  for(let n=count;n<251;n++)
    await api('items',{title:tag+' '+n,body:'分页测试内容 '+n+' '+randomUUID()})
  const state=await api('state')
  assert.equal(state.items.length,150)
  const older=await more(state.feedCursor)
  assert.equal(older.items.length,50)
  const last=await more(older.nextCursor)
  const post=last.items[0]
  assert.ok(post?.id && !state.items.some(x=>x.id===post.id))

  const page=await context.newPage()
  page.setDefaultTimeout(12000)
  const errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  page.on('response',response=>{
    if (response.status()===429 && ['script','stylesheet','image','font'].includes(response.request().resourceType()))
      errors.push('Unexpected rate limit on a page asset')
  })
  const button=name=>page.getByRole('button',{name,exact:true})
  let fail=true
  await page.route('**/api/v1/feed?*',route=>{
    if(!fail) return route.continue()
    fail=false
    return route.fulfill({status:429,json:{error:'Too many requests'}})
  })
  await page.goto('/')
  await button('帖子排序').click()
  await page.getByText('最新',{exact:true}).click()
  await button('加载更多帖子').click()
  await page.getByText(/操作过于频繁/).waitFor()
  await button('重试加载').click()
  await page.getByText(/已加载 200 篇/).waitFor()
  await button('加载更多帖子').click()
  const card=page.getByTestId('story-'+post.id).getByRole('link').first()
  await card.click()
  await page.getByRole('heading',{name:post.title}).waitFor()
  await button('返回').click()
  await card.waitFor()
  await button('加载更多帖子').click()
  if(!cursor) await page.getByText(/已浏览到底，共/).waitFor()
  else await page.getByText(/已加载 300 篇/).waitFor()
  await page.route('**/home/answer',route=>route.fulfill({status:429,json:{error:'Too many requests'}}))
  await page.getByLabel('搜索社区内容').fill(post.title)
  await button('搜索').click()
  await page.getByText(/解答请求过于频繁/).waitFor()
  await page.getByText(/相关帖子 [1-9]/).waitFor()
  console.log('Verified three older pages, retry, reading position and search under HTTP 429.')

  // Use a real demo session for the authenticated projection. Only the
  // provider redirect and the guest projection are simulated.
  let signedIn=false,landing='/?authError=access_denied'
  await page.route('**/api/v1/state',async route=>{
    const response=await route.fetch()
    const body=await response.json()
    await route.fulfill({response,json:{...body,demo:false,githubReady:true,user:signedIn?body.user:null}})
  })
  await page.route('**/api/v1/auth/github*',route=>{
    assert.equal(route.request().url(),origin+'/api/v1/auth/github')
    signedIn=!landing.includes('authError')
    return route.fulfill({status:302,headers:{location:landing}})
  })
  await page.goto('/')
  await page.reload()
  await button('发布').click()
  await button('使用 GitHub 登录').click()
  await page.getByText(/已取消或拒绝授权/).waitFor()
  assert.equal(new URL(page.url()).search,'')
  landing='/#/onboarding'
  await button('使用 GitHub 登录').click()
  await button('跳过引导').click()
  await page.waitForURL(origin+'/#/new')
  await page.getByRole('textbox',{name:'标题',exact:true}).waitFor()
  await page.getByLabel('正文',{exact:true}).waitFor()
  signedIn=false
  landing='/'
  const target='/read/'+post.id+'?comments=1'
  await page.goto('/#'+target)
  await page.reload()
  await page.getByRole('heading',{name:post.title}).waitFor()
  await button('个人空间').click()
  await button('登录').click()
  await button('使用 GitHub 登录').click()
  await page.waitForURL(origin+'/#'+target)
  await page.getByRole('heading',{name:post.title}).waitFor()
  assert.deepEqual(errors,[])
  console.log('Verified denial, retry, first-login onboarding, editor and existing-user return with anchor.')
} finally {await browser.close()}
