import {schema} from './writer-rich.js'
import {linkTarget} from './post-body.js'
import {asPost,imageSource} from './client.js'

// Keep the exact rich document, including blank lines and reference versions.
// Detach private uploads so a keystroke doesn't resend several megabytes.
export function snapshotDraft(draft) {
  const images = []
  function photo({id,caption,url}) {
    if (id) return {id,caption}
    let upload = images.indexOf(url)
    if (upload < 0) upload = images.push(url) - 1
    return {upload,caption}
  }
  function detach(node) {
    if (node.type === 'photo') node.attrs = photo(node.attrs)
    node.content?.forEach(detach)
  }
  const doc = draft.doc.toJSON()
  detach(doc)
  const snapshot = {doc,title:draft.title,cover:draft.cover && photo(draft.cover),
    items:draft.items.map(p => p.id),itemVersions:draft.items.map(p => p.collectedVersion || p.version)}
  return {snapshot,images}
}

export function decodeDraft({snapshot,images},pending = false) {
  function photo({id,caption,upload}) {
    const url = id ? imageSource({id,private:pending}) : images[upload]
    if (typeof caption !== 'string' || (id ? typeof id !== 'string' :
      typeof url !== 'string' || !/^data:image\/(png|jpeg|webp);base64,/.test(url))) throw new Error('草稿图片不可用')
    return {url,caption,id:id || null}
  }
  function restore(node) {
    if (node.type === 'photo') node.attrs = photo(node.attrs)
    if (node.type === 'reference' && (typeof node.attrs.id !== 'string' || typeof node.attrs.title !== 'string'))
      throw new Error('引用内容不可用')
    for (const mark of node.marks || []) {
      if (mark.type === 'link' && !linkTarget(mark.attrs?.href)?.href)
        throw new Error('草稿中有无效链接')
    }
    node.content?.forEach(restore)
  }
  const json = structuredClone(snapshot.doc)
  restore(json)
  const doc = schema.nodeFromJSON(json)
  doc.check()
  return {doc,title:snapshot.title,cover:snapshot.cover ? photo(snapshot.cover) : null}
}

async function request(owner,slot,change,signal) {
  const body = change && JSON.stringify(change)
  const result = await fetch('/home/composer?' + new URLSearchParams({slot}),{
    method:body ? 'POST' : 'GET',credentials:'same-origin',cache:'no-store',
    signal,body,keepalive:!!body && body.length < 15000,
    headers:{'Content-Type':'application/json','X-Symbia-Account':owner},
  })
  if (result.status === 409) throw new Error('草稿已在其他页面更新，请复制当前修改后刷新')
  if (!result.ok) throw new Error(body ? '未能同步草稿，请重试' : '无法读取草稿，请重试')
  return result.json()
}

export async function restoreDraft(ctx,draft) {
  ctx.signal.throwIfAborted()
  const data = await request(ctx.user.id,draft.key,undefined,ctx.signal)
  if (!data) return
  const restored = decodeDraft(data,draft.key.startsWith('pending:'))
  if (draft.original && restored.cover?.url === draft.original.cover?.url && restored.cover?.caption === draft.original.cover?.caption)
    restored.cover = draft.original.cover
  const lookup = new Map((data.collected || []).map(item => [item.id,{
    ...asPost(item,ctx.people),author:item.authorName || item.author,
  }]))
  const items = data.snapshot.items.map((id,index) => {
    const item = lookup.get(id)
    const version = data.snapshot.itemVersions?.[index]
    if (item && Number.isSafeInteger(version) && version > 0 && version < item.version) {
      item.updated = true
      item.collectedVersion = version
    }
    return item
  }).filter(Boolean)
  ctx.signal.throwIfAborted()
  if (items.length < data.snapshot.items.length) ctx.toast('收集箱中有帖子已不可见')
  Object.assign(draft,restored,{items,revision:data.revision,images:data.images})
}

export function autosave(draft,owner,notify,send = request) {
  let timer
  const update = async () => {
    while (draft.dirty) {
      const {snapshot,images} = snapshotDraft(draft)
      const changed = images.length !== draft.images?.length || images.some((url,i) => draft.images[i] !== url)
      draft.dirty = false
      notify('正在保存…')
      try {
        const result = await send(owner,draft.key,{revision:draft.revision,snapshot,...(changed && {images})})
        draft.revision = result.revision
        draft.images = images
      } catch (error) {
        draft.dirty = true
        notify(error.message || '草稿未保存',true)
        throw error
      }
    }
    notify('草稿已保存')
  }
  function flush() {
    clearTimeout(timer)
    if (draft.saving) return draft.saving
    if (!draft.dirty) return Promise.resolve()
    draft.saving = update().finally(() => { draft.saving = null })
    return draft.saving
  }
  function schedule(immediate = false) {
    draft.dirty = true
    clearTimeout(timer)
    notify('等待保存…')
    if (immediate) flush().catch(() => {})
    else timer = setTimeout(() => flush().catch(() => {}),750)
  }
  async function discard() {
    clearTimeout(timer)
    if (draft.saving) await draft.saving
    if (draft.revision) await send(owner,draft.key,{revision:draft.revision,snapshot:null})
    draft.revision = null
    draft.dirty = false
    draft.images = []
  }
  return {schedule,flush,discard}
}
