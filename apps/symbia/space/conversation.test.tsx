import {expect,open,test,type StubRequest} from "nsh/test"
import {completedTurn,recentHistory} from "../domain/conversation"

const user={id:"alice",name:"测试用户"}
const connection={id:"c",provider:"custom",ready:true,settingsVersion:"v1",models:["model-a","model-b"],host:"test.example",monthlyLimit:1,spent:0}
const state={user,users:[user],items:[],marks:[],notifications:[],experienceMode:"manual",
  experienceRevision:"1",instanceId:"instance",demo:false,connections:[connection]}
const answer={mode:"live",provider:"custom",model:"model-a",privateCount:0,answer:"第一轮回答 [2]",
  sources:[{id:"a",title:"未引用的材料"},{id:"b",title:"回答的依据",body:"来源正文无需跟随追问发送"}]}

async function chat(platform:"web"|"windows"|"android",extra:Record<string,unknown>={},
    reply:(req:StubRequest)=>any=()=>({body:answer})) {
  let snapshot={...state,...extra},unread=0
  const app=await open("../App.tsx",{platform,width:platform==="android"?390:1220,height:1050,clock:{},
    modules:{nsh:{"UrlScheme.url":"http://127.0.0.1:4175/#/me/agent"}},
    network:{
      "*/api/v1/state":()=>({body:{...snapshot,notificationUnread:unread}}),
      "*/home/recommendations":{body:[]},
      "*/home/knowledge-rule":()=>({body:{owner:snapshot.user.id,available:true,enabled:false}}),
      "*/home/inbox":()=>({body:{id:snapshot.user.id,unread,experienceRevision:snapshot.experienceRevision}}),
      "*/home/profile":()=>({body:{user:snapshot.user}}),
      "POST */api/v1/ask":reply,
      "POST */api/v1/experiences":{body:{id:"note"}},
    }})
  await app.waitFor("label:向 Agent 提问")
  const requests=()=>app.requests().filter(r=>r.url.endsWith("/api/v1/ask"))
  const body=(i:number)=>JSON.parse(requests()[i].body!)
  const ask=async(s:string)=>{
    await app.type("label:向 Agent 提问",s)
    await app.press("label:发送")
  }
  const refresh=async(changes:Record<string,unknown>)=>{
    snapshot={...snapshot,...changes}
    if (!changes.experienceRevision) unread++
    await app.clock!.fastForward(30000)
  }
  return {app,requests,body,ask,refresh}
}

test("only the last three complete pairs are sent, with intact UTF-16 and no extra fields",()=>{
  const long="水".repeat(1199)+"💡尾"
  const messages=recentHistory([0,1,2,3].map(i=>({question:i?long:"旧问题",answer:"回答"+i,secret:"private"})))
  expect(messages).toEqual([1,2,3].flatMap(i=>[
    {role:"user",content:"水".repeat(1199)},{role:"assistant",content:"回答"+i},
  ]))
  expect(completedTurn("问题","temporary",{answer:" "},0)).toBe(null)
  expect(completedTurn("问题","temporary",{answer:"a\0b"},0)).toBe(null)
})

for (const platform of ["web","windows","android"] as const) test(platform+" keeps a bounded private thread and starts a clean model session",async()=>{
  const {app,body,ask}=await chat(platform,{experienceMode:"private"})
  await ask("我的问题")
  expect(body(0)).toMatchObject({message:"我的问题",connectionId:"c",model:"model-a",settingsVersion:"v1",
    experienceRevision:"1",temporary:true,useExperiences:false,history:[]})
  expect(app.texts()).toContain("[2] 回答的依据")
  expect(app.texts().join("")).not.toContain("未引用的材料")
  expect(app.enabled("参考我的经验")).toBe(false)
  expect(app.enabled("提问使用的模型")).toBe(false)
  for (const n of [2,3,4,5]) await ask("问题"+n)
  expect(body(4).history).toEqual([2,3,4].flatMap(n=>[
    {role:"user",content:"问题"+n},{role:"assistant",content:answer.answer},
  ]))
  expect(app.texts()).not.toContain("我的问题")
  await app.press("查看更早的对话")
  expect(app.texts()).toContain("我的问题")
  await app.press("新对话")
  expect(app.texts()).not.toContain(answer.answer)
  await app.press("提问使用的模型")
  await app.press("model-b · test.example")
  await app.press("参考我的经验")
  await ask("仅参考这次")
  expect(body(5)).toMatchObject({model:"model-b",message:"仅参考这次",history:[],temporary:false,useExperiences:true})
  await app.press("新对话")
  await ask("无私密信息")
  expect(body(6)).toMatchObject({history:[],temporary:true,useExperiences:false})
  expect(JSON.stringify(app.storage())).toBe("{}")
})

test("on failure the same question and history are retryable with one request key",async()=>{
  let count=0
  const {app,ask,body,requests}=await chat("windows",{},()=>++count===2?
    {status:429,body:{error:"Too many requests"}}:{body:answer})
  await ask("第一轮")
  await ask("重试问题")
  expect(app.texts().join("")).toContain("过于频繁")
  expect(app.texts()).toContain(answer.answer)
  await app.press("发送")
  expect(body(2)).toEqual(body(1))
  const key=(i:number)=>new Headers(requests()[i].headers).get("Idempotency-Key")
  expect(!!key(1)).toBe(true)
  expect(key(2)).toBe(key(1))
  expect(key(2)===key(0)).toBe(false)
  await ask("第三轮")
  expect(body(3).history.map((m:any)=>m.content)).toEqual(["第一轮",answer.answer,"重试问题",answer.answer])
})

