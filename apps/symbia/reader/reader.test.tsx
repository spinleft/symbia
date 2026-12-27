import { expect, open, test } from "nsh/test";
import { groups, points, terms, type Detail } from "./model";
import { articleBlocks } from "./prose";

const title = "不同宽度下阅读同一篇文章";
const body = "正文里有一段术语说明。这是一段足够长的文字，被分成不同的行以后仍然可以逐行阅读。";
const author = {id:"reader",name:"读者",role:"member"};
const article = {id:"sample",title,body,author:"reader",status:"published",version:2,createdAt:"2026-06-01T02:00:00Z",
  comments:0,likes:3,bookmarks:1,questions:[],images:[]};
const claim = {id:"fact",body,excerpt:body,author:"reader",sourceKind:"item",item:article.id,sourceVersion:2,
  kind:"observation",status:"candidate",proposition:"段落宽度会影响每行字数。"};
const sample:Detail = {
  item:article,comments:[],reading:{status:"done",summary:"不同宽度下的排版示例。",model:"test-model",
    terms:[{label:"术语",description:"具有特定含义的词语。",excerpt:body}]},
  graph:{claims:[claim],relations:[
    {leftItem:"sample",rightItem:"narrow",rightTitle:"移动端阅读",kind:"related",reason:"共同的话题"},
    {leftItem:"narrow",leftTitle:"移动端阅读",rightItem:"sample",kind:"conflicts",reason:"存在分歧"},
    {leftItem:"sample",rightItem:"wide",rightTitle:"电脑上阅读",kind:"supports",reason:"同一例子"},
    {leftItem:"sample",rightItem:"measure",rightTitle:"测量行宽",kind:"supports",reason:"另一例子"},
  ]},
};
test("Reader uses only the current source and groups related posts by relationship",()=>{
  expect(points(sample).map(c=>c.id)).toEqual(["fact"]);
  expect(points({...sample,graph:{claims:[{...claim,sourceVersion:1},{...claim,excerpt:"缺失原文"},{...claim,kind:"question"}]}})).toEqual([]);
  expect(terms({...sample,item:{...article,body:"更新后的正文"}})).toEqual([]);
  expect(groups(sample).map(rows=>rows.map(r=>r.id))).toEqual([["narrow"],["wide","measure"]]);
});

test("Reader preserves inline image order and keeps a separate cover out of the body",()=>{
  const images = [{id:"cover"},{id:"second"},{id:"first"}];
  const body = "前文\n\n![](attachment:3)\n\n中间\n![](attachment:2)\n后文\n\n[symbia-cover]: attachment:1";
  const parsed = articleBlocks({item:{...article,images,body},comments:[]});
  expect(parsed.map(b=>"image" in b ? b.image.id : "parts" in b ? b.parts.map(t=>t.text).join("") : b.block.type))
    .toEqual(["前文","first","中间","second","后文"]);
});

const network = {
  "*/api/v1/state":{body:{user:author,users:[author],items:[article],marks:[],connections:[],notifications:[]}},
  "*/home/recommendations":{body:[]},
  "*/api/v1/items/sample":{body:sample},
};
test("Reader opens evidence and definitions on demand",async()=>{
  const app = await open("../App.tsx",{platform:"windows",width:1271,height:980,network});
  await app.press(title);
  expect(app.texts()).not.toContain(sample.reading!.summary!);
  await app.press("id:reader-guide");
  expect(app.texts()).toContain(sample.reading!.summary!);
  await app.press(claim.proposition);
  expect(app.texts()).toContain(body);
  await app.press("id:reader-guide");
  await app.press("id:reader-term-术语");
  expect(app.texts()).toContain("具有特定含义的词语。");
  await app.press("收起概念解释");
  expect(app.shows("id:reader-term")).toBe(false);
  await app.press("下一篇关联帖子（相互支持）");
  expect(app.texts()).toContain("2 / 2");
});
test("Reader mobile dock stays outside the article scroller",async()=>{
  const app = await open("../App.tsx",{platform:"android",width:390,height:840,network});
  await app.press(title);
  const dock = app.layout("id:reader-like")!;
  const scroll = app.layout("id:reader-scroll")!;
  expect(dock.y >= scroll.y+scroll.height).toBe(true);
  await app.press("id:reader-comment");
  await app.type("id:reader-input","未提交的评论");
  expect(app.enabled("发送评论")).toBe(true);
  expect(app.requests().filter(r=>r.method==="POST")).toEqual([]);
});
