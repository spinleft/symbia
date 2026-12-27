import {expect,open,test} from 'nsh/test'
import {deviceCookie} from './device'

const key = 'a'.repeat(43)
const attempt = {id:'i'.repeat(43),proof:'p'.repeat(43),bind:'b'.repeat(43),code:'D4GH7MK3'}

test('HTTPS accepts only the host-scoped session returned by the exchange',()=>{
  const https = '__Host-symbia_sid='+key, local = 'symbia_sid='+key
  expect(deviceCookie(https+'; Path=/; HttpOnly; Secure; SameSite=Lax',true)).toBe(https)
  expect(deviceCookie(local+'; Path=/; HttpOnly',false)).toBe(local)
  for (const invalid of [null,local,https+'x',https+', '+https,'__Host-symbia_sid=out','other='+https]) {
    expect(deviceCookie(invalid,true)).toBe('')
  }
})

for (const platform of ['windows','android'] as const) {
  test(platform+' distinguishes rate limits from an offline provider',async()=>{
    const app=await open('App.tsx',{platform,width:390,height:920,network:{
      '*/api/v1/state':{body:{items:[],users:[],githubReady:true,nativeSessions:true,demo:false}},
      'POST */native/start':{status:429,body:{error:'Too many requests'}},
    }})
    await app.press('发布')
    await app.press('label:使用 GitHub 登录')
    await app.waitFor('登录请求过于频繁，请稍后重试。')
    expect(app.openedUrls()).toEqual([])
  })
  test(platform+' lets guests retry a failed restore and sends only the public request ID to the browser',async()=>{
    let status = 'pending'
    const app = await open('App.tsx',{platform,clock:{},width:390,height:920,network:{
      '*/api/v1/state':{body:{items:[],users:[],githubReady:true,nativeSessions:true,demo:false}},
      'POST */native/start':request=>JSON.parse(request.body!).mode==='restore'
        ? {status:503} : {body:attempt},
      'POST */native/poll':()=>({body:{status}}),
    }})
    await app.waitFor('label:个人空间')
    await app.press('label:个人空间')
    await app.press('label:登录')
    await app.waitFor('label:重试恢复会话')
    await app.press('label:重试恢复会话')
    await app.waitFor('label:使用 GitHub 登录')
    expect(app.requests().filter(r=>r.body==='{"mode":"restore"}').length).toBe(2)
    await app.press('label:使用 GitHub 登录')
    await app.waitFor('text:'+attempt.code)
    await app.press('label:打开系统浏览器')
    expect(app.openedUrls()).toEqual(['http://127.0.0.1:4175/native/authorize/'+attempt.id])
    await app.wait(5200)
    const poll = app.requests().filter(r=>r.url.endsWith('/native/poll'))
    expect(poll.length).toBe(1)
    expect(JSON.parse(poll[0].body!)).toEqual({proof:attempt.proof})
    for (const r of app.requests().filter(r=>r.url.includes('/native/'))) {
      const headers = new Headers(r.headers)
      expect(headers.get('x-symbia-native')).toBe('1')
      expect(headers.get('cookie')).toBe(null)
      expect(headers.get('authorization')).toBe(null)
    }
    await app.press('label:取消登录')
    await app.wait(6000)
    expect(app.requests().filter(r=>r.url.endsWith('/native/poll')).length).toBe(1)
    expect(app.texts().includes(attempt.code)).toBe(false)
    await app.press('label:使用 GitHub 登录')
    await app.waitFor('label:我已确认')
    status = 'denied'
    await app.press('label:我已确认')
    await app.waitFor('登录已被拒绝。')
    expect(app.requests().some(r=>r.url.endsWith('/native/exchange'))).toBe(false)
    expect(JSON.stringify(app.storage())).toBe('{}')
  })
}

test('the browser keeps its original GitHub redirect and never starts a device session',async()=>{
  const app = await open('App.tsx',{platform:'web',network:{
    '*/api/v1/state':{body:{items:[],users:[],githubReady:true,nativeSessions:true}},
  }})
  await app.waitFor('label:个人空间')
  await app.press('label:个人空间')
  await app.press('label:登录')
  await app.press('label:使用 GitHub 登录')
  expect(app.requests().some(r=>r.url.includes('/native/'))).toBe(false)
  expect(app.openedUrls()).toEqual([])
})
