import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createWriterBox} from '../../apps/symbia/editor/writer-box.js'

function element(tag,text,cls) {
  return {
    tag,cls,textContent:text,children:[],value:'',
    setAttribute(name,value) { this[name] = value },
    append(...nodes) { this.children.push(...nodes) },
    replaceChildren(...nodes) { this.children = nodes },
    addEventListener(name,fn) { this['on' + name] = fn },
  }
}

function tree(node) {
  return [node,...node.children.filter(n => n.tag).flatMap(tree)]
}

const mine = {id:'first',title:'两本书',author:'小舟',authorId:'me',cover:'/cover',summary:'关联旁注',version:4}
const other = {id:'second',title:'读书会',author:'小舟',authorId:'other',version:1,summary:'同一页的两种译法'}

function open(t,items = [],exclude) {
  const controller = new AbortController()
  t.after(() => controller.abort())
  const insert = t.mock.fn()
  const changed = t.mock.fn()
  const box = createWriterBox({
    posts:[mine,other],el:element,icon:element,user:{id:'me'},
    signal:controller.signal,people:new Map([['me',{name:'小舟'}]]),
    experiences() { assert.fail('the collection must not search private experiences') },
  },{items,insert,changed,exclude})
  const find = (key,value) => tree(box).find(node => node[key] === value)
  const input = find('tag','input')
  return {
    items,insert,changed,find,
    authors:() => tree(box).filter(n => n.tag === 'a').map(n => n.href),
    search(query) { input.value = query; input.oninput() },
    submit:() => find('tag','form').onsubmit({preventDefault() {}}),
    press:text => find('textContent',text).onclick(),
    pick:() => tree(box).filter(n => n.cls === 'box-pick'),
    click:label => find('aria-label',label).onclick(),
  }
}

test('collecting, inserting, and removing posts are separate operations scoped to one draft', async t => {
  const fetch = t.mock.method(globalThis,'fetch')
  const editor = open(t)
  editor.search('小舟 书')
  assert.equal(fetch.mock.callCount(),0)
  assert.equal(editor.pick().length,2)
  assert.deepEqual(editor.authors(),['#/u/me','#/u/other'])
  editor.press('我的帖子')
  assert.equal(editor.pick().length,1)
  const [result] = editor.pick()
  result.onclick()
  assert.equal(result.disabled,true)
  result.onclick()
  assert.deepEqual(editor.items,[mine])
  assert.equal(editor.changed.mock.callCount(),1)
  assert.equal(editor.insert.mock.callCount(),0)
  editor.press('社区帖子')
  assert.equal(editor.pick()[0].disabled,true)
  editor.press('收起')
  const restored = open(t,editor.items)
  assert.deepEqual(restored.authors(),['#/u/me'])
  restored.click('插入正文 · 两本书')
  assert.equal(restored.insert.mock.calls[0].arguments[0].id,'first')
  assert.equal(restored.insert.mock.calls[0].arguments[0].version,4)
  assert.equal(restored.changed.mock.callCount(),0)
  assert.equal(restored.items.length,1)
  restored.click('从收集箱移除 · 两本书')
  assert.equal(restored.changed.mock.callCount(),1)
  assert.equal(editor.items.length,0)
  assert.equal(restored.insert.mock.callCount(),1)
})

test('author scope is sent before paging, typed keywords stay local until submitted and stale results are dropped', async t => {
  const pending = []
  const fetch = t.mock.method(globalThis,'fetch',() => new Promise(resolve => pending.push(resolve)))
  const editor = open(t)
  editor.search('旧笔记')
  editor.press('我的帖子')
  assert.equal(fetch.mock.callCount(),0)
  const waiting = editor.submit()
  const [path,options] = fetch.mock.calls[0].arguments
  assert.equal(path,'/home/collection?q=' + encodeURIComponent('旧笔记') + '&author=me')
  assert.equal(options.credentials,'omit')
  assert.equal(options.body,undefined)
  editor.search('三年前')
  assert.ok(options.signal.aborted)
  const response = {ok:true,json:async () => ({items:[
    {id:'past',author:'me',title:'三年前的旧笔记',body:'发布的原文',version:12},
    {id:'past',author:'me',title:'三年前的旧笔记',body:'发布的原文',version:12},
    {id:'their',author:'other',title:'三年前',body:'别人的笔记',version:3},
    {id:'missing',author:'me',title:'缺少可引用的版本'},
  ]})}
  pending.shift()(response)
  await waiting
  assert.equal(editor.pick().length,0)
  const current = editor.submit()
  pending.shift()(response)
  await current
  assert.equal(editor.pick().length,1)
  editor.click('加入收集箱 · 三年前的旧笔记')
  assert.equal(editor.items[0].author,'小舟')
  assert.equal(editor.items[0].summary,'发布的原文')
  assert.equal(editor.items[0].version,12)
})

