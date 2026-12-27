import { expect, open, test } from "nsh/test";
import { discussionBlocks, type Comment, type DiscussionReport } from "./model";

const member = {id:"me",name:"小齐"}, peer = {id:"peer",name:"小程"};
const createdAt = "2026-06-01T02:00:00Z";
const item = {id:"sample",title:"共享书架",body:"试用笔记",version:2,author:"me",createdAt,status:"published"};
const initial = {id:"first",body:"周末开放，来的人更多。",author:"peer",createdAt};
const reply = {id:"second",body:"我试过周末开放，归还也更多。",parent:"first",author:"me",createdAt};
const first = {id:initial.id,excerpt:"来的人更多"};
const second = {id:reply.id,excerpt:"归还也更多"};
const oldText = "周末开放增加到访。", newText = "两人观察到到访和归还增加。";
const done:DiscussionReport = {
  status:"done",included:1,total:1,partial:false,model:"社区测试模型",
  blocks:[{body:oldText,sources:[first]}],
};
const updated:DiscussionReport = {...done,included:2,total:2,blocks:[{body:newText,sources:[first,second]}]};

test("A discussion requires an intact source for every assertion, including replies",()=>{
  const comments = [initial,reply];
  expect(discussionBlocks(updated,comments)[0].sources.map(s=>s.comment.author)).toEqual(["peer","me"]);
  expect(discussionBlocks(updated,[initial,{...reply,body:"原文已经更改。"}])).toEqual([]);
  expect(discussionBlocks(updated,[initial])).toEqual([]);
  expect(discussionBlocks(done,comments)).toHaveLength(1);
  for (const sources of [[],[first,first],[first,{...second,id:"elsewhere"}],[{...second,excerpt:" "}],[{...second,excerpt:first.excerpt}]]) {
    const blocks = [...updated.blocks,{body:"没有依据的观点",sources}];
    expect(discussionBlocks({...updated,blocks},comments)).toEqual([]);
  }
  for (const status of ["pending","running","uncertain","failed","empty"] as const) {
    expect(discussionBlocks({...updated,status},comments)).toEqual([]);
  }
});

async function reader(platform:"android"|"windows"|"web", rows:Comment[],report?:DiscussionReport) {
  let snapshot = {rows,report,delay:0,version:item.version};
  let writes = 0;
  const app=await open("../App.tsx",{platform,width:platform==="android"?390:1220,height:1400,clock:{},
    network:{
      "*/api/v1/state":{body:{items:[item],users:[member,peer],user:member,marks:[],notifications:[],discussionAnalysis:true}},
      "*/home/inbox":{body:{id:member.id,unread:0}},
      "*/home/recommendations":{body:[]},
      "*/api/v1/items/sample":()=>({delay:snapshot.delay,body:{
        item:{...item,comments:snapshot.rows.length,version:snapshot.version},comments:snapshot.rows,
        reading:{status:"unavailable",discussion:snapshot.report},
      }}),
      "POST */api/v1/items/sample/comments":()=>({body:{id:++writes===1?reply.id:"third"}}),
    }});
  await app.press(item.title);
  await app.waitFor("id:reader-input");
  return {
    app, next:(rows:Comment[],report?:DiscussionReport,delay=0,version=2)=>snapshot={rows,report,delay,version},
    reads:()=>app.requests().filter(r=>r.url.endsWith("/items/sample")).length,
  };
}

test("Expanded discussions follow remote updates, preserve drafts and reveal the cited reply",async()=>{
  const {app,next,reads}=await reader("android",[initial],done);
  await app.press("label:AI 讨论总结");
  await app.waitFor("text:"+oldText);
  await app.press("label:回复");
  await app.type("id:reader-input","没有发布的内容");
  next([initial,reply],{...updated,status:"pending"});
  await app.wait(30100);
  await app.waitFor("正在整理最新讨论…");
  expect(app.texts()).not.toContain(oldText);
  expect(app.texts()).not.toContain(newText);
  expect(app.value("id:reader-input")).toBe("没有发布的内容");
  expect(app.shows("label:回复 "+peer.name)).toBe(true);
  next([initial,reply],{...updated,partial:true});
  await app.wait(2200);
  await app.waitFor("text:"+newText);
  expect(app.texts().join("")).toContain("部分评论可能只取了片段");
  expect(app.texts()).toContain(second.excerpt);
  const target="id:reader-comment-second", style=app.viewStyle(target)?.backgroundColor;
  await app.press("label:查看小齐的回复原文");
  expect(app.viewStyle(target)?.backgroundColor).not.toBe(style);
  await app.wait(3100);
  expect(app.viewStyle(target)?.backgroundColor).toBe(style);
  await app.press("label:AI 讨论总结");
  const before = reads();
  await app.wait(32000);
  expect(reads()).toBe(before);
  expect(app.requests().every(r=>r.method==="GET")).toBe(true);
});

