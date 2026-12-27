import {expect,open,test} from 'nsh/test'
import {authMessage,destination,returnPath,withDestination} from './domain/session'
import {requestError} from './domain/errors'

const member={id:'alice',name:'小舟'}
const post={id:'notes',author:member.id,title:'读书笔记',body:'原始记录',version:1,status:'published',createdAt:'2026-12-01T12:00:00Z'}
const state={items:[post],users:[member],marks:[],githubReady:true}

test('login and onboarding preserve only internal routes and public anchors',()=>{
  for(const path of ['/new','/edit/abc?revision=2','/read/id?questionId=q1&answerId=a2',
    '/draft/proposal%2Fp1%2F3','/settings/agent','/me/drafts','/notifications']){
    expect(destination(withDestination('/onboarding',destination(withDestination('/login',path))))).toBe(path)
  }
  for(const path of ['//other','https://other/','/login?next=/new','/api/v1','/draft/key%2F1',
    '/read/%2f','/read/..','/read/%','/unknown/x?reply=back','/read/%23x']) expect(returnPath(path)).toBe('/')
  expect(returnPath('/read/notes?code=secret&commentId=note-2&state=private')).toBe('/read/notes?commentId=note-2')
  expect(authMessage('malicious data')).toBe('授权未完成，请重试。')
})

test('failed authorization offers a retry without reflecting provider details',async()=>{
  const app=await open('App.tsx',{platform:'web',width:390,height:900,network:{'*/api/v1/state':{body:state}},
    modules:{nsh:{'UrlScheme.url':'http://127.0.0.1:4175/?authError=invalid_state&code=private#/login?next=%2Fnew'}}})
  await app.waitFor('使用 GitHub 登录')
  expect(app.texts().join('')).toContain('登录请求已过期')
  expect(app.texts().join('')).not.toContain('private')
})

for (const platform of ['android','windows'] as const) {
  test(platform+' returns to the original post after skipping onboarding',async()=>{
    let loggedIn=false
    const app=await open('App.tsx',{platform,width:390,height:920,network:{
      '*/api/v1/state':()=>({body:{...state,demo:true,user:loggedIn?member:null,notifications:[]}}),
      '*/api/v1/items/notes':{body:{item:post,comments:[]}},
      'POST */api/v1/auth/demo':()=>{loggedIn=true;return {body:{}}},
      '*/home/profile':{body:{user:member}},
      '*/home/recommendations':{body:[]},
    }})
    await app.press(post.title)
    await app.waitFor('label:帖子选项')
    await app.press('label:个人空间')
    await app.press('label:登录')
    await app.press('小舟 · @alice')
    await app.press('跳过引导')
    await app.waitFor('label:帖子选项')
    expect(app.texts()).toContain(post.title)
    expect(app.requests().filter(r=>r.url.endsWith('/items/notes')).length).toBe(2)
  })
}

for (const [status,body,hint] of [
  [429,{error:'Too many requests'},'请求过于频繁'],
  [429,{error:'Public answer budget exhausted'},'解答额度不足'],
  [200,{status:'limited',limitReason:'budget',items:[post]},'解答额度不足'],
  [200,{status:'disabled',items:[post]},'未开启社区 AI 解答'],
  [403,{error:'private upstream data'},'未获得搜索权限'],
] as const) {
  test('search preserves posts and explains '+status+' '+hint,async()=>{
    const app=await open('App.tsx',{platform:'windows',width:1100,height:900,network:{
      '*/api/v1/state':{body:state},'POST */home/answer':{status,body},
    }})
    await app.type('id:search','读书')
    await app.press('搜索')
    const content=app.texts().join('')
    expect(content).toContain(hint)
    expect(content).toContain(post.title)
    expect(content).not.toContain('private upstream data')
  })
}

test('personal budget exhaustion is distinct from a revision conflict',async()=>{
  const err=await requestError(new Response('{"error":"Personal connection budget exhausted"}',{status:409}))
  expect(err.message).toContain('个人模型本月剩余额度不足')
})
