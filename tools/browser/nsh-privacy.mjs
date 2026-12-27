// Only use an isolated --demo database. Switching off pauses automation and
// revokes knowledge grants, so bob must be a disposable test account.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chromium} from 'playwright'

assert.ok(process.argv.includes('--write-demo'),'Explicit --write-demo required')
const site=new URL(process.env.SYMBIA_READER_TEST_URL)
assert.ok(['localhost','127.0.0.1'].includes(site.hostname) && site.protocol==='http:' && site.port)
const {origin}=site
assert.equal(site.href,origin+'/')
const browser=await chromium.launch({
  channel:process.platform==='win32' && !process.env.PLAYWRIGHT_BROWSERS_PATH ? 'msedge' : undefined,
})
try {
  const context=await browser.newContext({baseURL:origin,viewport:{width:1220,height:900}})
  context.setDefaultTimeout(12000)
  const errors=[]
  context.on('page',page=>page.on('pageerror',e=>errors.push(e.message)))
  async function api(path,data) {
    const headers=data ? {Origin:origin,'X-Symbia-Account':'bob','Idempotency-Key':randomUUID()} : {}
    const res=await context.request.fetch('/api/v1/'+path,{method:data?'POST':'GET',data,headers,maxRedirects:0})
    assert.equal(res.status(),200,path)
    return res.json()
  }
  assert.equal((await api('state')).demo,true)
  await api('auth/demo',{userId:'bob'})
  const initial=await api('state')
  assert.equal(initial.user.id,'bob')
  assert.equal(initial.experienceMode,'manual')
  assert.equal(typeof initial.experienceRevision,'string')
  assert.ok(!initial.interactiveConnection && initial.connections.every(c=>c.provider==='demo'))
  const notes=async()=> (await api('experiences/search',{space:'personal'})).experiences
  assert.equal((await notes()).length,0,'Use a fresh disposable bob account')

  const settings=await context.newPage()
  const page=await context.newPage()
  const button=(name,tab=page)=>tab.getByRole('button',{name,exact:true})
  const input=name=>page.getByRole('textbox',{name,exact:true})
  const response=(path,tab=page)=>tab.waitForResponse(origin+'/api/v1/'+path)
  const modes={private:'自动私密保存',manual:'手动保存',off:'不保留新经验'}
  const status=mode=>settings.getByText('当前设置为「'+modes[mode]+'」。')
  let revision=initial.experienceRevision
  async function setMode(mode) {
    const choice=settings.getByRole('radio',{name:modes[mode],exact:true})
    await choice.click()
    await settings.getByText(/更改保存方式会撤销知识自动整理授权/).waitFor()
    if (mode==='off') await settings.getByText(/保存后会暂停个人自动化/).waitFor()
    const [saved,state]=await Promise.all([
      response('experiences/mode',settings),response('state',settings),button('保存设置',settings).click(),
    ])
    assert.equal(saved.status(),200)
    assert.equal(saved.request().postDataJSON().experienceRevision,revision)
    const updated=await state.json()
    assert.equal(updated.experienceMode,mode)
    assert.equal(updated.experienceRevision,(await saved.json()).experienceRevision)
    assert.notEqual(updated.experienceRevision,revision)
    revision=updated.experienceRevision
    await status(mode).waitFor()
    assert.ok(await choice.isChecked())
  }

  // Hold a real request in transit until a second tab changes the policy.
  // No responses are mocked. This exercises the precondition before polling.
  async function conflict(path,action,mode) {
    const held=Promise.withResolvers(), old=revision
    await page.route('**/api/v1/'+path,route=>held.resolve(route),{times:1})
    const [stale]=await Promise.all([
      response(path),button(action).click(),
      held.promise.then(async route=>{
        assert.equal(route.request().postDataJSON().experienceRevision,old)
        await setMode(mode)
        await route.continue()
      }),
    ])
    assert.equal(stale.status(),409)
    assert.equal((await stale.json()).error,'Privacy settings changed')
    await page.getByText(/隐私设置已在其他页面更改/).waitFor()
  }

  const question=input('向 Agent 提问')
  async function ask(message,{temporary=true,reference=false,history=[],capture='disabled'}={}) {
    await question.fill(message)
    const [result]=await Promise.all([response('ask'),button('发送').click()])
    assert.equal(result.status(),200)
    const body=result.request().postDataJSON()
    assert.equal(body.connectionId,'demo')
    assert.equal(body.experienceRevision,revision)
    assert.equal(body.temporary,temporary)
    assert.equal(body.useExperiences,reference)
    assert.deepEqual(body.history,history)
    const reply=await result.json()
    assert.equal(reply.mode,'demo')
    assert.equal(reply.experienceCapture,capture)
    assert.equal(reply.historyCount,history.length)
    if (!reference) assert.equal(reply.privateCount,0)
    await page.getByText(message,{exact:true}).waitFor()
    return reply
  }

  await settings.goto('/#/settings/experience')
  await status('manual').waitFor()
  await setMode('private')
  await page.goto('/#/me/agent')
  const first='Note · 临时观察 · 遮光后出苗时间延长。'
  const reply=await ask(first)
  await ask('还有哪些对照条件？',{history:[
    {role:'user',content:first},{role:'assistant',content:reply.answer},
  ]})
  await page.getByText(/临时会话 · 未自动保存 · 参考了前 1 轮对话/).waitFor()
  assert.deepEqual(await notes(),[])
  await button('新对话').click()
  await page.getByText(first,{exact:true}).waitFor({state:'hidden'})
  await button('自动私密保存').click()
  const title='日照试验', summary='调整光照后出苗更整齐。'
  const message='Note · '+title+' · '+summary
  await ask(message,{temporary:false,capture:'saved'})
  await page.getByText('已自动保存摘要到我的经验',{exact:true}).waitFor()
  const [saved]=await notes()
  assert.equal(saved.title,title)
  assert.equal(saved.summary,summary)
  assert.equal(saved.space,'personal')
  assert.equal(saved.origin,'agent')
  console.log('Verified temporary follow-up, history reset and opt-in demo capture.')

  await question.fill('Note · 过期请求 · 这条记录不应保存。')
  await conflict('ask','发送','manual')
  await button('自动私密保存').waitFor({state:'hidden'})
  assert.equal(await question.inputValue(),'')
  assert.equal(await page.getByText(message,{exact:true}).count(),0)
  assert.equal((await notes()).length,1)

  const raw='本轮完整对话不应写入'
  await ask(raw)
  await button('手动整理经验').click()
  const manual='室温记录'
  assert.equal(await input('记录或实际观察').inputValue(),'')
  await input('标题').fill(manual)
  await input('记录或实际观察').fill('下午室温升高。')
  const [write]=await Promise.all([response('experiences'),button('保存经验').click()])
  assert.equal(write.status(),200)
  assert.equal(write.request().postDataJSON().experienceRevision,revision)
  assert.ok(!write.request().postData().includes(raw))
  const records=await notes()
  assert.equal(records.length,2)
  assert.ok(records.some(n=>n.id===saved.id))
  assert.ok(records.some(n=>n.title===manual && n.summary==='下午室温升高。'))
  console.log('Verified stale-tab conflict, cleared history and explicit manual saving.')

  await page.goto('/#/settings/experience')
  await page.getByRole('radio',{name:modes.private,exact:true}).click()
  await conflict('experiences/mode','保存设置','off')
  await page.getByText('当前设置为「不保留新经验」。').waitFor()
  assert.ok(await page.getByRole('radio',{name:modes.off,exact:true}).isChecked())
  await page.goto('/#/me/agent')
  await button('参考我的经验').click()
  const read=await ask(title,{temporary:false,reference:true})
  assert.ok(read.privateCount>0 && read.answer.includes(summary))
  assert.equal(await button('自动私密保存').count(),0)
  assert.equal(await button('手动整理经验').count(),0)
  await button('新对话').click()
  const clean=await ask(title)
  assert.ok(!clean.answer.includes(summary))
  await page.goto('/#/me/experiences')
  await button('已暂停保存 · 设置').waitFor()
  assert.equal(await button('新增经验').count(),0)
  assert.deepEqual(await notes(),records)
  for (const record of records) {
    await button(record.title).click()
    await page.getByText(record.summary,{exact:true}).waitFor()
    assert.equal(await button('编辑').count(),0)
    await button('删除').click()
    const [deleted]=await Promise.all([response('experiences/'+record.id),button('确认删除').click()])
    assert.equal(deleted.status(),200)
    await button(record.title).waitFor({state:'hidden'})
  }
  assert.deepEqual(await notes(),[])
  await setMode('manual')
  assert.deepEqual(errors,[])
  console.log('Verified off mode permits deliberate recall and deletion, then restored manual mode.')
} finally {await browser.close()}
