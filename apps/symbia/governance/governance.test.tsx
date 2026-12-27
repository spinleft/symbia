import { expect, open, test, type StubRequest } from "nsh/test";

const at = "2026-06-02T10:00:00Z";
const admin = {id:"operator",role:"admin",name:"站点管理员"};
const user = {id:"contributor",role:"member",name:"核验员"};
const item = {id:"story",author:user.id,title:"原帖标题",version:1,comments:0,createdAt:at};
const task = {id:"task",itemId:item.id,itemTitle:item.title,title:"核对原文",createdAt:at};
const claim = {id:"claim",version:1,author:user.id,title:item.title,body:"命题内容",item:item.id,status:"candidate"};
const report = {id:"issue",status:"open",itemId:item.id,title:item.title,reason:"核验依据不足",available:true};
function page(name:string, operator=admin, width=1210, config:{state?:object;usage?:object}={}) {
  const state = {user:operator,users:[admin,user],agents:[],marks:[],items:[item],notifications:[],discussionAnalysis:true,...config.state};
  const network = {
    "*/api/v1/state":{body:state},
    "*/home/recommendations":{body:[]},
    "*/api/v1/admin":{body:{queue:[],discussionQueue:[{status:"pending",count:2}],
      runs:[{workload:"discussion",purpose:"maintenance",model:"test",runStatus:"discarded",createdAt:at}],
      budget:300,spent:3,budgetUnit:"tokens",...config.usage}},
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

test("Discussion summaries have a separate queue and a named entry in public usage",async()=>{
  const app = await page("admin",admin,390);
  await app.press("label:AI 运行");
  expect(app.texts()).toContain("讨论总结队列");
  expect(app.texts()).toContain("排队中");
  expect(app.texts()).toContain("讨论总结 · test");
  expect(app.texts()).toContain("未采用");
  await app.press("label:站点与助手");
  expect(app.texts()).toContain("AI 讨论总结");
});

test("Unlimited spending still shows usage, daily and stage limits on mobile",async()=>{
  const app = await page("admin",admin,390,{
    state:{answersStatus:"budget"},
    usage:{budget:"unlimited",answerSpent:2,answerBudget:100,dailyBudget:"unlimited",authorDailyBudget:100,
      stageBudgets:{discussion:"unlimited",extract:0}},
  });
  await app.press("label:AI 运行");
  expect(app.texts()).toContain("总额度　3 Token / 无限制");
  expect(app.texts()).toContain("问答额度　2 Token / 100 Token");
  expect(app.texts()).toContain("每日上限 无限制 · 每位作者每日上限 100 Token");
  expect(app.texts()).toContain("讨论总结 · 无限制");
  expect(app.texts()).toContain("内容提取 · 0（未开启）");
  expect(app.texts().join("").includes("NaN")).toBe(false);
  await app.press("label:站点与助手");
  expect(app.texts().join("").includes("社区问答剩余额度不足")).toBe(true);
  expect(app.texts()).toContain("额度不足");
});

test("A temporary request limit is labelled separately from exhausted budgets",async()=>{
  const app = await page("admin",admin,390,{state:{answersStatus:"rate"}});
  await app.press("label:站点与助手");
  expect(app.texts()).toContain("请求过多");
  expect(app.texts()).toContain("社区问答请求过多，请稍后重试。");
});

test("Local analysis shows the shared cap independently from unlimited search",async()=>{
  const app = await page("admin",admin,1210,{
    state:{answersStatus:"disabled",localSearchModel:"local",localPostAnalysis:true},
    usage:{budgetUnit:"usd",budget:1,spent:0.25,answerSpent:0.1,answerBudget:"unlimited",
      dailyBudget:1,authorDailyBudget:"unlimited",stageBudgets:{extract:0.5}},
  });
  await app.press("label:AI 运行");
  expect(app.texts()).toContain("总额度　0.25 美元 / 1 美元");
  expect(app.texts()).toContain("搜索额度　0.1 美元 / 无限制");
  expect(app.texts()).toContain("内容提取 · 0.5 美元");
  await app.press("label:站点与助手");
  expect(app.texts().join("").includes("请核对社区模型配置和问答额度")).toBe(true);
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
