import {expect,open,test} from 'nsh/test'

const user={id:'alice',name:'林屿'}
const connection={id:'personal',ready:true,settingsVersion:'v1',models:['model-a'],host:'test.example'}
const state={user,users:[user],items:[],marks:[],notifications:[],instanceId:'test',demo:false,connections:[connection]}
const paper={id:'one',author:'alice',title:'双向链接',body:'笔记',version:2,images:[]}

for(const platform of ['web','android','windows'] as const) test(platform+' writer revises suggestions, adopts one, finds and inserts a real citation',async()=>{
  let version=0
  const app=await open('../App.tsx',{platform,width:platform==='android'?390:1240,height:920,clock:{},
    network:{
      '*/api/v1/state':{body:state},
      '*/home/recommendations':{body:[]},
      'GET */home/composer?slot=new':{body:'null'},
      'POST */home/composer?slot=new':{body:{revision:'rev'}},
      'GET */home/collection?*':{body:{items:[paper,{...paper,id:'other',author:'bob',title:'它'}]}},
      'POST */api/v1/ask':()=>({body:{mode:'live',model:'model-a',answer:'建议'+(++version)}}),
    }})
  await app.press('发布')
  await app.waitFor('label:Agent')
  await app.press('label:Agent')
  await app.type('label:写作指令','写一段开头')
  await app.press('label:发送')
  await app.waitFor('建议1')
  await app.type('label:写作指令','精简')
  await app.press('label:发送')
  await app.waitFor('建议2')
  const requests=app.requests().filter(req=>req.url.endsWith('/api/v1/ask'))
  expect(JSON.parse(requests[1].body!).message).toContain('建议1')
  await app.press('插入光标处 >> nth=1')
  await app.waitFor('已采用')
  await app.press('收起 Agent')
  if(platform==='android') await app.press('打开帖子收集箱')
  await app.press('我的帖子')
  await app.waitFor('label:加入收集箱 · 双向链接')
  expect(app.texts()).not.toContain('它')
  await app.press('label:加入收集箱 · 双向链接')
  await app.press('label:插入正文 · 双向链接')
  await app.clock!.fastForward(1000)
  const saves=app.requests().filter(req=>req.url.includes('/home/composer?slot=new')&&req.method==='POST')
  const snapshot=JSON.parse(saves.at(-1)!.body!).snapshot
  expect(snapshot.items).toEqual(['one'])
  expect(snapshot.itemVersions).toEqual([2])
  expect(JSON.stringify(snapshot.doc)).toContain('双向链接')
  expect(JSON.stringify(snapshot.doc)).toContain('建议2')
})