test('empty personal browsing pages through history and keeps existing results if loading more fails', async t => {
  const first = {id:'old',title:'旧文',version:8,author:'me',authorName:'现在的昵称'}
  const second = {id:'older',title:'更早的旧文',version:6,author:'me'}
  const replies = [
    {items:[first],next:'2026-12-26T12:34:56.789+08:00|old'},
    null,
    {items:[first,second]},
  ]
  const fetch = t.mock.method(globalThis,'fetch',async () => {
    const reply = replies.shift()
    return {ok:!!reply,json:async () => reply}
  })
  const editor = open(t)
  await editor.press('我的帖子')
  assert.equal(fetch.mock.calls[0].arguments[0],'/home/collection?q=&author=me')
  const more = editor.find('cls','box-more')
  assert.equal(more.hidden,false)
  await more.onclick()
  const next = new URL(fetch.mock.calls[1].arguments[0],'http://localhost')
  assert.equal(next.searchParams.get('author'),'me')
  assert.equal(next.searchParams.get('before'),'2026-12-26T12:34:56.789+08:00|old')
  assert.equal(more.disabled,false)
  assert.equal(editor.pick().length,1)
  await more.onclick()
  assert.equal(editor.pick().length,2)
  assert.equal(more.hidden,true)
  editor.click('加入收集箱 · 旧文')
  assert.equal(editor.items[0].author,'现在的昵称')
  assert.equal(editor.items[0].version,8)
})

test('100 posts is a hard cap with visible guidance, and removing one releases the slot', t => {
  const items = Array.from({length:99},(_,i) => ({id:'post'+i,title:'文章'+i,author:'作者'}))
  const editor = open(t,items)
  editor.search('小舟')
  const limit = editor.find('cls','box-limit')
  assert.equal(limit.hidden,true)
  const [add,other] = editor.pick()
  add.onclick()
  assert.equal(limit.hidden,false)
  assert.match(limit.textContent,/100/)
  assert.equal(other.disabled,true)
  other.onclick()
  assert.equal(items.length,100)
  assert.equal(editor.changed.mock.callCount(),1)
  editor.click('从收集箱移除 · 文章0')
  assert.equal(limit.hidden,true)
  assert.equal(other.disabled,false)
  other.onclick()
  assert.equal(items.length,100)
  assert.equal(items.at(-1).id,'second')
})

test('a newer version requires an explicit collection update and a withdrawn match never comes back from local results', async t => {
  let items = [{id:'first',author:'me',version:5,title:'新版两本书'}]
  const fetch = t.mock.method(globalThis,'fetch',async () => ({ok:true,json:async () => ({items})}))
  const editor = open(t,[mine])
  editor.search('两本书')
  await editor.submit()
  assert.equal(fetch.mock.calls[0].arguments[0],'/home/collection?q=' + encodeURIComponent('两本书'))
  assert.equal(editor.items[0].version,4)
  editor.click('更新收集箱 · 新版两本书')
  assert.equal(editor.items.length,1)
  assert.equal(editor.changed.mock.callCount(),1)
  editor.click('插入正文 · 新版两本书')
  assert.equal(editor.insert.mock.calls[0].arguments[0].version,5)
  items = []
  editor.search('两本书')
  await editor.submit()
  assert.equal(editor.pick().length,0)
})

test('exclude the post being edited from both local and server results', async t => {
  const editor = open(t,[],'first')
  editor.search('两本书')
  assert.equal(editor.pick().length,0)
  t.mock.method(globalThis,'fetch',async () => ({ok:true,json:async () => ({items:[
    {id:'first',author:'me',version:5,title:'两本书'},
  ]})}))
  await editor.submit()
  assert.equal(editor.pick().length,0)
})
