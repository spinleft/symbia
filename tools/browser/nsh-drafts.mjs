// Run only on a disposable local --demo service with an empty alice draft box.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

assert.ok(process.argv.includes('--write-demo'),'Explicit --write-demo required')
const site=new URL(process.env.SYMBIA_READER_TEST_URL)
assert.ok(['localhost','127.0.0.1'].includes(site.hostname) && site.protocol==='http:' && site.port)
const {origin}=site
const browser=await chromium.launch({
  channel:process.platform==='win32' && !process.env.PLAYWRIGHT_BROWSERS_PATH ? 'msedge' : undefined,
})
try {
  const context=await browser.newContext({viewport:{width:1230,height:920}})
  const headers={Origin:origin,'X-Symbia-Account':'alice'}
  async function api(path,data) {
    const res=await context.request.fetch(origin+path,{method:data?'POST':'GET',headers:{...headers,'Idempotency-Key':randomUUID()},data,maxRedirects:0})
    assert.equal(res.status(),200,path)
    return res.json()
  }
  assert.equal((await api('/api/v1/state')).demo,true)
  await api('/api/v1/auth/demo',{userId:'alice'})
  const list=async()=> (await api('/home/composer-drafts')).drafts
  assert.deepEqual(await list(),[],'Use an empty disposable test account')
  const page=await context.newPage()
  page.setDefaultTimeout(8000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  const title=page.getByRole('textbox',{name:'标题',exact:true})
  const emptyBody=page.getByText('写下你的想法…',{exact:true}).first()
  const button=name=>page.getByRole('button',{name,exact:true})
  const photo=fileURLToPath(new URL('../local/seed-content/bread-cover.webp',import.meta.url))
  async function write(text) {
    await emptyBody.click()
    await page.keyboard.insertText(text)
  }
  async function attach() {
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),button('插入图片').click()])
    await chooser.setFiles(photo)
    await button('查看大图').waitFor()
  }
  const hasText=(node,value)=>node.text?.includes(value)||node.content?.some(child=>hasText(child,value))
  const first='本机草稿 '+randomUUID().slice(0,8), second=first+' 另一篇'
  const upload=Promise.withResolvers(), started=Promise.withResolvers()
  let failDraftWrites=false
  await page.route('**/home/composer?*',async route=>{
    const req=route.request()
    if (req.method()==='POST') {
      if (failDraftWrites) return route.fulfill({status:503,json:{error:'temporary outage'}})
      if (req.postData().length>65536) {
        started.resolve()
        await upload.promise
      }
    }
    await route.continue()
  })
  await page.goto(origin+'/#/new')
  await title.fill(first)
  await write('第一段，附大图。')
  await attach()
  await Promise.race([started.promise,page.waitForTimeout(8000).then(()=>{throw Error('No image upload')})])
  await title.fill(first+' 修改')
  await page.getByRole('link',{name:'共栖 Symbia 首页'}).click()
  assert.equal(await title.inputValue(),first+' 修改')
  upload.resolve()
  await page.waitForURL(origin+'/#/')
  const auto=await api('/home/composer?slot=new')
  assert.equal(auto.snapshot.title,first+' 修改')
  assert.equal(auto.images.length,1)
  assert.ok(hasText(auto.snapshot.doc,'第一段，附大图。'))
  console.log('Outer navigation waited for the upload and the next edit')
  await page.goto(origin+'/#/new')
  await title.waitFor()
  await button('预览').click()
  await button('查看大图').click()
  await page.getByRole('dialog',{name:'预览图片'}).waitFor()
  await page.goBack()
  await page.getByRole('dialog').waitFor({state:'hidden'})
  await page.waitForURL(origin+'/#/new')
  await page.goBack()
  await button('预览').waitFor()
  await page.waitForURL(origin+'/#/new')
  failDraftWrites=true
  await title.fill(first)
  await page.getByRole('link',{name:'共栖 Symbia 首页'}).click()
  await button('重试保存').waitFor()
  assert.equal(await title.inputValue(),first)
  await page.waitForURL(origin+'/#/new')
  failDraftWrites=false
  page.once('dialog',d=>d.accept())
  await page.reload()
  await title.waitFor()
  assert.equal(await title.inputValue(),first)
  await button('查看大图').waitFor()
  assert.equal((await api('/home/composer?slot=new')).snapshot.title,first+' 修改')
  await button('重试保存').click()
  await page.getByText('草稿已保存',{exact:true}).waitFor()
  assert.ok(hasText((await api('/home/composer?slot=new')).snapshot.doc,'第一段，附大图。'))
  await button('存为草稿').click()
  await button('继续编辑《'+first+'》').waitFor()
  assert.equal(await api('/home/composer?slot=new'),null)
  console.log('Preview, interrupted save, reload, local recovery and manual save passed')
  await page.setViewportSize({width:375,height:850})
  await button('新建草稿').click()
  await title.fill(second)
  await page.getByText('草稿已保存',{exact:true}).waitFor()
  await page.reload()
  assert.equal(await title.inputValue(),second)
  await button('存为草稿').click()
  await button('继续编辑《'+second+'》').waitFor()
  assert.equal((await list()).length,2)
  await button('继续编辑《'+first+'》').click()
  assert.equal(await title.inputValue(),first)
  await button('查看大图').waitFor()
  await title.fill(first+' 续写')
  await button('返回').click()
  await button('删除《'+first+' 续写》').click()
  await button('确认删除').click()
  await button('删除《'+second+'》').click()
  await button('确认删除').click()
  await button('删除《'+second+'》').waitFor({state:'detached'})
  assert.deepEqual(await list(),[])
  console.log('Independent drafts, narrow layout, resume and versioned removal passed')

  // Start with no server copy or attachment. Verify even the very first
  // failed upload survives a full page reload before it can be retried.
  await button('新建草稿').click()
  failDraftWrites=true
  await title.fill(first)
  await write('本机恢复正文')
  await attach()
  await button('重试保存').waitFor()
  assert.deepEqual(await list(),[])
  failDraftWrites=false
  page.once('dialog',d=>d.accept())
  await page.reload()
  assert.equal(await title.inputValue(),first)
  await button('查看大图').waitFor()
  await button('存为草稿').click()
  await button('继续编辑《'+first+'》').click()
  await title.waitFor()
  const [original]=await list()
  const target='/home/composer?slot='+encodeURIComponent(original.slot)
  const other=await api(target)
  assert.ok(hasText(other.snapshot.doc,'本机恢复正文'))
  other.snapshot.title=second
  await api(target,{revision:other.revision,snapshot:other.snapshot})
  await title.fill(first+' 冲突')
  await button('返回').click()
  await button('另存新稿').click()
  await button('继续编辑《'+first+' 冲突》').waitFor()
  const copies=await list()
  assert.equal(copies.length,2)
  assert.equal((await api(target)).snapshot.title,second)
  for (const copy of copies) {
    assert.equal(copy.imageCount,1)
    await api('/home/composer?slot='+encodeURIComponent(copy.slot),{revision:copy.revision,snapshot:null})
  }
  assert.deepEqual(await list(),[])
  assert.deepEqual(errors,[])
  console.log('First upload recovered from local storage and a concurrent edit was saved separately')

  // Exercise the actual publisher and edit endpoint, not just the working copy.
  await page.setViewportSize({width:1271,height:940})
  const seed='引用帖子 '+randomUUID().slice(0,8)
  const source=await api('/api/v1/items',{title:seed,body:'用来验证引用的正文。'})
  const heading='富文本发布 '+randomUUID().slice(0,8)
  await page.goto(origin+'/#/new')
  await title.fill(heading)
  await write('首段内容。')
  await attach()
  await page.keyboard.insertText('第二段内容。')
  await button('图片说明').click()
  await page.getByRole('textbox',{name:'图注',exact:true}).fill('面包切面')
  await button('保存').click()
  const [cover]=await Promise.all([page.waitForEvent('filechooser'),button('添加封面').click()])
  await cover.setFiles(fileURLToPath(new URL('../local/seed-content/notes-cover.webp',import.meta.url)))
  await button('更换封面').waitFor()
  await page.getByRole('textbox',{name:'搜索收集箱帖子'}).fill(seed)
  await button('加入收集箱 · '+seed).click()
  await button('插入正文 · '+seed).click()
  const picture=button('查看大图')
  // The browser viewport updates before NSH has laid out the editor node.
  // Wait for the rendered photo and reacquire it if the node was remounted.
  async function photoLayout(matches,label) {
    const deadline=Date.now()+8000
    let box
    do {
      box=await picture.boundingBox()
      if (box && matches(box)) return box
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)))
    } while (Date.now()<deadline)
    assert.fail(label+' '+JSON.stringify(box))
  }
  const wide=await photoLayout(b=>b.width>600 && b.height>350,'Wide photo layout')
  await page.setViewportSize({width:390,height:840})
  await photoLayout(b=>b.width>0 && b.width<=390 && b.height>0 && b.height<wide.height &&
    b.height<=b.width,'Photo height follows a resized viewport '+JSON.stringify(wide))
  await button('发布帖子').click()
  await page.waitForURL(/#\/read\//)
  const id=page.url().split('/').at(-1)
  const published=await api('/api/v1/items/'+id)
  assert.ok(published.item.body.startsWith('首段内容。\n\n![](attachment:2)\n\n第二段内容。'))
  assert.ok(published.item.body.endsWith('[symbia-cover]: attachment:1'))
  assert.equal(published.item.images.length,2)
  assert.equal(published.item.images[1].caption,'面包切面')
  assert.equal(published.links[0].target,source.item.id)
  assert.equal(published.links[0].version,source.item.version)
  await page.goto(origin+'/#/edit/'+id)
  await title.fill(heading+' 再编辑')
  await button('保存修改').click()
  await page.waitForURL(/#\/read\//)
  const edited=await api('/api/v1/items/'+id)
  assert.equal(edited.item.version,2)
  assert.equal(edited.item.body,published.item.body)
  assert.deepEqual(edited.item.images,published.item.images)
  assert.deepEqual(edited.links,published.links)
  assert.deepEqual(await list(),[])
  assert.deepEqual(errors,[])
  console.log('Published and re-edited inline media with caption, separate cover and versioned citation')
} finally { await browser.close() }
