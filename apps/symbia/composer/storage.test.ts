import { expect, test } from 'nsh/test'
import { createRichEditor } from 'nsh/base'
import { extensions } from './document'
import type { Context } from '../core'
import { loadComposer, type DraftContent } from './storage'
import { snapshotDraft, decodeDraft, pendingDraft } from './storage-data'

const data='data:image/webp;base64,WA=='
const draft:DraftContent={
  title:'编辑中',cover:{url:data,caption:'封面'},items:[],
  doc:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'段落'}]}]},
}
function context(api:(path:string,body?:any,options?:any)=>Promise<any>) {
  const user={id:crypto.randomUUID()}
  return {state:()=>({user}),url:(path:string)=>'https://example.org'+path,toast:()=>{},api} as unknown as Context
}
const open=(ctx:Context,path='/new')=>loadComposer(ctx,path,()=>{},async()=>true)
async function fails(operation:Promise<unknown>) {
  let failed=false
  try {await operation} catch {failed=true}
  expect(failed).toBe(true)
}

test('Working copies detach repeated uploads, preserve revisioned references and resolve private media',()=>{
  const copy=snapshotDraft({...draft,
    doc:{type:'doc',content:[
      {type:'photo',attrs:{url:data,caption:'图一'}},
      {type:'paragraph',content:[{type:'reference',attrs:{id:'article',title:'原帖',version:7}}]},
      {type:'photo',attrs:{id:'saved',url:'blob:old',caption:'图二'}},
    ]},
    items:[{id:'article',collectedVersion:7,version:9,author:'甲',title:'原帖',summary:'内容'}],
  })
  expect(copy.images).toEqual([data])
  expect(copy.snapshot.cover).toEqual({upload:0,caption:'封面'})
  expect(copy.snapshot.itemVersions).toEqual([7])
  const restored=decodeDraft(copy,id=>'blob:'+id)
  expect(restored.doc.content?.[2].attrs?.url).toBe('blob:saved')
  expect(restored.doc.content?.[1].content?.[0].attrs?.version).toBe(7)
  expect(JSON.stringify(copy.snapshot).includes('blob:')).toBe(false)
})

test('Edits to proposals stay private and removal of the final image is explicit',()=>{
  const source={id:'article',revision:2,status:'pending',target:{action:'article'},publicPayload:{title:'原标题',body:'原文'},
    privateReason:'不可公开',images:[{id:'img',caption:'图'}]}
  const pending=pendingDraft('proposal/article/2',{proposals:[source]})
  const payload=pending.edit({title:'标题',body:'正文',images:[]})
  expect(payload).toEqual({action:'edit',revision:2,publicPayload:{title:'标题',body:'正文'},images:[]})
})

test('Typing during a save sends a follow-up with the new revision, without resending uploads',async()=>{
  const calls:any[]=[]
  const ctx=context(async(_path,body)=>{
    if (!body) return null
    calls.push(body)
    if (calls.length===1) store.changed({...draft,title:'已修改'})
    return {revision:'rev'+calls.length}
  })
  const store=await open(ctx)
  store.changed(draft)
  await store.save()
  expect(calls.length).toBe(2)
  expect(calls[0].images).toEqual([data])
  expect(calls[1].revision).toBe('rev1')
  expect(calls[1].snapshot.title).toBe('已修改')
  expect(calls[1].images).toBe(undefined)
  expect(store.dirty()).toBe(false)
  store.dispose()
})

test('A conflicting new draft can only be saved as a separate copy',async()=>{
  let other=false
  const writes:string[]=[]
  const ctx=context(async(path,body)=>{
    if (!body) return other ? {...snapshotDraft({...draft,title:'另一个窗口'}),revision:'rev1'} : null
    writes.push(decodeURIComponent(path))
    if (!other) {
      other=true
      throw Object.assign(new Error('conflict'),{status:409})
    }
    return {revision:'rev2'}
  })
  const store=await open(ctx)
  store.changed(draft)
  await fails(store.save())
  expect(store.conflict()).toBe(true)
  await store.store(async()=>false)
  expect(writes.length).toBe(2)
  expect(writes[1].startsWith('/home/composer?slot=new:')).toBe(true)
  store.dispose()
})

test('A lost acknowledgement for a draft box move is confirmed at its destination',async()=>{
  let moved=''
  const ctx=context(async(path,body)=>{
    if (!body) return moved && decodeURIComponent(path).endsWith(moved) ? {...snapshotDraft(draft),revision:'rev2'} : null
    if (body.moveTo) {moved=body.moveTo;throw new TypeError('network')}
    return {revision:'rev1'}
  })
  const store=await open(ctx)
  store.changed(draft)
  await store.store(async()=>false)
  expect(moved.startsWith('new:')).toBe(true)
  expect(store.dirty()).toBe(false)
  store.dispose()
})

