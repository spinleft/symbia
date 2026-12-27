import {expect,open,test} from 'nsh/test'
import {catalog,excerpt,grid,ordered} from './feed'
import {routePath} from './core'

const author = {id:'reader',name:'读者',role:'member'}
const post = {id:'notes',author:author.id,title:'给读书笔记留下上下文',body:'先记下阅读时的问题。',createdAt:'2026-12-01T12:00:00Z',
  status:'published',version:1,likes:7,bookmarks:0,comments:3}
const state = {user:author,users:[author],items:[post],marks:[],notifications:[]}
const network = {
  '*/api/v1/state':{body:state},
  '*/home/recommendations':{body:[]},
  'POST */home/answer':{body:{q:'读书笔记',status:'done',blocks:[{body:'保留上下文。',citations:[1]}],items:[post]}},
}
test('Home adapts its column count and does not leak image markup into summaries',()=>{
  expect([320,390,1271,1600].map(w=>grid(w).count)).toEqual([1,2,4,5])
  expect(excerpt('**我的记录**\n![](attachment:2)\n\n[symbia-cover]: attachment:1')).toBe('我的记录')
})
test('Home keeps active human contributions first and blends recommendations without duplicates',()=>{
  const items = [post,{...post,id:'gone',status:'withdrawn'},{...post,id:'agent',agent:true,likes:400},
    {...post,id:'other',likes:4},{...post,id:'match',likes:1},{...post,id:'more',likes:3}]
  const list = catalog({...state,items})
  expect(ordered(list,'推荐',['match','notes','match']).map(x=>x.id)).toEqual(['notes','other','match','more','agent'])
  expect(ordered(list,'热门',[])[0].id).toBe('agent')
})
test('Internal links preserve question anchors and encoded draft IDs',()=>{
  for(const path of ['/read/notes?questionId=note-2','/draft/key%2F2','/settings/agent']) expect(routePath(path)).toBe(path)
  for(const path of ['//host','/read/%2f','/read/%2e%2e','/read/%','https://example.org']) expect(routePath(path)).toBe('/')
})
test('Sorting and typing stay local until the search is submitted',async()=>{
  const app=await open('./App.tsx',{platform:'windows',width:1271,height:900,network})
  await app.press('帖子排序')
  await app.press('热门')
  expect(app.texts()).toContain('热门')
  await app.type('id:search','读书笔记')
  expect(app.requests().filter(r=>r.method==='POST')).toEqual([])
  await app.press('搜索')
  expect(app.texts()).toContain('保留上下文。')
  expect(app.texts()).toContain('1. '+post.title)
  const writes=app.requests().filter(r=>r.method==='POST')
  expect(writes.length).toBe(1)
  expect(writes[0].url.endsWith('/home/answer')).toBe(true)
  expect(Object.keys(writes[0].headers).some(k=>['cookie','x-symbia-account'].includes(k.toLowerCase()))).toBe(false)
})
test('Private pages request login when no account is available',async()=>{
  const app=await open('./App.tsx',{platform:'android',width:390,height:840,network:{'*/api/v1/state':{body:{...state,user:null}}}})
  await app.press('发布')
  expect(app.texts()).toContain('登录共栖社区')
  expect(app.requests().every(r=>r.url.endsWith('/state'))).toBe(true)
})
test('Returning from a post keeps the previous reading position in the feed',async()=>{
  const items=Array.from({length:24},(_,i)=>({...post,id:String(i),title:'笔记 '+i}))
  const app=await open('./App.tsx',{platform:'android',width:390,height:670,network:{...network,
    '*/api/v1/state':{body:{...state,items}},
    '*/api/v1/items/6':{body:{item:items[6],comments:[]}},
  }})
  const top=()=>{
    const nodes=app.layoutTree()
    for (const node of nodes) {
      if (node.testID==='story-6') return node.frame.y
      nodes.push(...node.children)
    }
    throw Error('Missing post')
  }
  const initial=top()
  await app.scroll('id:feed',340)
  const before=top()
  expect(before<initial).toBe(true)
  await app.press('笔记 6')
  await app.press('返回')
  expect(top()).toBe(before)
})
