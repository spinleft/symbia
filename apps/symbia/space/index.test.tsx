import { expect, open, test } from "nsh/test"
import {pendingRows,reviewDecision} from "./agent"

test("Pending revisions have distinct slots and require explicit image and link confirmation",()=>{
  const images = [{id:"pic",caption:"图注"}], links = [{target:"post",purpose:"reading",version:2}]
  const proposal = {id:"1",revision:2,client:"助手",target:{action:"article"},images,
    publicPayload:{title:"改写",body:"建议",links}}
  const draft = {id:"1",revision:3,action:"post",title:"草稿",body:"正文",status:"pending",links,images}
  const rows = pendingRows([proposal],[draft,{...draft,status:"ignored"},{...draft,status:"approved"}])
  expect(rows.map(r=>r.slot)).toEqual(["proposal/1/2","draft/1/3"])
  expect(reviewDecision(rows[0],true)).toEqual({action:"approve",revision:2,confirmImages:true})
  expect(reviewDecision(rows[1],true)).toEqual({
    action:"approve",revision:3,confirmed:true,confirmImages:true,confirmLinks:true,
  })
  expect(reviewDecision(rows[1],false)).toEqual({action:"ignore",revision:3})
})

const user = {id:"alice",name:"林屿"}
const author = {id:"bob",name:"小舟"}
const createdAt = "2026-04-08T08:30:00Z"
const mine = {id:"mine",author:user.id,title:"街边的长椅",body:"两张椅子面对面放时，人们聊得更多。",version:2,createdAt}
const saved = {id:"saved",author:author.id,title:"教室里的座位",body:"座位朝向讲台时，坐得近也很少交谈。",version:1,createdAt,bookmarks:8}
const statement = "座位靠得近有助于交谈。"
const question = "座位的朝向也有影响吗？"
const experience = {id:"note",owner:user.id,title:"午间读书会",summary:"围坐时，大家接话更自然。"}
const insights = {
  owner:user.id,items:[mine,saved],relations:[],evidence:[],
  questions:[{id:"question",author:user.id,body:question,item:mine.id,status:"partial",
    response:{id:"reply",body:"我们把椅子转向彼此后，讨论变多了。",author:author.id,createdAt}}],
  claims:[{id:"q",item:mine.id,author:user.id,kind:"method",sourceKind:"item",sourceVersion:2,body:question,proposition:question,excerpt:mine.body}],
  experiences:[experience],
  knowledge:{groups:[
    {statement,evidence:[
      {source:"item",id:mine.id,stance:"support",excerpt:mine.body},
      {source:"experience",id:experience.id,stance:"support",excerpt:experience.summary},
      {source:"item",id:saved.id,stance:"refute",excerpt:saved.body},
    ]},
    {statement:"过期命题",evidence:[{source:"experience",id:experience.id,stance:"support",excerpt:"已删除的原文"}]},
  ]},
}

async function space(width:number) {
  let bookmarked=true
  const app=await open("../App.tsx",{width,height:1080,platform:width>700?"windows":"android",clock:{},network:{
    "*/api/v1/state":()=>({body:{user,users:[user,author],items:[mine,saved],ownPostCount:1,
      marks:bookmarked?[{kind:"bookmark",target:saved.id}]:[],experienceMode:"manual"}}),
    "*/home/profile":{body:{user}},
    "*/home/recommendations":{body:[]},
    "*/home/insights":{body:insights},
    "*/home/knowledge-rule":{body:{owner:user.id,available:true,enabled:false,firstRun:false}},
    "*/home/author?id=bob&insights=0":{body:{author,items:[saved],canFollow:true}},
    "*/home/author?id=bob&insights=1":{body:{claims:[
      {item:saved.id,proposition:"靠近不一定会交谈。",excerpt:saved.body},
      {item:mine.id,proposition:"无关观点",excerpt:mine.body},
    ]}},
    "POST */api/v1/marks":r=>{
      bookmarked=JSON.parse(r.body!).enabled
      return {body:{}}
    },
  }})
  await app.waitFor("label:个人空间")
  await app.press("label:个人空间")
  await app.press("text:个人空间")
  await app.waitFor("label:我的帖子")
  return app
}

for(const width of [1271,390])test("Saving can be undone until leaving the list at "+width,async()=>{
  const app=await space(width)
  expect(app.shows("label:编辑《街边的长椅》")).toBe(true)
  const writes=()=>app.requests().filter(r=>r.method!=="GET")
  await app.press("label:我的收藏")
  await app.press("label:收藏 8")
  await app.press("label:列表视图")
  expect(app.shows("text:教室里的座位")).toBe(true)
  await app.press("label:恢复收藏")
  await app.press("label:我的帖子")
  expect(writes().length).toBe(0)
  await app.press("label:我的收藏")
  await app.press("label:收藏 8")
  expect(writes().length).toBe(0)
  await app.press("label:我的帖子")
  await app.waitUntil(()=>writes().length===1)
  expect(JSON.parse(writes()[0].body!)).toEqual({kind:"bookmark",target:"saved",enabled:false})
})

test("Knowledge groups personal, saved and private sources and expands evidence on demand",async()=>{
  const app=await space(390)
  await app.press("label:我的知识")
  await app.waitFor("label:"+statement)
  expect(app.shows("text:"+question)).toBe(false)
  expect(app.shows("text:过期命题")).toBe(false)
  expect(app.shows("text:"+experience.title)).toBe(false)
  await app.press("label:"+statement)
  expect(app.shows("text:支持依据  2")).toBe(true)
  expect(app.shows("text:反驳依据  1")).toBe(true)
  for(const source of [mine,saved,experience])expect(app.shows("text:"+source.title)).toBe(true)
  expect(app.requests().every(r=>r.method==="GET" && !r.url.endsWith("/ask"))).toBe(true)
})

test("Discoveries show replies on demand without a model or private knowledge request",async()=>{
  const app=await space(1271)
  await app.press("label:我的发现")
  await app.press("label:我的提问")
  await app.waitFor("label:"+question)
  const answer = insights.questions[0].response.body
  expect(app.shows("text:"+answer)).toBe(false)
  await app.press("label:"+question)
  expect(app.shows("text:"+answer)).toBe(true)
  expect(app.requests().every(r=>r.method==="GET"&&!Object.keys(r.headers).some(k=>k.toLowerCase()==="x-symbia-library"))).toBe(true)
})

test("Public profile only loads a writer’s public claims after selecting that tab",async()=>{
  const app=await space(1271)
  await app.press("label:我的收藏")
  await app.press("label:小舟的主页")
  await app.waitFor("label:观点与依据")
  expect(app.requests().some(r=>r.url.endsWith("insights=1"))).toBe(false)
  await app.press("label:观点与依据")
  await app.waitFor("text:靠近不一定会交谈。")
  expect(app.shows("text:无关观点")).toBe(false)
  await app.press("label:靠近不一定会交谈。")
  expect(app.shows("text:"+saved.body)).toBe(true)
  expect(app.requests().every(r=>r.method==="GET"&&!r.url.endsWith("/home/insights"))).toBe(true)
})
