import {expect,open,test} from 'nsh/test'

const user={id:'alice',name:'测试用户'}
const draftTitle='笔记初稿'
const target={id:'related',title:'参考笔记',body:'摘录',author:user.id,version:3}
const published={id:'published',title:draftTitle,body:'这是正文',author:user.id,
  version:1,status:'published',createdAt:'2026-01-01T00:00:00Z'}
type Platform='android'|'windows'|'web'
async function workspace(platform:Platform) {
  let failed=false
  let delay=0
  const app=await open('../App.tsx',{platform,clock:{},width:platform==='android'?390:1220,height:940,
    network:{
      '*/api/v1/state':{headers:{'Set-Cookie':'symbia_sid=test; Path=/; HttpOnly'},
        body:{demo:true,user,users:[user],items:[],marks:[],notifications:[],
          connections:[{id:'demo',ready:true,models:['writing']}] }},
      '*/home/recommendations':{body:[]},
      '*/home/inbox':{body:{id:user.id,unread:0}},
      'POST */api/v1/ask':{body:{mode:'demo',answer:'改写后的句子'}},
      '*/home/collection?*':{body:{items:[target]}},
      'POST */api/v1/items':{body:{item:published}},
      'GET */api/v1/items/published':{body:{item:published,comments:[]}},
      'GET */home/composer?*':{body:'null'},
      'POST */home/composer?*':()=>failed ? {status:503} : {body:{revision:'v1'},delay},
    }})
  await app.press('发布')
  await app.waitFor('label:标题')
  const saves=()=>app.requests().filter(r=>r.method==='POST' && r.url.includes('/home/composer?'))
  return {app,saves,fail:(value:boolean)=>failed=value,slow:()=>delay=500}
}

for (const platform of ['android','windows'] as const) {
  test(platform+' waits for the pending draft write before leaving the composer',async()=>{
    const {app,saves,slow}=await workspace(platform)
    await app.type('label:标题',draftTitle)
    slow()
    if (platform==='windows') await app.window('main').pressClose()
    else await app.back()
    expect(app.shows('label:标题')).toBe(true)
    expect(saves().length).toBe(1)
    const request=saves()[0]
    expect(JSON.parse(request.body!).snapshot.title).toBe(draftTitle)
    expect(new URL(request.url).searchParams.get('slot')).toBe('new')
    const headers=new Headers(request.headers)
    expect(headers.get('x-symbia-account')).toBe(user.id)
    expect(headers.get('cookie')).toBe('symbia_sid=test')
    await app.clock!.fastForward(600)
    if (platform==='windows') expect(!!app.window('main').state()).toBe(false)
    else expect(app.shows('label:标题')).toBe(false)
  })

  test(platform+' keeps editing when saving fails and allows another attempt',async()=>{
    const {app,saves,fail}=await workspace(platform)
    await app.type('label:标题',draftTitle)
    fail(true)
    if (platform==='windows') await app.window('main').pressClose()
    else await app.back()
    await app.waitFor('重试保存')
    expect(app.shows('label:标题')).toBe(true)
    await app.press('共栖 Symbia 首页')
    expect(app.shows('label:标题')).toBe(true)
    expect(saves().length).toBe(2)
    fail(false)
    await app.press('重试保存')
    await app.waitFor('草稿已保存')
    await app.press('label:返回')
    expect(app.shows('label:标题')).toBe(false)
    expect(saves().length).toBe(3)
  })
}

for (const platform of ['web','android','windows'] as const) test(platform+' saves rich text after undo and redo',async()=>{
  const {app,saves}=await workspace(platform)
  await app.type('label:标题',draftTitle)
  await app.type('label:正文','这是正文')
  await app.press('label:小标题')
  await app.press('label:撤销')
  await app.press('label:重做')
  await app.clock!.fastForward(800)
  await app.waitFor('草稿已保存')
  const block=JSON.parse(saves().at(-1)!.body!).snapshot.doc.content[0]
  expect(block.type).toBe('heading')
  expect(block.attrs.level).toBe(2)
  expect(block.content[0].text).toBe('这是正文')
})

test('Android back closes auxiliary panels and exits preview before navigating',async()=>{
  const {app,saves}=await workspace('android')
  await app.press('label:打开帖子收集箱')
  await app.waitFor('label:搜索收集箱帖子')
  await app.back()
  expect(app.shows('label:搜索收集箱帖子')).toBe(false)
  await app.press('label:Agent')
  await app.waitFor('label:写作指令')
  await app.back()
  expect(app.shows('label:标题')).toBe(true)
  expect(app.shows('label:写作指令')).toBe(false)
  await app.press('预览')
  await app.waitFor('继续编辑')
  await app.back()
  expect(app.shows('label:标题')).toBe(true)
  await app.back()
  expect(app.shows('label:标题')).toBe(false)
  expect(saves().length).toBe(0)
})

test('An inserted post is submitted with its revision, then only the saved draft is removed',async()=>{
  const {app,saves}=await workspace('web')
  await app.type('label:标题',draftTitle)
  await app.type('label:正文','这是正文')
  await app.press('我的帖子')
  await app.waitFor('label:加入收集箱 · 参考笔记')
  await app.press('label:加入收集箱 · 参考笔记')
  const search=app.requests().find(r=>r.url.includes('/home/collection?'))!
  expect(new URL(search.url).searchParams.get('author')).toBe(user.id)
  expect(new Headers(search.headers).get('cookie')).toBe(null)
  await app.press('label:插入正文 · 参考笔记')
  await app.press('发布帖子')
  await app.waitFor(draftTitle)
  expect(app.shows('label:标题')).toBe(false)
  const requests=app.requests().filter(r=>r.method==='POST' && r.url.endsWith('/api/v1/items'))
  expect(requests.length).toBe(1)
  expect(!!new Headers(requests[0].headers).get('idempotency-key')).toBe(true)
  const post=JSON.parse(requests[0].body!)
  expect(post.title).toBe(draftTitle)
  expect(post.body).toContain('[参考笔记](/i/related)')
  expect(post.links).toEqual([{target:'related',version:3,purpose:'reading'}])
  expect(JSON.parse(saves().at(-1)!.body!)).toEqual({revision:'v1',snapshot:null})
})

test('The writing assistant only replaces text when its suggestion is accepted',async()=>{
  const {app,saves}=await workspace('windows')
  await app.type('label:正文','初稿句子')
  await app.press('label:Agent')
  await app.press('润色全文')
  await app.press('发送')
  await app.waitFor('替换正文')
  const request=app.requests().find(r=>r.url.endsWith('/api/v1/ask'))
  const payload=JSON.parse(request!.body!)
  expect(payload.message).toContain('初稿句子')
  expect(payload.useExperiences).toBe(false)
  await app.clock!.fastForward(800)
  expect(saves().at(-1)?.body).toContain('初稿句子')
  await app.press('替换正文')
  await app.waitFor('已采用')
  await app.clock!.fastForward(800)
  expect(saves().at(-1)?.body).toContain('改写后的句子')
  expect(saves().at(-1)?.body).not.toContain('初稿句子')
})
