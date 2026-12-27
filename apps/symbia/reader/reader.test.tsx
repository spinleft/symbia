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

test("Reader requires formal statements even when the server has no reading report",()=>{
  for (const reading of [undefined,sample.reading]) {
    const graph = {claims:[
      {...claim,proposition:null}, {...claim,proposition:"非陈述句？ "}, {...claim,proposition:"说明\n正文"},
      {...claim,proposition:'{"data":"value"}'}, {...claim,proposition:'["script"]'},
      {...claim,proposition:"旧命题",correction:"已更正"}, {...claim,excerpt:"已撤回的片段"},
      {...claim,sourceKind:"comment"}, {...claim,sourceId:"other"}, {...claim,status:"superseded"},
      {...claim,body:"说明",proposition:"  "+claim.proposition+" "}, claim,
    ]};
    expect(points({...sample,reading,graph}).map(c=>c.text)).toEqual([claim.proposition]);
  }
  expect(points({...sample,reading:{status:"unavailable"}})).toEqual([]);
});

test("Reader preserves inline image order and keeps a separate cover out of the body",()=>{
  const images = [{id:"cover"},{id:"second"},{id:"first"}];
  const body = "前文\n\n![](attachment:3)\n\n中间\n![](attachment:2)\n后文\n\n[symbia-cover]: attachment:1";
  const parsed = articleBlocks({item:{...article,images,body},comments:[]});
  expect(parsed.map(b=>"image" in b ? b.image.id : "parts" in b ? b.parts.map(t=>t.text).join("") : b.block.type))
    .toEqual(["前文","first","中间","second","后文"]);
});

test("Reader resolves standalone photos in their quote and list without exposing a cover or remote URL",()=>{
  const images = [{id:"cover"},{id:"first"},{id:"last"}];
  const body = ["> 前文","> ![](attachment:2)","> 后文","","3. 甲","","   > ![](attachment:3)",
    "","   ![](attachment:1)","","   ![外部图片](https://example.test/track)","","[symbia-cover]: attachment:1"].join("\n");
  const parsed = articleBlocks({item:{...article,images,body},comments:[]});
  const quote = parsed[0], list = parsed[1];
  if (!("block" in quote) || quote.block.type!=="blockquote" || !("block" in list) || list.block.type!=="list")
    throw new Error("Nested blocks lost their structure");
  const photo = (data:unknown)=>({type:"custom",name:"photo",data});
  expect(quote.block.children.map(b=>b.type)).toEqual(["paragraph","custom","paragraph"]);
  expect(quote.block.children[1]).toEqual(photo(images[1]));
  const children = list.block.items[0].children;
  expect(list.block.start).toBe(3);
  expect(children.map(b=>b.type)).toEqual(["paragraph","blockquote","paragraph"]);
  expect(children[1].type==="blockquote" && children[1].children).toEqual([photo(images[2])]);
});

const network = {
  "*/api/v1/state":{body:{user:author,users:[author],items:[article],marks:[],connections:[],notifications:[]}},
  "*/home/recommendations":{body:[]},
  "*/api/v1/items/sample":{body:sample},
};
test("Community and article agree on wording and show the original excerpt on demand",async()=>{
  const raw = '{"outcome":"success","title":"原始资料"}';
  const valid = {...claim,title,body:"描述文字"};
  const second = {...valid,id:"second",proposition:"换行数也会变化。",status:"disputed"};
  const app = await open("../App.tsx",{platform:"windows",width:1271,height:980,
    modules:{nsh:{"UrlScheme.url":"http://127.0.0.1:4175/#/browse/knowledge"}},
    network:{...network,
      "*/home/claims?cursor=0":{body:{claims:[
        {...valid,id:"note",body:raw,proposition:null},
        {...valid,id:"serialized",proposition:raw},
        {...valid,id:"practice",sourceKind:"practice",body:raw,proposition:"实践记录"},
        {...valid,id:"edited",correction:"已更正",proposition:"过期观点"},valid,
      ],nextCursor:40}},
      "*/home/claims?cursor=40":{body:{claims:[valid,second],nextCursor:null}},
    }});
  await app.waitFor("text:"+claim.proposition);
  for (const hidden of [valid.body,raw,"实践记录","过期观点",body]) expect(app.texts()).not.toContain(hidden);
  expect(app.texts()).toContain("原文 · 第 2 版 · "+title);
  await app.press("text:加载更多");
  await app.waitFor("text:"+second.proposition);
  expect(app.texts()).toContain("有争议");
  expect(app.texts().filter(t=>t===claim.proposition).length).toBe(1);
  await app.press("text:"+claim.proposition);
  await app.waitFor("text:"+body);
  await app.press("text:"+title);
  await app.press("id:reader-guide");
  expect(app.texts()).toContain(claim.proposition);
  expect(app.requests().every(r=>r.method==="GET")).toBe(true);
});

test("Reader displays image captions in nested list quotes",async()=>{
  const nested = {...article,body:"- 前文\n  > ![](attachment:1)\n\n[symbia-cover]: attachment:0",
    images:[{id:"quote",caption:"引文中的配图"}]};
  const app = await open("../App.tsx",{platform:"windows",width:1271,height:980,network:{...network,
    "*/api/v1/items/sample":{body:{item:nested,comments:[]}},
  }});
  await app.press(title);
  await app.waitFor("text:引文中的配图");
  await app.press("查看大图");
  expect(app.shows("关闭大图")).toBe(true);
});

test("An unavailable analysis does not promise progress or show unsupported claims",async()=>{
  const app = await open("../App.tsx",{platform:"android",width:390,height:840,network:{...network,
    "*/api/v1/items/sample":{body:{...sample,reading:{status:"unavailable"}}},
  }});
  await app.press(title);
  await app.waitFor("text:AI 分析暂不可用");
  expect(app.shows("id:reader-guide")).toBe(false);
});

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
