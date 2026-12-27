import {signal} from 'nsh'
import {expect,open,test} from 'nsh/test'
import {createFeedPages} from './domain/feed-pages'
import {catalog,ordered} from './feed'

const reader={id:'reader',name:'读者',role:'member'}
const older={id:'older',name:'老作者'}
const note=(n:number)=>({id:'p'+n,title:'读书笔记 '+n,author:reader.id,body:'阅读记录',
  createdAt:'2026-12-01T12:00:00.000Z',status:'published',version:1,likes:0,comments:0,bookmarks:0})
const head={instanceId:'test',user:reader,users:[reader],marks:[],notifications:[],feedVersion:'1',feedCursor:'next1',
  items:Array.from({length:150},(_,i)=>note(i+1))}
const last={...note(151),title:'往年观察记录',author:older.id,likes:11}

test('Home opens post 151, keeps the scroll offset on return and includes it in suggestions',async()=>{
  let retry=false
  const items=head.items.map((row,i)=>i<6 ? {...row,likes:12} : row)
  const app=await open('./App.tsx',{platform:'android',width:390,height:780,network:{
    '*/api/v1/state':{body:{...head,items}},
    '*/home/recommendations':{body:[]},
    '*/api/v1/feed?*':()=>retry ? {body:{items:[head.items[149],last],users:[older],nextCursor:null}} : {status:503,body:{}},
    '*/api/v1/items/p151':{body:{item:last,comments:[]}},
  }})
  await app.press('帖子排序')
  await app.press('热门')
  await app.press('加载更多帖子')
  expect(app.texts()).toContain('重试加载')
  retry=true
  await app.press('重试加载')
  expect(app.texts()).toContain('已浏览到底，共 151 篇')
  expect(app.texts()).toContain(older.name)
  const position=()=>{
    const nodes=app.layoutTree()
    for (const node of nodes) {
      if (node.testID==='story-p151') return node.frame.y
      nodes.push(...node.children)
    }
    throw Error('Missing last post')
  }
  const initial=position()
  await app.scroll('id:feed',260)
  const before=position()
  expect(before<initial).toBe(true)
  await app.press(last.title)
  await app.press('返回')
  expect(position()).toBe(before)
  await app.type('id:search','往年观察')
  expect(app.texts().filter(t=>t===last.title).length).toBe(2)
  const requests=app.requests().filter(r=>r.url.includes('/feed?'))
  expect(requests.length).toBe(2)
  expect(requests.every(r=>r.url.endsWith('/feed?sort=latest&limit=50&cursor=next1'))).toBe(true)
  expect(requests.every(r=>Object.keys(r.headers).every(k=>!['cookie','x-symbia-account'].includes(k.toLowerCase())))).toBe(true)
})

test('Home uses opaque boundaries and deduplicates legacy pages in every sort',async()=>{
  const state=signal<any>(null)
  const calls:string[]=[]
  const pages=createFeedPages(state,async path=>{
    calls.push(path)
    const i=(calls.length-1)*50
    return i<150 ? {items:head.items.slice(i,i+50),nextCursor:'cursor/'+(i+50)} :
      i===150 ? {items:[last,last],users:[older,reader],nextCursor:'more'} :
      {items:[last,{...note(152),status:'withdrawn'},note(153)],nextCursor:null}
  })
  pages.refresh({...head,feedCursor:undefined})
  await pages.load()
  expect(calls.length).toBe(4)
  expect(calls[3].endsWith('&cursor=cursor%2F150')).toBe(true)
  await pages.load()
  expect(pages.more()).toBe(false)
  const rows=catalog(state())
  for (const sort of ['推荐','热门','最新']) {
    const ids=ordered(rows,sort,[last.id,last.id]).map(p=>p.id)
    expect(ids.length).toBe(152)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids[sort==='最新'?150:0]).toBe(last.id)
  }
  expect(state().users).toEqual([reader,older])
})

test('A Windows reader can like an older post and see its refreshed count',async()=>{
  let liked=false
  const app=await open('./App.tsx',{platform:'windows',width:1080,height:780,network:{
    '*/api/v1/state':()=>({body:{...head,marks:liked?[{target:last.id,kind:'like'}]:[]}}),
    '*/home/recommendations':{body:[]},
    '*/api/v1/feed?*':()=>({body:{items:[{...last,likes:liked ? 12 : 11}],users:[older],nextCursor:null}}),
    'POST */api/v1/marks':()=>{liked=true;return {body:{}}},
  }})
  await app.press('加载更多帖子')
  await app.press('赞同 11')
  const writes=app.requests().filter(r=>r.method==='POST')
  expect(writes.length).toBe(1)
  expect(JSON.parse(writes[0].body || '{}')).toEqual({kind:'like',target:last.id,enabled:true})
  expect(app.texts()).toContain('12')
  expect(app.texts()).toContain('已浏览到底，共 151 篇')
})

test('Home ignores simultaneous loads and late replies after an account or instance change',async()=>{
  for (const change of [{user:older},{instanceId:'new'}]) {
    const state=signal<any>(null)
    let reply!:(data:any)=>void
    let count=0
    const pages=createFeedPages(state,async ()=>{
      count++
      return new Promise(resolve=>{ reply=resolve })
    })
    pages.refresh(head)
    const pending=pages.load()
    await pages.load()
    expect(count).toBe(1)
    pages.refresh({...head,...change})
    reply({items:[last],nextCursor:null})
    await pending
    expect(state().items.length).toBe(150)
    expect(pages.busy()).toBe(false)
    expect(pages.more()).toBe(true)
  }
})

test('A repeated cursor leaves the previous page intact and lets the reader retry',async()=>{
  const state=signal<any>(null)
  let count=0
  const pages=createFeedPages(state,async ()=>({items:[last],nextCursor:++count===1?'next1':null}))
  pages.refresh(head)
  await pages.load()
  expect(state().items.length).toBe(150)
  expect(!!pages.problem()).toBe(true)
  expect(pages.more()).toBe(true)
  await pages.load()
  expect(state().items.length).toBe(151)
  expect(pages.problem()).toBe('')
  expect(pages.more()).toBe(false)
})

test('Home retains history on an unchanged poll and rechecks it after a public withdrawal',async()=>{
  const state=signal<any>(null)
  let count=0
  const pages=createFeedPages(state,async ()=>++count===1 ?
    {items:[last],users:[older],nextCursor:null} : {items:[note(152)],nextCursor:null})
  pages.refresh(head)
  await pages.load()
  pages.refresh(head)
  expect(count).toBe(1)
  expect(state().items[150].id).toBe(last.id)
  pages.refresh({...head,feedVersion:'2'})
  await Promise.resolve()
  expect(state().items[150].id).toBe('p152')
  expect(count).toBe(2)
})
