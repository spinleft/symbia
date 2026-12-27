import {expect,open,test} from "nsh/test"

const me = {id:"a",name:"小林"}, author = {id:"b",name:"小吴"}
const createdAt = "2026-01-01T00:00:00Z"
const post = {id:"saved",author:author.id,version:2,title:"运行记录",body:"开始计时，处理时间缩短了两秒。",bookmarked:true,createdAt}
const note = {id:"private",owner:me.id,space:"personal",revision:3,title:"我的复查",summary:"保留本地的观测记录。",
  details:{steps:[{action:"更换计时器",observation:"复测没有缩短。"}],limitations:["只复查一次"]}}
const live = {mode:"live",model:"analysis",provider:"custom"}
const demo = {mode:"demo",model:"sample",provider:"demo"}
const claim = {id:"c",item:post.id,author:post.author,sourceKind:"item",sourceVersion:post.version,
  body:post.body,proposition:"本次处理缩短两秒。",excerpt:post.body,kind:"report",...demo}
const statement = "处理耗时可能缩短。"
const support = {source:"item",id:post.id,item:post.id,stance:"support",excerpt:"处理时间缩短了两秒",resultQuote:"缩短了两秒",...live}
const refute = {source:"experience",id:note.id,stance:"refute",excerpt:"复测没有缩短。",reason:"更换计时器后未重现。",...live}
const group = {statement,conditions:"首次测量",...live,evidence:[support,refute]}
const base = {owner:me.id,items:[post],claims:[claim],relations:[],experiences:[note]}
const rule = {owner:me.id,available:true,firstRun:true,enabled:false,historyCount:2}
const started = {...rule,...live,firstRun:false,enabled:true,historySucceeded:1,historyPending:1,pending:1,connectionId:"model"}

async function page(platform:"windows"|"web"|"android",tab="knowledge",interactive=false) {
  let status:any=rule, insights:any=base, item=post
  const app=await open("../App.tsx",{platform,width:platform==="android"?390:1260,height:1250,clock:{},
    modules:{"nsh":{"UrlScheme.url":"http://127.0.0.1:4175/#/me/"+tab}},
    network:{
      "*/api/v1/state":{body:{user:me,users:[me,author],items:[post],marks:[],demo:true,
        connections:[{id:"demo",ready:true,provider:"demo",models:["sample"]}],
        interactiveConnection:interactive?{id:"manual",ready:true,provider:"custom",models:["analysis"],settingsVersion:"1"}:null}},
      "*/home/inbox":{body:{id:me.id,unread:0}},
      "*/home/knowledge-rule":()=>({body:status}),
      "*/home/insights":()=>({body:insights}),
      "*/api/v1/items/saved":()=>({body:{item}}),
      "POST */api/v1/ask":{body:{answer:"本次测试回答",sources:[],...(interactive?live:demo)}},
      "*/api/v1/automations":{body:{drafts:[{...demo,createdAt,action:"weekly",status:"pending",title:"本周回顾",body:"试运行"}]}},
    }})
  await app.waitFor("text:未授权")
  return {app,status:(next:any)=>status=next,insights:(next:any)=>insights=next,post:(next:typeof post)=>item=next}
}

test("The unauthorized library distinguishes public demo claims and rejects a foreign snapshot",async()=>{
  const screen=await page("android"), {app}=screen
  await app.waitFor("label:"+claim.proposition)
  expect(app.texts().join(" ")).toContain("首次授权将整理已有的 2 条资料")
  expect(app.texts().join(" ")).toContain("公开命题  ·  演示模型")
  await app.press("label:个人整理 0")
  expect(app.shows("text:还没有可核对的个人整理结果。")).toBe(true)
  await app.press("label:全部 1")
  screen.insights({...base,owner:author.id,knowledge:{groups:[group]}})
  await app.press("label:刷新知识")
  await app.waitFor("text:账号已变化，请重新读取我的知识。")
  expect(app.shows("label:"+statement)).toBe(false)
  expect(app.shows("label:"+claim.proposition)).toBe(false)
  expect(app.requests().every(r=>r.method==="GET")).toBe(true)
})

