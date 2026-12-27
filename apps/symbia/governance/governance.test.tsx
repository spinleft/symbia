import { expect, open, test, type StubRequest } from "nsh/test";

const at = "2026-06-02T10:00:00Z";
const admin = {id:"operator",role:"admin",name:"站点管理员"};
const user = {id:"contributor",role:"member",name:"核验员"};
const item = {id:"story",author:user.id,title:"原帖标题",version:1,comments:0,createdAt:at};
const task = {id:"task",itemId:item.id,itemTitle:item.title,title:"核对原文",createdAt:at};
const claim = {id:"claim",version:1,author:user.id,title:item.title,body:"命题内容",item:item.id,status:"candidate"};
const report = {id:"issue",status:"open",itemId:item.id,title:item.title,reason:"核验依据不足",available:true};
function page(name:string, operator=admin, width=1210) {
  const state = {user:operator,users:[admin,user],agents:[],marks:[],items:[item],notifications:[]};
  const network = {
    "*/api/v1/state":{body:state},
    "*/home/recommendations":{body:[]},
    "*/api/v1/admin":{body:{queue:[],runs:[],budget:300,spent:3,budgetUnit:"tokens"}},
    "*/api/v1/feed?*":{body:{items:[item]}},
    "*/api/v1/graph?*":{body:{claims:[claim]}},
    "*/home/tasks?*":(r:StubRequest)=>({body:r.url.includes("review=true") ?
      {tasks:[{...task,owner:user.id,status:"submitted",result:"待审核的结果"}],pending:1} :
      {tasks:[{...task,owner:operator.id,status:"claimed"}]}}),
    "*/home/admin?*":(r:StubRequest)=>({body:r.url.includes("area=members") ? {rows:[admin,user]} :
      r.url.includes("area=reports") ? {rows:[report],pending:1} : {rows:[]}}),
    "POST */api/v1/*":{body:{ok:true}},
  };
  return open("../App.tsx",{network,width,height:1024,platform:width>810?"windows":"android",
    modules:{"nsh":{"UrlScheme.url":"http://127.0.0.1:4175/#/"+name}}});
}

test("Moderator actions require explicit confirmation and a reason for withdrawal",async()=>{
  const app = await page("admin");
  await app.press("撤回帖子");
  expect(app.enabled("确认撤回帖子")).toBe(false);
  await app.type("撤回原因","原因示例");
  expect(app.enabled("确认撤回帖子")).toBe(true);
  await app.press("取消");
  expect(app.requests().filter(r=>r.method==="POST")).toEqual([]);
  for (const [tab,label] of [["帖子与评论","查看帖子"],["命题复核","命题内容"],["任务核验","待审核的结果"],
    ["成员管理","设为管理员"],["AI 运行","知识提取队列"],["站点与助手","站点配置"],["操作记录","暂无相关记录。"]]) {
    await app.press("label:"+tab);
    expect(app.texts()).toContain(label);
  }
});

test("Member access guard prevents dashboard requests",async()=>{
  const app = await page("admin",user,390);
  expect(app.texts()).toContain("仅社区管理员可以访问此页");
  expect(app.requests().some(r=>r.url.includes("/admin"))).toBe(false);
});

test("Task submission retains an unsent draft and posts the challenge only on submit",async()=>{
  const app = await page("tasks",user,390);
  await app.press("填写核验结果");
  expect(app.enabled("提交审核")).toBe(false);
  await app.type("label:核验结果","核验结果示例");
  await app.type("label:依据","原文第 5 页");
  await app.press("结果与原帖结论不同，可以作为反例");
  await app.press("收起");
  await app.press("填写核验结果");
  expect(app.requests().filter(r=>r.method==="POST")).toEqual([]);
  await app.press("提交审核");
  const writes = app.requests().filter(r=>r.method==="POST");
  expect(writes.length).toBe(1);
  expect(writes[0].url.endsWith("/api/v1/tasks/task/submit")).toBe(true);
  expect(JSON.parse(writes[0].body!)).toEqual({result:"核验结果示例",source:"原文第 5 页",challenge:true});
});