test('Title-only edits retain exact Markdown, version checks and idempotency keys across retries',async()=>{
  const keys:string[]=[]
  const body='# 原始标题\n\n内容   \n'
  const ctx=context(async(path,change,options)=>{
    if (path==='items/abc') return {item:{id:'abc',body,title:'题目',status:'published',author:ctx.state().user.id,version:6}}
    if (path==='items/abc/edit') {
      keys.push(options.key)
      expect(change.body).toBe(body)
      expect(change.expectedVersion).toBe(6)
      if (keys.length===1) throw new TypeError('lost reply')
      return {}
    }
    return change ? {revision:'rev1'} : null
  })
  const store=await open(ctx,'/edit/abc')
  const editor=createRichEditor({doc:store.initial.doc,extensions:extensions()})
  store.changed({...store.initial,doc:editor.doc,title:'新标题'})
  editor.dispose()
  await fails(store.submit())
  expect(await store.submit()).toBe('/read/abc')
  expect(keys.length).toBe(2)
  expect(!!keys[0] && keys[0]===keys[1]).toBe(true)
  store.dispose()
})

test('Deleted drafts and changed accounts cannot create replacement copies',async()=>{
  const ctx=context(async(_path,body)=>{expect(body).toBe(undefined);return null})
  await fails(open(ctx,'/new?revision=stale'))
  const store=await open(ctx)
  store.changed(draft)
  ctx.state().user.id='other'
  await fails(store.save())
  await store.discard()
  store.dispose()
})

test('Local edits survive a failed sync without bypassing a read authorization failure',async()=>{
  let denied=false
  const ctx=context(async(_path,body)=>{
    if (denied) throw Object.assign(new Error('denied'),{status:403})
    if (body) throw new TypeError('network')
    return null
  })
  const original=await open(ctx)
  original.changed(draft)
  await fails(original.save())
  original.dispose()
  denied=true
  await fails(open(ctx))
  denied=false
  const restored=await open(ctx)
  expect(restored.initial.title).toBe(draft.title)
  expect(restored.initial.cover?.url).toBe(data)
  await restored.discard()
  restored.dispose()
})

test('Bound edits wait for confirmation and never overwrite a newer revision implicitly',async()=>{
  let conflict=false
  const writes:any[]=[]
  const ctx=context(async(path,body)=>{
    if (path==='proposals') return {proposals:[{id:'q',target:{action:'answer'},revision:1,publicPayload:{body:'初稿'}}]}
    if (!body) return conflict ? {...snapshotDraft({...draft,title:'另一份'}),revision:'newer'} : null
    writes.push(body)
    if (!conflict) {conflict=true;throw Object.assign(new Error('conflict'),{status:409})}
    return {revision:'final'}
  })
  const store=await open(ctx,'/draft/proposal%2Fq%2F1')
  expect(store.fixedTitle).toBe(true)
  expect(store.textOnly).toBe(true)
  store.changed(store.initial)
  await fails(store.save())
  await fails(store.store(async()=>false))
  expect(writes.length).toBe(1)
  await store.store(async name=>name==='另一份')
  expect(writes[1].revision).toBe('newer')
  store.dispose()
})

test('Working copy reads cannot attach an obsolete private draft version',async()=>{
  const ctx=context(async()=>({drafts:[{id:'post',status:'pending',action:'post',revision:3}]}))
  await fails(open(ctx,'/draft/draft%2Fpost%2F2'))
})

test('An edited proposal saves in the pending queue, retaining only public metadata',async()=>{
  const calls:any[]=[]
  const ctx=context(async(path,body)=>{
    if (path==='proposals') return {proposals:[{id:'xp',target:{action:'practice'},revision:3,
      publicPayload:{title:'摘要',summary:'内容',topic:'烘焙'},privateReason:'敏感信息'}]}
    if (path==='proposals/xp/review') calls.push(body)
    return body ? {revision:'rev1'} : null
  })
  const store=await open(ctx,'/draft/proposal%2Fxp%2F3')
  store.changed({...store.initial,title:'校对结果'})
  expect(await store.submit()).toBe('/me/pending')
  expect(calls).toEqual([{action:'edit',revision:3,publicPayload:{title:'校对结果',summary:'内容',topic:'烘焙'}}])
  store.dispose()
})

test('A full draft box is retryable, not a stale revision conflict',async()=>{
  let full=true
  const ctx=context(async(_path,body)=>{
    if (!body) return null
    if (full) throw Object.assign(new Error('full'),{status:409,reason:'draft-full'})
    return {revision:'rev1'}
  })
  const store=await open(ctx,'/new/fresh')
  store.changed(draft)
  await fails(store.save())
  expect(store.conflict()).toBe(false)
  full=false
  await store.save()
  expect(store.dirty()).toBe(false)
  store.dispose()
})