test("A rule response for another member clears the library and prevents another private read",async()=>{
  const screen=await page("web")
  await screen.app.waitFor("label:"+claim.proposition)
  const requests=()=>screen.app.requests().filter(r=>r.url.endsWith("/home/insights")).length
  const prior=requests()
  screen.status({...started,owner:author.id})
  await screen.app.press("label:刷新知识")
  await screen.app.waitFor("text:账号已变化，请刷新授权状态。")
  expect(screen.app.shows("label:"+claim.proposition)).toBe(false)
  await screen.app.wait(6000)
  expect(requests()).toBe(prior)
  screen.status(rule)
  await screen.app.press("label:刷新知识")
  await screen.app.waitFor("label:"+claim.proposition)
  expect(requests()).toBe(prior+1)
})

test("A first scan and subsequent contradiction refresh the library without sending private text",async()=>{
  const screen=await page("windows"), {app}=screen
  const reads=()=>app.requests().filter(r=>r.url.endsWith("/home/insights")).length
  screen.status(started)
  screen.insights({...base,knowledge:{groups:[{...group,evidence:[support]}]}})
  await app.press("label:刷新知识")
  await app.waitFor("label:"+statement)
  expect(app.texts().join(" ")).toContain("首扫成功 1 / 2 条")
  await app.press("label:个人整理 1")
  await app.press("label:"+statement)
  await app.waitFor("text:反驳依据  0")
  const prior=reads()
  await app.wait(5100)
  expect(reads()).toBe(prior)
  expect(app.shows("text:反驳依据  0")).toBe(true)
  screen.status({...started,pending:0,historySucceeded:2,historyPending:0,incrementalSucceeded:1})
  screen.insights({...base,knowledge:{groups:[group]}})
  await app.wait(5100)
  await app.waitUntil(()=>app.texts().some(t=>t.includes("增量成功 1 条")))
  await app.waitUntil(()=>app.texts().some(t=>t.includes("支持 1  ·  反驳 1")))
  await app.press("label:"+statement)
  await app.waitFor("text:反驳依据  1")
  expect(app.texts()).toContain("结果原文 · 缩短了两秒")
  expect(app.texts()).toContain(refute.reason)
  expect(app.shows("text:"+note.summary)).toBe(false)
  await app.press("label:核对经验原文")
  expect(app.texts()).toContain(note.summary)
  expect(app.texts()).toContain("1. 更换计时器")
  expect(app.texts()).toContain("局限 · 只复查一次")
  await app.press("label:核对帖子原文")
  await app.waitFor("text:引文与原帖一致")
  await app.press("label:收起上下文")
  screen.status({...rule,firstRun:false,historyCount:0})
  await app.press("label:刷新知识")
  await app.waitFor("text:已撤销授权")
  const settled=reads()
  await app.wait(10000)
  expect(reads()).toBe(settled)
  await app.press("label:"+statement)
  screen.post({...post,version:3})
  await app.press("label:核对帖子原文")
  await app.waitFor("text:原帖或引文已变化，请刷新知识后重新核对。")
  expect(app.shows("label:"+statement)).toBe(false)
  expect(app.shows("text:"+note.summary)).toBe(false)
  expect(app.requests().every(r=>r.method==="GET"&&!decodeURIComponent(r.url).includes(note.summary))).toBe(true)
  expect(app.requests().filter(r=>r.url.endsWith("/home/insights")).every(r=>
    Object.entries(r.headers).some(([k,v])=>k.toLowerCase()==="x-symbia-library"&&v==="knowledge"))).toBe(true)
  screen.insights({...base,knowledge:{groups:[]}})
  await app.press("label:刷新知识")
  await app.waitFor("text:还没有可核对的个人整理结果。")
  expect(app.shows("label:"+statement)).toBe(false)
})

for(const interactive of [true,false]) test("Answers and weekly drafts show independent model origins "+interactive,async()=>{
  const {app}=await page("web","agent",interactive)
  await app.type("label:向 Agent 提问","本次问题")
  await app.press("label:发送")
  await app.waitFor("text:本次测试回答")
  expect(app.texts()).toContain(interactive?"本次回答 · 真实模型 · analysis · custom":"本次回答 · 演示模型 · sample")
  const request=app.requests().find(r=>r.url.endsWith("/api/v1/ask"))
  expect(JSON.parse(request?.body||"{}").connectionId).toBe(interactive?"manual":"demo")
  await app.press("label:每周回顾")
  await app.waitFor("text:本周回顾")
  expect(app.texts()).toContain("演示模型 · sample")
})