test("Posting invalidates the old report immediately and ignores a stale detail response",async()=>{
  const {app,next}=await reader("windows",[initial],done);
  await app.press("label:AI 讨论总结");
  await app.waitFor("text:"+oldText);
  await app.press("label:回复");
  await app.type("id:reader-input",reply.body);
  next([initial],done,2500);
  await app.press("label:刷新评论");
  next([initial,reply],{...updated,status:"running"},250);
  await app.press("label:发送评论");
  await app.wait(50);
  expect(app.texts()).not.toContain(oldText);
  expect(app.texts()).toContain(reply.body);
  await app.wait(400);
  await app.waitFor("正在整理最新讨论…");
  next([initial,reply],updated);
  await app.wait(3000);
  await app.waitFor("text:"+newText);
  expect(app.value("id:reader-input")).toBe("");
  expect(app.count("text:"+reply.body)).toBe(1);
  const writes = app.requests().filter(r=>r.method==="POST");
  expect(writes.length).toBe(1);
  expect(JSON.parse(writes[0].body!).parent).toBe(initial.id);
});

test("Consecutive comments wait for a snapshot containing both before showing any summary",async()=>{
  const {app,next}=await reader("windows",[initial],done);
  const third = {...reply,id:"third",body:"下午也有不少人来。"};
  const latest = "周末开放增加了下午的到访。";
  await app.press("label:AI 讨论总结");
  await app.waitFor("text:"+oldText);
  next([initial,reply],updated,1000);
  await app.type("id:reader-input",reply.body);
  await app.press("label:发送评论");
  next([initial,reply],updated);
  await app.type("id:reader-input",third.body);
  await app.press("label:发送评论");
  await app.wait(1200);
  expect(app.texts()).toContain(third.body);
  expect(app.texts()).not.toContain(newText);
  expect(app.texts()).not.toContain(oldText);
  next([initial,reply,third],{...done,total:3,included:3,
    blocks:[{body:latest,sources:[first,{id:third.id,excerpt:"下午也有不少人来"}]}]});
  await app.wait(1000);
  await app.waitFor("text:"+latest);
  expect(app.count("text:"+third.body)).toBe(1);
});

test("An edit to the same comment invalidates its quote and a removed reply target cannot become a new post",async()=>{
  const {app,next}=await reader("windows",[initial],done);
  await app.press("label:AI 讨论总结");
  await app.waitFor("text:"+oldText);
  await app.press("label:回复");
  await app.type("id:reader-input","请补充说明");
  const edited={...initial,body:"先前的统计有误。"};
  next([edited],done);
  await app.press("label:刷新评论");
  await app.waitFor("无法核对总结来源，请刷新评论。");
  expect(app.texts()).toContain(edited.body);
  expect(app.texts()).not.toContain(oldText);
  expect(app.shows("label:查看小程的评论原文")).toBe(false);
  next([]);
  await app.press("label:刷新评论");
  await app.waitFor("text:评论 0");
  expect(app.shows("label:AI 讨论总结")).toBe(false);
  await app.press("label:发送评论");
  await app.waitFor("原评论已不可见，请重新选择回复对象。");
  expect(app.value("id:reader-input")).toBe("请补充说明");
  expect(app.requests().every(r=>r.method==="GET")).toBe(true);
});

test("First comment, empty, failed, mismatched and superseded reports never claim stale content",async()=>{
  const {app,next}=await reader("web",[]);
  expect(app.shows("label:AI 讨论总结")).toBe(false);
  const comment={...reply,parent:undefined};
  await app.type("id:reader-input",comment.body);
  next([comment],{...done,status:"empty"});
  await app.press("label:发送评论");
  await app.waitFor("label:AI 讨论总结");
  await app.press("label:AI 讨论总结");
  await app.waitFor("目前还没有可归纳的讨论要点。");
  next([comment],{...done,status:"failed"});
  await app.press("label:刷新评论");
  await app.waitFor("讨论总结暂不可用，可稍后刷新评论。");
  next([comment],done);
  await app.press("label:刷新评论");
  await app.waitFor("无法核对总结来源，请刷新评论。");
  expect(app.texts()).not.toContain(oldText);
  next([initial],done,0,3);
  await app.press("label:刷新评论");
  await app.waitFor("帖子已更新，请重新打开查看。");
  expect(app.texts()).not.toContain(oldText);
  expect(app.texts()).toContain(comment.body);
});
