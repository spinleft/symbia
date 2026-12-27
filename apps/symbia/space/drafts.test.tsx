import {expect,open,test} from "nsh/test"
import {draftPath} from "./drafts"
import {routePath} from "../core"

const alice={id:"alice",name:"甲"}, bob={id:"bob",name:"乙"}
const id="b78b1547-8fe3-47e2-b17a-bf268046d493"
const updatedAt="2026-01-02T03:04:05Z"
const note={slot:"new:"+id,revision:"v1",title:"阅读记录",imageCount:2,updatedAt}
const pending={slot:"pending:proposal/p_1/3",revision:"v2",title:"助手原稿",imageCount:0,updatedAt}
const post={slot:"post:p-1/2",revision:"v3",title:"",imageCount:0,updatedAt}

test("Drafts open their own editor, source and expected revision",()=>{
  for (const [slot,path] of [["new","/new"],[note.slot,"/new/"+id],[post.slot,"/edit/p-1"],
    [pending.slot,"/draft/proposal%2Fp_1%2F3"],["pending:draft/d/1","/draft/draft%2Fd%2F1"]]) {
    expect(routePath(draftPath(slot,"r"))).toBe(path+"?revision=r")
  }
})

async function shelf(platform:"web"|"windows"|"android",conflict=false,maxStored=100) {
  let user=alice, list=[note,pending,post], wrongOwner=false
  const app = await open("../App.tsx",{platform,width:platform==="android"?360:1260,height:1300,clock:{},
    modules:{nsh:{"UrlScheme.url":"http://127.0.0.1:4175/#/me/posts"}},
    network:{
      "*/api/v1/state":()=>({headers:{"Set-Cookie":"symbia_sid=test; Path=/; HttpOnly"},
        body:{user,users:[alice,bob],items:[],marks:[],notifications:[],demo:true}}),
      "*/home/profile":()=>({body:{user}}),
      "*/home/recommendations":{body:[]},
      "*/home/inbox":()=>({body:{id:user.id,unread:0}}),
      "*/home/composer-drafts":()=>({body:{owner:wrongOwner?bob.id:user.id,drafts:user===alice?list:[],maxStored}}),
      "POST */home/composer?*":request=>{
        if (conflict) {
          list=[{...note,revision:"v4",title:"来自另一个窗口的修改"}]
          return {status:409}
        }
        list=list.filter(d=>d.slot!==new URL(request.url).searchParams.get("slot"))
        return {body:"null"}
      },
    }})
  await app.waitFor("label:草稿箱")
  await app.press("label:草稿箱")
  await app.waitFor("label:继续编辑《阅读记录》")
  return {app,switchAccount(){user=bob},foreign(value:boolean){wrongOwner=value}}
}

for(const platform of ["web","windows","android"] as const) test("Draft box protects pending originals and private titles on "+platform,async()=>{
  const {app,switchAccount}=await shelf(platform)
  expect(app.texts()).toContain("2 张图片")
  expect(app.texts()).toContain("无标题草稿")
  expect(app.shows("新建草稿")).toBe(true)
  const writes=()=>app.requests().filter(r=>r.method==="POST")
  await app.press("label:删除《无标题草稿》")
  await app.waitFor("仅删除未发布的修改，已发布的帖子会保留。")
  await app.press("取消")
  await app.press("label:删除《助手原稿》")
  await app.waitFor("仅删除本次编辑，原稿仍在「待确认」中。")
  expect(writes().length).toBe(0)
  await app.press("确认删除")
  await app.waitFor("已删除草稿")
  expect(app.texts()).not.toContain(pending.title)
  expect(writes().length).toBe(1)
  const write=writes()[0]
  expect(new URL(write.url).searchParams.get("slot")).toBe(pending.slot)
  expect(JSON.parse(write.body!)).toEqual({revision:pending.revision,snapshot:null})
  for(const r of app.requests().filter(req=>req.url.includes("/home/composer"))) {
    const headers=new Headers(r.headers)
    expect(headers.get("x-symbia-account")).toBe("alice")
    expect(headers.get("cookie")).toBe(platform==="web"?null:"symbia_sid=test")
  }
  await app.press("label:删除《阅读记录》")
  switchAccount()
  await app.clock!.fastForward(30000)
  await app.waitFor("0 份 · 仅自己可见")
  expect(app.texts()).not.toContain(note.title)
  expect(app.shows("确认删除")).toBe(false)
})

test("A changed draft cannot be deleted with stale confirmation and foreign results are cleared",async()=>{
  const {app,foreign}=await shelf("web",true)
  await app.press("label:删除《阅读记录》")
  await app.press("确认删除")
  await app.waitFor("来自另一个窗口的修改")
  expect(app.shows("确认删除")).toBe(false)
  expect(app.requests().filter(r=>r.method==="POST").length).toBe(1)
  foreign(true)
  await app.press("label:刷新草稿箱")
  await app.waitFor("无法核对当前账号的草稿，请重新读取。")
  expect(app.shows("来自另一个窗口的修改")).toBe(false)
  foreign(false)
  await app.press("重新读取")
  await app.waitFor("来自另一个窗口的修改")
})

test("Searching the box cannot hide the draft limit, removing an independent draft frees a slot",async()=>{
  const {app}=await shelf("android",false,1)
  expect(app.enabled("新建草稿")).toBe(false)
  await app.type("label:搜索草稿标题或类型","助手")
  expect(app.shows("阅读记录")).toBe(false)
  expect(app.enabled("新建草稿")).toBe(false)
  await app.press("清空搜索")
  await app.press("label:删除《阅读记录》")
  await app.press("确认删除")
  await app.waitFor("已删除草稿")
  expect(app.enabled("新建草稿")).toBe(true)
})
