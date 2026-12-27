import assert from 'node:assert/strict'
import {test} from 'node:test'
import {autosave,decodeDraft,restoreDraft,snapshotDraft} from '../../apps/symbia/editor/drafts.js'
import {schema} from '../../apps/symbia/editor/writer-rich.js'
import {pendingDraft} from '../../apps/symbia/editor/pending.js'
import {editorAccount,submission} from '../../apps/symbia/editor/client.js'
import {openDraft,draftPayload} from '../../apps/symbia/editor/compose.js'

test('editor requires the opening account and binds retries to its session and lifetime',async t=>{
  const page = new AbortController()
  const replies = [
    {user:{id:'bob'}},{user:{id:'alice',banned:true}},{user:null},
    {user:{id:'alice'},users:[{id:'u',name:'作者'}],items:[{id:'article',author:'u',version:3}]},
  ]
  const send = t.mock.method(globalThis,'fetch',async(path,options)=>{
    if (path === '/api/v1/state') return Response.json(replies.shift())
    assert.equal(path,'/api/v1/items')
    assert.equal(options.method,'POST')
    assert.equal(options.credentials,'same-origin')
    assert.equal(options.signal,page.signal)
    assert.equal(options.headers['X-Symbia-Account'],'alice')
    return Response.json({item:{id:'post'}})
  })
  for (let i=0;i<3;i++) await assert.rejects(editorAccount('alice',page.signal),/登录账号/)
  const account = await editorAccount('alice',page.signal)
  assert.equal(account.posts[0].author,'作者')
  const submit = submission((body,key)=>account.write('items',body,key))
  send.mock.mockImplementationOnce(async()=>{throw new Error('断开连接')})
  const post = {title:'标题',body:'内容'}
  await assert.rejects(submit(post),/断开连接/)
  await submit(post)
  await submit(post)
  const [first,retry,next] = send.mock.calls.slice(-3).map(c=>c.arguments[1].headers['Idempotency-Key'])
  assert.ok(first)
  assert.equal(first,retry)
  assert.notEqual(first,next)
  page.abort()
})

test('a pending editor loads the exact source revision, keeps private media and saves only an edit',async t=>{
  const proposal = {id:'1',revision:2,client:'助手',target:{action:'article'},
    publicPayload:{title:'问题',body:'建议',questions:['还有哪些例子？']},images:[{id:'private',caption:'图注'}]}
  const draft = {id:'1',revision:2,action:'merge',title:'两次尝试',body:'对比',status:'pending'}
  const ctx = {
    get:async path=>path==='proposals' ? {proposals:[proposal]} : {drafts:[draft,{...draft,id:'2',status:'approved'}]},
    write:t.mock.fn(),signal:new AbortController().signal,
  }
  await assert.rejects(pendingDraft(ctx,'draft/2/2'),/已处理/)
  await assert.rejects(pendingDraft(ctx,'proposal/1/1'),/已更新/)
  const article = openDraft(await pendingDraft(ctx,'proposal/1/2'))
  assert.equal(article.key,'pending:proposal/1/2')
  assert.equal(article.cover.url,'/api/v1/draft-images/private')
  article.title = '新标题'
  await ctx.saveEdit(draftPayload(article))
  assert.deepEqual(ctx.write.mock.calls[0].arguments,['proposals/1/review',{
    action:'edit',revision:2,images:proposal.images,publicPayload:{...proposal.publicPayload,title:'新标题'},
  }])
  const note = openDraft(await pendingDraft(ctx,'draft/1/2'))
  assert.equal(note.key,'pending:draft/1/2')
  await ctx.saveEdit(draftPayload(note))
  assert.deepEqual(ctx.write.mock.calls[1].arguments,['drafts/1/review',{
    action:'edit',revision:2,title:'两次尝试',body:'对比',
  }])
})

function workingCopy(){
  const url = 'data:image/png;base64,aGVsbG8='
  const n = schema.nodes
  const doc = n.doc.create(null,[
    n.paragraph.create(null,[schema.text('参考 ',[schema.marks.strong.create()]),
      n.reference.create({id:'item',version:3,title:'来源'})]),
    n.photo.create({url,caption:'正文配图'}),n.paragraph.create(),
  ])
  return {key:'new',title:'笔记',doc,cover:{url,caption:'封面'},items:[{id:'item',title:'来源'}]}
}

test('the private document round-trips marks, blank paragraphs, citations, cover and collection without duplicating uploads',()=>{
  const draft = workingCopy()
  const packed = snapshotDraft(draft)
  assert.deepEqual(packed.images,[draft.cover.url])
  assert.deepEqual(packed.snapshot.items,['item'])
  assert.doesNotMatch(JSON.stringify(packed.snapshot),/base64/)
  const restored = decodeDraft(packed)
  assert.equal(restored.cover.caption,'封面')
  assert.ok(restored.doc.eq(draft.doc))
  assert.deepEqual(snapshotDraft({...draft,...restored}),packed)
  packed.snapshot.cover = {id:'private-1',caption:''}
  assert.equal(decodeDraft(packed,true).cover.url,'/api/v1/draft-images/private-1')
  packed.snapshot.doc.content[1].attrs.upload = 9
  assert.throws(()=>decodeDraft(packed),/草稿图片不可用/)
})

