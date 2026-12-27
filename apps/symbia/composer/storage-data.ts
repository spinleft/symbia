import type { RichNodeJSON } from 'nsh/base'
import type { Context } from '../core'
import { cover, excerpt } from '../space/posts'
import { person } from '../space/shared'
import { deserializePost, fromDraft, plainText, photoCount, referenceChanges, serializePost, toDraft, type Photo } from './document'
import { sameImages, type Copy, type Packed, type StoredPhoto } from './storage-recovery'

export type Collected = {
  id:string, title:string, version:number, author:string, authorId?:string,
  summary:string, cover?:string, collectedVersion?:number, updated?:boolean,
}
export type DraftContent = {title:string,doc:RichNodeJSON,cover:Photo|null,items:Collected[]}
export type Original = ReturnType<typeof deserializePost>

export function collectedPost(ctx:Context,item:any):Collected {
  return {
    id:item.id, title:item.title, version:item.version, authorId:item.author,
    author:item.authorName || person(ctx,item.author).name,
    summary:excerpt(item), cover:cover(ctx,item),
  }
}

// The document stays compact. Repeated photo nodes share a single upload.
export function snapshotDraft(draft:DraftContent):Packed {
  const images:string[]=[]
  function photo({id,url,caption}:Photo):StoredPhoto {
    if (id) return {id,caption}
    if (!url || !/^data:image\/(png|jpeg|webp);base64,/.test(url)) throw new Error('图片尚未准备好，请重新插入。')
    let upload=images.indexOf(url)
    if (upload<0) upload=images.push(url)-1
    return {upload,caption}
  }
  function detach(node:RichNodeJSON) {
    if (node.type==='photo') node.attrs=photo(node.attrs as Photo)
    node.content?.forEach(detach)
  }
  const doc=toDraft(draft.doc)
  detach(doc)
  const snapshot={
    doc,title:draft.title,cover:draft.cover && photo(draft.cover),
    items:draft.items.map(item=>item.id),itemVersions:draft.items.map(item=>item.collectedVersion || item.version),
  }
  return {snapshot,images}
}

export function decodeDraft({snapshot,images}:Packed,resolve:(id:string)=>string) {
  function photo({id,upload,caption}:StoredPhoto):Photo {
    const url=id && typeof id==='string' ? resolve(id) : images[upload ?? -1]
    if (!url || typeof caption!=='string' || (!id && !/^data:image\/(png|jpeg|webp);base64,/.test(url)))
      throw new Error('草稿图片不可用，请重新加载。')
    return {url,caption,id:id || null}
  }
  function restore(node:RichNodeJSON) {
    if (node.type==='photo') node.attrs=photo(node.attrs as StoredPhoto)
    node.content?.forEach(restore)
  }
  const doc=fromDraft(snapshot.doc)
  restore(doc)
  return {doc,title:snapshot.title,cover:snapshot.cover && photo(snapshot.cover)}
}

// When an oversized attachment only existed on a superseded server revision,
// keep recoverable text and existing source images after explicit confirmation.
export function withoutUploads(copy:Packed) {
  function clean(node:RichNodeJSON) {
    if (!node.content) return
    node.content=node.content.filter(child=>child.type!=='photo' || child.attrs?.id)
    node.content.forEach(clean)
  }
  clean(copy.snapshot.doc)
  if (!copy.snapshot.doc.content?.length) copy.snapshot.doc.content=[{type:'paragraph'}]
  if (!copy.snapshot.cover?.id) copy.snapshot.cover=null
  copy.images=[]
}

// PostgreSQL jsonb sorts object keys. Preserve array order and compare all fields.
function equal(a:any,b:any):boolean {
  if (a===b) return true
  if (!a || !b || typeof a!=='object' || typeof b!=='object' || Array.isArray(a)!==Array.isArray(b)) return false
  const keys=Object.keys(a)
  return keys.length===Object.keys(b).length && keys.every(k=>Object.hasOwn(b,k) && equal(a[k],b[k]))
}

export function sameCopy(a:Packed,b?:Copy|null) {
  return !!b && sameImages(a.images,b.images) && equal(a.snapshot,b.snapshot)
}

// A title-only change must not reformat existing Markdown or detach a legacy cover.
export function content({doc,cover}:DraftContent,original?:Original) {
  if (original && equal(cover,original.cover) && equal(doc,original.doc)) return original
  return serializePost(doc,cover,original?.legacy)
}

export function draftPayload(draft:DraftContent,original?:Original) {
  const {body,images}=content(draft,original)
  const links=referenceChanges(draft.doc,original)
  const title=draft.title.trim()
  if(!photoCount(draft.doc) && !plainText(draft.doc).trim()) throw Error('请填写正文或插入图片。')
  if (!title || title.length>180 || !body.trim() || body.length>12000)
    throw new Error('请检查标题、正文及字数限制。')
  return {title,body,...(links && {links}),images:images.map(({id,url,caption})=>
    id ? {id,caption} : {data:url.split(',')[1],caption:caption.trim()})}
}

export function pendingDraft(key:string,result:any) {
  const match=/^(proposal|draft)\/([A-Za-z0-9_-]{1,160})\/([1-9]\d*)$/.exec(key)
  if (!match) throw new Error('无效的草稿地址。')
  const [,kind,id,version]=match
  const proposal=kind==='proposal'
  const source=(proposal ? result.proposals : result.drafts).find((row:any)=>
    row.id===id && String(row.revision)===version && (row.status==='pending' || (proposal && !row.status)))
  if (!source) throw new Error('这份草稿已更新或已处理，请返回待确认列表。')
  const payload=proposal ? source.publicPayload : source
  const action=proposal ? source.target.action : source.action
  const article=action===(proposal ? 'article' : 'post')
  const practice=action==='practice'
  return {
    item:{
      title:payload.title || source.targetTitle || (action==='answer' ? '回答草稿' : '反馈草稿'),
      body:payload.body || payload.summary || '',links:payload.links || [],
      images:(source.images || []).map((image:any)=>({...image,private:true})),
    },
    path:(proposal?'proposals/':'drafts/')+id+'/review',
    textOnly:!article,
    fixedTitle:action==='answer' || action==='feedback',
    // Approval stays in the review screen. Never copy the source's private fields.
    edit({title,body,images,links}:ReturnType<typeof draftPayload>) {
      const change:any={action:'edit',revision:source.revision}
      if (!article && images.length) throw new Error('此类草稿仅支持文字。')
      if (article && (source.images?.length || images.length)) change.images=images
      if ((practice || (!proposal && !article)) && (title.length>140 || body.length>2000))
        throw new Error('经验标题最多 140 字，正文最多 2000 字。')
      if (!proposal) {
        if (article && (links || source.links?.length)) change.links=links ?? source.links
        return {...change,title,body}
      }
      const publicPayload={...payload}
      if (article && links) publicPayload.links=links
      if (article || practice) publicPayload.title=title
      if (practice) publicPayload.summary=body
      else publicPayload.body=body
      return {...change,publicPayload}
    },
  }
}