test("automatic private capture is opt-in and shows each actual receipt",async()=>{
  const receipts=["saved","duplicate","failed","skipped"]
  const {app,ask,body}=await chat("android",{experienceMode:"private"},
    ()=>({body:{...answer,experienceSaved:true,experienceCapture:receipts.shift()}}))
  await app.press("自动私密保存")
  for (const [i,hint] of ["已自动保存摘要","已有相同经验","摘要未能保存","本轮未提取"].entries()) {
    await ask("提问"+i)
    expect(body(i)).toMatchObject({temporary:false,useExperiences:false})
    expect(app.texts().join("")).toContain(hint)
  }
  expect(app.requests().filter(r=>r.method==="POST"&&!r.url.endsWith("/api/v1/ask"))).toEqual([])
})

test("a deliberate manual note sends only what the owner enters in the blank form",async()=>{
  const {app,ask}=await chat("web")
  expect(app.shows("label:自动私密保存")).toBe(false)
  await ask("完整对话不能写入")
  await app.press("手动整理经验")
  expect(app.enabled("保存经验")).toBe(false)
  await app.type("label:标题","练习")
  await app.type("label:记录或实际观察","放慢速度后更稳定")
  await app.press("保存经验")
  const post=app.requests().find(r=>r.url.endsWith("/api/v1/experiences"))
  expect(JSON.parse(post?.body||"{}")).toMatchObject({title:"练习",summary:"放慢速度后更稳定",outcome:"unverified"})
  expect(post?.body).not.toContain("完整对话")
  expect(post?.body).not.toContain(answer.answer)
})

test("off mode retains explicit reference to existing notes but offers no writes",async()=>{
  const {app,ask,body}=await chat("android",{experienceMode:"off"},()=>({body:{...answer,privateCount:2}}))
  expect(app.shows("label:自动私密保存")).toBe(false)
  await app.press("参考我的经验")
  await ask("参考旧记录")
  expect(body(0)).toMatchObject({useExperiences:true,temporary:false})
  expect(app.texts().join("")).toContain("参考了 2 条个人经验")
  expect(app.shows("label:手动整理经验")).toBe(false)
})

test("a local interactive model only receives temporary turns and the current revision",async()=>{
  const {app,ask,body}=await chat("web",{demo:true,interactiveConnection:{...connection,id:"local-interactive",
    provider:"local-interactive",interactiveOnly:true},experienceMode:"private"})
  for (const label of ["参考我的经验","自动私密保存","手动整理经验","提问使用的模型"])
    expect(app.shows("label:"+label)).toBe(false)
  await ask("第一问")
  await ask("第二问")
  expect(body(1)).toMatchObject({connectionId:"local-interactive",temporary:true,useExperiences:false,experienceRevision:"1",
    history:[{role:"user",content:"第一问"},{role:"assistant",content:answer.answer}]})
})

test("new privacy or connection revisions discard the transcript and unsent text, usage refresh does not",async()=>{
  const {app,ask,body,refresh}=await chat("windows",{experienceMode:"private"})
  await app.press("自动私密保存")
  await ask("隐私测试")
  await refresh({connections:[{...connection,spent:0.5}]})
  expect(app.texts()).toContain(answer.answer)
  await app.type("向 Agent 提问","切换前")
  await refresh({experienceMode:"off",experienceRevision:"2"})
  expect(app.texts()).not.toContain(answer.answer)
  expect(app.shows("label:自动私密保存")).toBe(false)
  await ask("切换后")
  expect(body(1)).toMatchObject({history:[],temporary:true,experienceRevision:"2",message:"切换后"})
  await refresh({connections:[{...connection,settingsVersion:"v2"}]})
  expect(app.texts()).not.toContain(answer.answer)
  await ask("切换模型")
  expect(body(2)).toMatchObject({history:[],temporary:true,settingsVersion:"v2"})
  await refresh({user:{id:"bob",name:"测试用户二"}})
  expect(app.texts()).not.toContain(answer.answer)
  await ask("切换账号")
  expect(body(3).history).toEqual([])
})

test("a privacy conflict clears the reference session before a new question",async()=>{
  let count=0
  const {app,ask,body}=await chat("windows",{experienceMode:"private"},()=>++count===2?
    {status:409,body:{error:"Privacy settings changed"}}:{body:answer})
  await app.press("参考我的经验")
  await ask("上一轮")
  await ask("发生冲突")
  expect(app.texts().join("")).toContain("隐私设置已在其他页面更改")
  expect(app.texts()).not.toContain(answer.answer)
  await ask("重新提问")
  expect(body(2)).toMatchObject({history:[],message:"重新提问",temporary:true,useExperiences:false})
})

test("delayed private replies cannot outlive a privacy update",async()=>{
  let count=0
  const {app,ask,refresh,body}=await chat("web",{experienceMode:"private"},()=>++count===1?
    {body:{...answer,answer:"旧的私密回答"},delay:60000}:{body:answer})
  await app.press("参考我的经验")
  await ask("旧的私密问题")
  expect(app.shows("label:正在回答…")).toBe(true)
  await refresh({experienceMode:"off",experienceRevision:"2"})
  await ask("新问题")
  await app.clock!.fastForward(60000)
  expect(app.texts()).not.toContain("旧的私密回答")
  expect(app.texts()).toContain(answer.answer)
  expect(body(1)).toMatchObject({history:[],message:"新问题",temporary:true,useExperiences:false,experienceRevision:"2"})
})