test('autosave restores internal links parsed from a post but refuses unsafe destinations',()=>{
  const edit = openDraft({kind:'post',key:'post/1',title:'帖子',
    body:'[提问](/i/topic#q-1) [解答](/answers/a) [实践](/p/b)'})
  const copy = snapshotDraft(edit)
  assert.ok(decodeDraft(copy).doc.eq(edit.doc))
  copy.snapshot.doc.content[0].content[0].marks[0].attrs.href = 'javascript:alert(1)'
  assert.throws(()=>decodeDraft(copy),/无效链接/)
})

test('typing during an upload saves the latest revision without uploading unchanged images again',async ()=>{
  const changes = [], draft = workingCopy()
  let done
  const wait = new Promise(resolve=>{done=resolve})
  const storage = autosave(draft,'alice',()=>{},async (owner,key,change)=>{
    assert.equal(owner,'alice')
    assert.equal(key,'new')
    changes.push(change)
    await wait
    return {revision:String(changes.length)}
  })
  storage.schedule(true)
  draft.title = '补充'
  storage.schedule()
  assert.equal(changes.length,1)
  done()
  await storage.flush()
  assert.equal(changes.length,2)
  assert.equal(changes[1].snapshot.title,draft.title)
  assert.equal(changes[1].images,undefined)
  assert.equal(changes[1].revision,'1')
  await storage.discard()
  assert.deepEqual(changes[2],{snapshot:null,revision:'2'})
  assert.equal(draft.dirty,false)
  assert.equal(draft.revision,null)
})

test('failed sync preserves local changes and never retries as an unconditional write',async ()=>{
  const draft = {...workingCopy(),revision:'original'}
  const statuses = []
  let attempt = 0
  const storage = autosave(draft,'alice',(...args)=>statuses.push(args),async (_owner,_key,change)=>{
    assert.equal(change.revision,'original')
    if (!attempt++) throw new Error('conflict')
    return {revision:'saved'}
  })
  storage.schedule()
  await assert.rejects(storage.flush(),/conflict/)
  assert.equal(draft.dirty,true)
  assert.deepEqual(statuses.at(-1),['conflict',true])
  await storage.flush()
  assert.equal(draft.revision,'saved')
  assert.equal(draft.dirty,false)
})

test('editing preserves pending attachments until explicit removal and never grants approval',async t=>{
  const links=[{target:'post',purpose:'reading',version:2}], images=[{id:'pic',caption:'说明'}]
  const draft = {id:'1',status:'pending',action:'post',revision:3,links,images}
  const proposal = {id:'1',target:{action:'article'},revision:2,publicPayload:{links},images}
  const ctx = {
    signal:new AbortController().signal,write:t.mock.fn(),
    get:async path=>path==='proposals' ? {proposals:[proposal]} : {drafts:[draft]},
  }
  const text={title:'文字',body:'新版'}
  await pendingDraft(ctx,'draft/1/3')
  await ctx.saveEdit(text)
  await ctx.saveEdit({...text,images:[],links:[]})
  await pendingDraft(ctx,'proposal/1/2')
  await ctx.saveEdit({...text,images:[],links:[]})
  assert.deepEqual(ctx.write.mock.calls.map(c=>c.arguments[1]),[
    {action:'edit',revision:3,...text,images,links},
    {action:'edit',revision:3,...text,images:[],links:[]},
    {action:'edit',revision:2,publicPayload:{...text,links:[]},images:[]},
  ])
})

test('one request restores the collection in its original order and notices stale and withdrawn sources',async t=>{
  const ctx = {signal:new AbortController().signal,user:{id:'alice'},people:new Map(),toast:t.mock.fn()}
  const draft = workingCopy()
  draft.key = 'new'
  draft.items = [{id:'item',version:3},{id:'gone',version:1},{id:'second',version:2}]
  const packed = snapshotDraft(draft)
  const collected = [{id:'second',version:2,author:'a'},{id:'item',version:4,author:'b',authorName:'小舟'}]
  const request = t.mock.method(globalThis,'fetch',async()=>Response.json({...packed,collected,revision:'working'}))
  await restoreDraft(ctx,draft)
  assert.equal(request.mock.callCount(),1)
  assert.deepEqual(draft.items.map(p=>p.id),['item','second'])
  assert.equal(draft.items[0].author,'小舟')
  assert.equal(draft.items[0].updated,true)
  assert.deepEqual(snapshotDraft(draft).snapshot.itemVersions,[3,2])
  assert.equal(ctx.toast.mock.callCount(),1)
})
