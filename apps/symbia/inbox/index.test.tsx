import { expect,open,test } from "nsh/test"

const state = {
  user:{id:"member",name:"M"},items:[],marks:[],proposalCount:2,hasAttemptAlerts:true,
  notifications:[
    {id:"a",text:"回复",title:"对话记录",itemId:"p",commentId:"c",read:false},
    {id:"b",text:"关注的作者",title:"读书笔记",itemId:"s",read:true},
  ],
  notificationUnread:2,noticeCursor:"b",
}
const earlier = {id:"c",text:"问题",title:"提问进展",itemId:"q",questionId:"q1",read:false}
for (const width of [1271,390]) test("Independent notification cursors and shared receipts at "+width,async()=>{
  const a=await open("../App.tsx",{width,height:1080,platform:width>400?"windows":"android",clock:{},network:{
    "*/api/v1/state":{body:state},"*/home/recommendations":{body:[]},
    "*/home/knowledge-rule":{body:{pausedForBudget:true}},
    "*/home/inbox?before=b&unread=true":{body:{notifications:[earlier]}},
    "*/home/inbox?before=b&unread=false":{body:{notifications:[earlier]}},
    "POST */home/inbox":{body:{unread:1,id:"member"}},
    "POST */api/v1/notifications/read":{body:{}},
  }})
  await a.waitFor("label:消息通知")
  await a.press("label:消息通知")
  if(a.shows("label:查看全部消息"))await a.press("label:查看全部消息")
  await a.press("label:助手与系统")
  await a.waitFor("text:知识整理已暂停")
  expect(a.shows("text:有 2 项内容待确认")).toBe(true)
  expect(a.shows("text:你试过的方法有更新")).toBe(true)
  expect(a.shows("text:读书笔记")).toBe(false)
  await a.press("label:关注")
  expect(a.shows("text:读书笔记")).toBe(true)
  await a.press("label:未读")
  await a.press("label:加载更早的未读消息")
  await a.waitFor("text:提问进展")
  await a.press("label:标为已读，问题")
  await a.waitUntil(()=>!a.shows("text:提问进展"))
  await a.press("label:互动")
  await a.press("label:加载更早的消息")
  await a.waitFor("text:提问进展")
  expect(a.shows("label:标为已读，问题")).toBe(false)
  await a.press("label:全部已读")
  await a.press("label:未读")
  await a.waitFor("text:没有未读消息了")
  const writes=a.requests().filter(r=>r.method==="POST")
  expect(writes.length).toBe(2)
  expect(writes[0].body).toBe(JSON.stringify({id:earlier.id}))
  expect(writes[1].url.endsWith("/api/v1/notifications/read")).toBe(true)
})
