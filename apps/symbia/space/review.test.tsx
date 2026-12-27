import {expect,open,test} from "nsh/test"
import {reviewLayout} from "./review"

const images = [{id:"a",caption:"河岸"},{id:"b",caption:"树影"}]
const article = {title:"傍晚的公园",body:"入园\n![](attachment:2)\n回家\n\n[symbia-cover]: attachment:1"}
const proposal = {id:"p",revision:2,client:"助手",target:{action:"article"},publicPayload:article,images}
const draft = {id:"d",revision:1,action:"weekly",title:"回顾",body:"读书",status:"pending"}
const alice = {id:"alice",name:"甲"}, bob = {id:"bob",name:"乙"}

test("Review shares the reader's cover rules and includes every attached file",()=>{
  const layout = (body:string) => {
    const {blocks,cover} = reviewLayout({images,body})
    return [cover?.id || "",...blocks.map(b=>"image" in b?b.image.id:"parts" in b?b.parts[0].text:b.block.type)]
  }
  expect(layout(article.body)).toEqual(["a","a","入园","b","回家"])
  expect(layout("正文\r\n\r\n![](attachment:2)\r\n\r\n[symbia-cover]: attachment:0")).toEqual(["","正文","b","a"])
  expect(layout("旧版")).toEqual(["a","a","b","旧版"])
})

async function pending(platform:"web"|"windows"|"android",later:string[]=[],fail=false) {
  let owner = alice, revision = 2
  const privatePhoto = {headers:{"Content-Type":"image/webp"},body:"webp"}
  const app = await open("../App.tsx",{platform,width:platform==="android"?390:1271,height:1100,clock:{},
    modules:{nsh:{"UrlScheme.url":"http://127.0.0.1:4175/#/me/pending"}},
    network:{
      "*/api/v1/state":()=>({headers:{"Set-Cookie":"symbia_sid=test; Path=/; HttpOnly"},
        body:{user:owner,users:[alice,bob],items:[],marks:[],notifications:[],proposalCount:1,pendingCount:owner===alice?2-later.length:0}}),
      "*/home/profile":()=>({body:{user:owner}}),
      "*/home/recommendations":{body:[]},
      "*/home/inbox":()=>({body:{id:owner.id,unread:0,drafts:1,later,pendingCount:owner===alice?2-later.length:0}}),
      "*/api/v1/proposals":()=>({body:{proposals:owner===alice?[{...proposal,revision}]:[]}}),
      "*/api/v1/automations":()=>({body:{drafts:owner===alice?[draft]:[]}}),
      "*/api/v1/draft-images/a":privatePhoto,
      "*/api/v1/draft-images/b":fail?{status:404}:{...privatePhoto,delay:300},
      "POST */home/review-later":request=>{
        const {slot} = JSON.parse(request.body!)
        later = slot?[...later,slot]:[]
        return {body:{ok:true}}
      },
    }})
  await app.waitFor("text:仅自己可见")
  return {app,switchAccount(){owner=bob},revise(){revision++;later=[]}}
}

for(const platform of ["web","windows","android"] as const) test("Private images are scoped to the open review on "+platform,async()=>{
  const {app,switchAccount}=await pending(platform)
  const photos = ()=>app.requests().filter(r=>r.url.includes("/draft-images/"))
  await app.press("label:"+article.title)
  expect(app.texts().join("")).not.toContain("attachment:")
  expect(photos().length).toBe(0)
  await app.press("审核发布")
  expect(app.enabled("确认公开发布")).toBe(false)
  await app.clock!.fastForward(400)
  expect(app.texts()).toContain("封面 · 河岸")
  expect(app.texts()).toContain("插图 1 · 树影")
  expect(photos().length).toBe(2)
  for (const request of photos()) {
    const headers = new Headers(request.headers)
    expect(headers.get("x-symbia-account")).toBe("alice")
    expect(headers.get("cookie")).toBe(platform==="web"?null:"symbia_sid=test")
    expect(request.url.includes("symbia_sid")).toBe(false)
  }
  // The headless host mounts the image views without decoding the bytes.
  // The native and Playwright smoke checks exercise the onLoad gate.
  await app.waitFor("label:封面 · 河岸")
  await app.waitFor("label:插图 1 · 树影")
  await app.press("取消")
  expect(app.shows("label:封面 · 河岸")).toBe(false)
  await app.press("审核发布")
  expect(photos().length).toBe(4)
  expect(app.enabled("确认公开发布")).toBe(false)
  switchAccount()
  await app.clock!.fastForward(30000)
  await app.waitFor("暂无待确认的草稿")
  expect(app.texts()).not.toContain(article.title)
  expect(app.shows("确认公开发布")).toBe(false)
  expect(app.requests().every(r=>r.method==="GET")).toBe(true)
})

test("A failed private image keeps approval disabled",async()=>{
  const {app} = await pending("android",[],true)
  await app.press("label:"+article.title)
  await app.press("审核发布")
  await app.waitFor("图片加载失败，请重新打开并核对后再发布。")
  expect(app.enabled("确认公开发布")).toBe(false)
  await app.press("取消")
  await app.press("忽略")
  expect(app.enabled("确认忽略")).toBe(true)
})

test("Deferrals survive navigation, restoring them updates reminders and a new revision reappears",async()=>{
  const {app,revise} = await pending("windows",["proposal/p/2"])
  const restore = "恢复稍后处理的草稿（1）"
  await app.waitFor(restore)
  expect(app.shows("label:"+article.title)).toBe(false)
  expect(app.shows("label:回顾")).toBe(true)
  await app.press(restore)
  await app.press("消息通知")
  await app.waitFor("有 2 项内容待确认")
  await app.press("消息通知")
  await app.press("label:"+article.title)
  await app.press("稍后处理")
  await app.press("label:我的帖子")
  await app.press("label:待确认")
  await app.waitFor(restore)
  expect(app.shows("label:"+article.title)).toBe(false)
  revise()
  await app.clock!.fastForward(30000)
  await app.press("待确认内容已更新，重新加载")
  await app.waitFor("label:"+article.title)
  expect(app.shows(restore)).toBe(false)
  expect(app.requests().filter(r=>r.method==="POST").map(r=>JSON.parse(r.body!))).toEqual([{slot:""},{slot:"proposal/p/2"}])
})
