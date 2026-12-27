import type { Context } from '../core'
import { submission } from '../space/shared'
import { deserializePost } from './document'
import {
  collectedPost, content, decodeDraft, draftPayload, pendingDraft, sameCopy, snapshotDraft, withoutUploads, type DraftContent,
} from './storage-data'
import { large, recovery, sameImages, type Copy, type Packed } from './storage-recovery'

export { collectedPost, type DraftContent, type Collected } from './storage-data'
export type ComposerStore = Awaited<ReturnType<typeof loadComposer>>

type Change = {revision:string|null,snapshot:Packed['snapshot']|null,images?:string[],moveTo?:string}
type Notify = (text:string,error?:boolean)=>void
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const changedElsewhere = '账号、原稿或草稿版本已变化，当前修改仍保留在编辑器中。'

export async function loadComposer(
  ctx:Context,path:string,notify:Notify,chooseLocal:(localTitle:string,remoteTitle?:string)=>Promise<boolean>,
  signal:AbortSignal=new AbortController().signal,
) {
  const owner=ctx.state()?.user?.id
  function check() {
    signal.throwIfAborted()
    const user=ctx.state()?.user
    if (!owner || owner!==user?.id || user.banned) throw new Error('登录账号已变化，请返回并重新打开编辑器。')
  }
  check()
  const [base,query='']=path.split('?')
  const expected=new URLSearchParams(query).get('revision')
  const [,route,encoded='']=base.split('/')
  const id=decodeURIComponent(encoded)
  const mode:'new'|'post'|'pending'=route==='edit'?'post':route==='draft'?'pending':'new'
  const fresh=mode==='new' && id==='fresh'
  if ((mode==='new' && (route!=='new' || (id && !fresh && !uuid.test(id)))) ||
      (mode==='post' && !/^[A-Za-z0-9_-]{1,160}$/.test(id))) throw new Error('无效的编辑地址。')
  const backPath=expected || (mode==='new' && id) ? '/me/drafts' : mode==='pending' ? '/me/pending' : undefined
  async function get(url:string) {
    check()
    const result=await ctx.api(url,undefined,{signal})
    check()
    return result
  }
  let item:any,pending:ReturnType<typeof pendingDraft>|undefined
  if (mode==='post') {
    const detail=await get('items/'+encodeURIComponent(id))
    if (detail.item.author!==owner || detail.item.agent || detail.item.status!=='published')
      throw new Error('只能编辑自己发布的帖子。')
    item={...detail.item,links:detail.links || []}
  } else if (mode==='pending') {
    pending=pendingDraft(id,await get(id.startsWith('proposal/')?'proposals':'automations'))
    item=pending.item
  }
  // A reload of /new/fresh in one browser tab resumes only that tab's copy.
  const tabKey='symbia-fresh-draft:'+owner
  let tab:any,resume:string|undefined
  if (fresh) {
    try {
      tab=(globalThis as any).sessionStorage
      const saved=tab?.getItem(tabKey)
      if (saved?.startsWith('new:') && uuid.test(saved.slice(4))) resume=saved
    } catch {}
  }
  const slot=resume || (mode==='pending'?'pending:'+id:mode==='post'?'post:'+id+'/'+item.version:id?'new:'+id:'new')
  let journal=recovery(ctx.url('/'),owner,slot)
  const local=await journal.read()
  if (fresh && local?.slot==='new:fresh') local.slot='new:'+crypto.randomUUID()
  const target=fresh ? resume || local?.slot || 'new:'+crypto.randomUUID() : slot
  if (local && (local.slot!==target || (fresh && (!target.startsWith('new:') || !uuid.test(target.slice(4))))))
    throw new Error('本地草稿与当前页面不匹配。')
  async function request(key:string,change?:Change):Promise<any> {
    check()
    const response=await ctx.api('/home/composer?slot='+encodeURIComponent(key),change,{signal})
    check()
    return response
  }
  let remote:Copy|null|undefined
  try { remote=await request(target) }
  catch (err:any) {
    // No offline fallback for authorization failures or stale source revisions.
    if (!local || signal.aborted || (err.status && err.status<500 && err.status!==429)) throw err
  }
  const mediaMissing=local?.serverImages && remote?.revision!==local.revision
  if (local?.serverImages) {
    if (remote===undefined) throw new Error('无法核对附件对应的草稿版本，请联网重试。')
    if (remote && !mediaMissing) local.images=remote.images
  }
  let data:Copy|null|undefined=remote
  let conflict=false
  if (local && !sameCopy(local,remote)) {
    const mismatch=remote!==undefined && (remote?.revision ?? null)!==local.revision
    const title=mediaMissing ? (local.snapshot.title || '无标题')+'（大图版本已变，仅恢复本机文字）' : local.snapshot.title
    if (!mismatch || await chooseLocal(title,remote?.snapshot.title)) {
      if (mediaMissing) withoutUploads(local)
      data=local
      conflict=mismatch
    } else await journal.clear()
  } else if (local) await journal.clear()
  check()
  if (!data && (expected || (mode==='new' && id && !fresh)))
    throw new Error('这份草稿已删除或原稿已更新，请返回草稿箱。')
  const posts=new Map<string,any>((remote?.collected || []).map(p=>[p.id,p]))
  const collected=data?.snapshot.items || []
  // Local-only edits may include a new collection entry absent on the server.
  if (local && data===local) {
    for (const key of collected) {
      if (posts.has(key)) continue
      const cached=ctx.state().items?.find((p:any)=>p.id===key)
      const post=cached || (await get('items/'+encodeURIComponent(key)).catch(()=>null))?.item
      check()
      if (post?.id===key && !post.agent && post.author!=='symbia') posts.set(key,post)
    }
  }
  const items=collected.flatMap((key,index)=>{
    const post=posts.get(key)
    if (!post) return []
    const next=collectedPost(ctx,post)
    const version=data?.snapshot.itemVersions?.[index]
    if (version && Number.isSafeInteger(version) && version>0 && version<post.version) {
      next.collectedVersion=version
      next.updated=true
    }
    return [next]
  })
  if (items.length<collected.length) ctx.toast('收集箱中有帖子已不可见。')
  const blobs=new Map<string,string>()
  function release() {
    blobs.forEach(url=>URL.revokeObjectURL(url))
    blobs.clear()
  }
  function resolve(image:string) {
    if (mode!=='pending') return ctx.url('/api/v1/images/'+encodeURIComponent(image))
    const url=blobs.get(image)
    if (!url) throw new Error('待确认稿的图片已变化，请重新加载。')
    return url
  }
  try {
    if (pending) {
      for (const image of item.images) {
        const blob=await ctx.draftImage(image.id,signal)
        check()
        const url=URL.createObjectURL(blob)
        blobs.set(image.id,url)
        image.url=url
      }
    }
    const original=item ? deserializePost(item) : undefined
    const initial:DraftContent={items,title:item?.title || '',cover:original?.cover || null,
      doc:original?.doc || {type:'doc',content:[{type:'paragraph'}]},
      ...(data && decodeDraft(data,resolve)),
    }
    const restored=!!local && data===local
    let current=initial
    let key=target, revision=data?.revision || null, images=remote?.images || []
    let changed=restored, generation=0, timer:number|undefined, saving:Promise<void>|undefined
    let destination='', disposed=false, finished=false
    let protectedCopy:Promise<boolean>|undefined
    const post=submission(ctx,pending?.path || (mode==='post'?'items/'+encodeURIComponent(id)+'/edit':'items'))
    function status(text:string,error=false) {
      if (!disposed && !signal.aborted) notify(text,error)
    }
    if (restored) status(mediaMissing ? '已恢复本机文字，请重新插入大图。' : '已恢复本机修改，尚未同步',true)
    else if (data) status('已恢复草稿')
    if (expected && remote && expected!==remote.revision && !restored)
      ctx.toast('草稿已在其他页面更新，已打开最新版本。')

    function protect(packed:Packed) {
      protectedCopy=journal.write(key,{...packed,revision},!!revision && sameImages(images,packed.images))
        .then(()=>true,()=>false)
    }
    async function saveCopy(slot:string,change:Change,packed:Packed) {
      try { return await request(slot,change) }
      catch (err:any) {
        if (err.reason==='draft-full') throw err
        // Verify the exact copy after a lost acknowledgement. Never retry a
        // failed compare-and-swap without a revision from that same slot.
        if (err.status===409 || change.moveTo) {
          const stored=await request(change.moveTo || slot).catch(()=>null)
          if (sameCopy(packed,stored)) return stored
          if (err.status===409) {
            conflict=true
            throw new Error(changedElsewhere)
          }
        }
        throw err
      }
    }
    async function update() {
      try {
        while (changed && !disposed) {
          if (conflict) throw new Error(changedElsewhere)
          const version=generation
          const packed=snapshotDraft(current)
          status('正在保存…')
          const result=await saveCopy(key,{revision,snapshot:packed.snapshot,
            ...(!sameImages(images,packed.images) && {images:packed.images})},packed)
          revision=result.revision
          images=packed.images
          changed=version!==generation
          if (fresh && !resume) {
            resume=key
            try {tab?.setItem(tabKey,key)} catch {}
            const previous=journal
            journal=recovery(ctx.url('/'),owner,key)
            await previous.clear().catch(()=>{})
            changed=version!==generation
          }
          if (changed) protect(snapshotDraft(current))
          else await journal.clear().catch(()=>{})
        }
        status('草稿已保存')
      } catch (err:any) {
        const safe=await protectedCopy
        const message=err instanceof TypeError?'请检查网络后重试。':err.message || '草稿未保存。'
        status((safe?'已在本机保留，尚未同步。':'本机备份失败，请勿离开。')+message,true)
        throw err
      }
    }
    async function save() {
      clearTimeout(timer)
      check()
      while (!finished && (saving || changed)) {
        if (disposed) throw new Error('编辑器已关闭。')
        saving ??= update().finally(()=>{saving=undefined})
        await saving
      }
    }
    function schedule(value:DraftContent) {
      if (disposed || finished) return
      current=value
      changed=true
      generation++
      clearTimeout(timer)
      try {
        const packed=snapshotDraft(current)
        protect(packed)
        status('等待保存…')
        timer=setTimeout(()=>{ void save().catch(()=>{}) },
          !sameImages(packed.images,images) && large(packed.images) ? 0 : 650)
      } catch (err:any) {
        protectedCopy=undefined
        status(err.message || '未能保存草稿，请勿离开。',true)
      }
    }
    async function discard() {
      clearTimeout(timer)
      if (saving) await saving
      if (revision && !conflict) await request(key,{revision,snapshot:null})
      changed=false
      revision=null
      finished=true
      await journal.clear().catch(()=>{})
    }
    async function store(confirmReplace:(title:string)=>Promise<boolean>) {
      clearTimeout(timer)
      if (saving) await saving
      if (conflict && mode!=='new') {
        const latest:Copy|null=await request(key)
        if (!latest || !await confirmReplace(latest.snapshot.title))
          throw new Error('已保留本机修改，未替换服务器草稿。')
        revision=latest.revision
        images=latest.images
        conflict=false
        changed=true
        protect(snapshotDraft(current))
      }
      const separate=conflict && mode==='new'
      if (!separate) {
        if (!changed && (!revision || key!=='new')) schedule(current)
        await save()
      }
      if (separate || key==='new') {
        destination ||= 'new:'+crypto.randomUUID()
        const packed=snapshotDraft(current)
        const result=await saveCopy(separate ? destination : key,separate ?
          {...packed,revision:null} : {snapshot:packed.snapshot,revision,moveTo:destination},packed)
        key=destination
        revision=result.revision
        changed=conflict=false
        await journal.clear().catch(()=>{})
      }
      finished=true
    }
    async function submit() {
      const payload=draftPayload(current,original)
      const version=generation
      await save()
      check()
      if (finished || generation!==version) throw new Error('草稿有更新，请重新确认内容。')
      const result=await post(pending ? pending.edit(payload) : mode==='post' ?
        {...payload,expectedVersion:item.version} : payload)
      finished=true
      try { await discard() } catch { ctx.toast('内容已提交，但草稿有更新，已为你保留。') }
      return pending ? '/me/pending' : '/read/'+encodeURIComponent(mode==='post'?id:result.item.id)
    }
    function dispose() {
      disposed=true
      try {if (tab?.getItem(tabKey)===key) tab.removeItem(tabKey)} catch {}
      clearTimeout(timer)
      release()
    }
    return {mode,backPath,original:item,initial,fixedTitle:!!pending?.fixedTitle,textOnly:!!pending?.textOnly,
      changed:schedule,save,store,discard,submit,dispose,bodyLength:(draft:DraftContent)=>content(draft,original).body.length,
      dirty:()=>changed || !!saving,hasCopy:()=>changed || !!saving || !!revision,conflict:()=>conflict,
    }
  } catch (error) {release();throw error}
}
