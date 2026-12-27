// Replaces alice's avatar on a disposable local --demo instance.
// SYMBIA_READER_TEST_URL=http://127.0.0.1:3386 node tools/browser/nsh-avatar.mjs --write-demo
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

assert.deepEqual(process.argv.slice(2),['--write-demo'],'Explicit --write-demo required')
const site=new URL(process.env.SYMBIA_READER_TEST_URL)
assert.equal(site.protocol,'http:')
assert.ok(['127.0.0.1','localhost'].includes(site.hostname) && site.port)
assert.equal(site.href,site.origin+'/')
const photo=fileURLToPath(new URL('../local/seed-content/notes.webp',import.meta.url))
const browser=await chromium.launch({
  channel:process.platform==='win32' && !process.env.PLAYWRIGHT_BROWSERS_PATH ? 'msedge' : undefined,
})
try {
  const context=await browser.newContext({viewport:{width:1271,height:940},deviceScaleFactor:2})
  const response=await context.request.get(site.origin+'/api/v1/state',{maxRedirects:0})
  assert.equal(response.status(),200)
  const state=await response.json()
  assert.equal(state.demo,true,'Use a disposable --demo instance')
  if (!state.user?.id) {
    const login=await context.request.post(site.origin+'/api/v1/auth/demo',{
      data:{userId:'alice'},headers:{Origin:site.origin},maxRedirects:0,
    })
    assert.equal(login.status(),200)
  }
  const profile=site.origin+'/home/profile'
  const before=await context.request.get(profile,{headers:{'X-Symbia-Account':'alice'},maxRedirects:0})
  assert.equal(before.status(),200)
  const {user}=await before.json()
  assert.equal(user.id,'alice')
  const page=await context.newPage()
  const errors=[],writes=[]
  page.on('pageerror',e=>errors.push(e.name))
  page.on('request',r=>{
    if (r.method()==='POST' && r.url()===profile) writes.push(r)
  })
  const button=name=>page.getByRole('button',{name,exact:true})
  async function pick() {
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),button('更换头像').click()])
    await chooser.setFiles(photo)
    await button('使用头像').waitFor()
  }
  await page.goto(site.href+'#/settings')
  await pick()
  await button('放大').click()
  await button('取消').click()
  await button('使用头像').waitFor({state:'hidden'})
  assert.equal(await button('撤销修改').count(),0)
  await pick()
  await button('放大').click()
  await button('使用头像').click()
  await button('撤销修改').waitFor()
  assert.equal(writes.length,0)

  const [saved]=await Promise.all([
    page.waitForResponse(r=>r.url()===profile && r.request().method()==='POST'),
    button('保存修改').click(),
  ])
  assert.equal(saved.status(),200)
  const {user:updated}=await saved.json()
  assert.equal(updated.id,user.id)
  assert.notEqual(updated.avatar,user.avatar)
  assert.match(updated.avatar,/^\/home\/avatar\/[0-9a-f-]+$/)
  await page.getByText('个人资料已保存',{exact:true}).waitFor()
  const [refreshed]=await Promise.all([page.waitForResponse(profile),page.reload()])
  assert.deepEqual((await refreshed.json()).user,updated)
  const image=button('选择头像图片').locator('img[src$="'+updated.avatar+'"]')
  const result=await image.evaluate(async img=>{
    await img.decode()
    const canvas=document.createElement('canvas')
    canvas.width=canvas.height=32
    const g=canvas.getContext('2d')
    g.drawImage(img,0,0,32,32)
    const colors=new Set(g.getImageData(0,0,32,32).data)
    return {width:img.naturalWidth,height:img.naturalHeight,colors:colors.size}
  })
  assert.equal(result.width,512)
  assert.equal(result.height,512)
  assert.ok(result.colors>32,'The saved avatar should contain the selected image')
  assert.equal(writes.length,1)
  assert.deepEqual(errors,[])
  console.log('Verified cancelling, cropping and saving a WebP avatar and reloading its 512×512 JPEG.')
} finally {
  await browser.close()
}
