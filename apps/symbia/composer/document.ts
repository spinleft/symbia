import {
  StarterKit, RichEditorPlugin, defineExtension, starterSchema,
  type RichExtensionConfig, type RichMarkJSON as Mark, type RichNodeJSON as Node,
} from 'nsh/base'
import {attachmentUrl} from '../core'

export type Photo = {id?:string|null, url:string, caption:string}
type View = ReturnType<NonNullable<RichExtensionConfig['addNodeView']>>
type ReadingLink = {target:string, version:number, purpose:string, note?:string}
type Original = {id?:string, doc:Node, links?:ReadingLink[]}

const postId = /^[A-Za-z0-9_-]{1,160}$/
const postURL = /^\/i\/([A-Za-z0-9_-]{1,160})$/

export function validHref(input:string):boolean {
  if (typeof input!=='string' || !/^https?:\/\/[^\s\\\x00-\x1f\x7f]+$/i.test(input)) return false
  try { return !!new URL(input).hostname } catch { return false }
}

function allowedLink(value:unknown) {
  return typeof value==='string' && (validHref(value) ||
    /^\/i\/[A-Za-z0-9_-]{1,160}#[qce]-[A-Za-z0-9_-]{1,160}$/.test(value) ||
    /^\/(?:p|answers)\/[A-Za-z0-9_-]{1,160}$/.test(value))
}

// Only drop unsupported link marks. Keep the text, inline style, managed
// atoms and internal targets. Pasted post URLs have no revision evidence.
export function cleanPasted(node:Node):Node {
  const marks=node.marks?.filter(m=>m.type!=='link' || allowedLink(m.attrs?.href))
  const style=marks?.length ? {marks} : {}
  if (node.type==='text' && node.text?.trim()) {
    const link=node.marks?.find(m=>m.type==='link')
    const id=postURL.exec(String(link?.attrs?.href || ''))?.[1]
    if (id) return {type:'reference',attrs:{id,title:node.text,version:null},...style}
  }
  return {...node,marks,content:node.content?.map(cleanPasted)}
}

// Photos are managed attachments. Never load arbitrary HTML image URLs or
// copy a private image's URL into the HTML representation on the clipboard.
export function extensions(views:{photo?:View, reference?:View}={}) {
  const {photo,reference} = views
  return [
    StarterKit.configure({image:false, underline:false, highlight:false, textStyle:false,
      subscript:false, superscript:false, textAlign:false, typography:false}),
    defineExtension({
      name:'photo',
      node:{group:'block', atom:true, draggable:true, renderText:'{caption}',
        attrs:{url:{default:''},caption:{default:''},id:{default:null}}},
      ...(photo && {addNodeView:()=>photo}),
    }),
    defineExtension({
      name:'reference',
      node:{group:'inline', inline:true, atom:true, selectable:true, renderText:'{title}',
        attrs:{id:{default:''},title:{default:''},version:{default:null}}},
      ...(reference && {addNodeView:()=>reference}),
    }),
    defineExtension({
      name:'symbiaClipboard',
      addProseMirrorPlugins:()=>[new RichEditorPlugin('symbiaPaste').transformPasted(
        slice=>({...slice,content:slice.content?.map(cleanPasted)}))],
    }),
  ]
}

function walk(node:Node,visit:(n:Node)=>void) {
  visit(node)
  for (const child of node.content || []) walk(child,visit)
}

export function photoCount(doc:Node) {
  let count=0
  walk(doc,node=>{if (node.type==='photo') count++})
  return count
}

export function plainText(doc:Node):string {
  if (doc.type==='text') return doc.text || ''
  if (doc.type==='reference') return String(doc.attrs?.title || '')
  if (doc.type==='hardBreak') return '\n'
  return (doc.content || []).map(plainText).join(
    ['heading','paragraph','codeBlock'].includes(doc.type) ? '' : '\n')
}

function refAttrs(node:Node) {
  const {id,title,version} = node.attrs || {}
  if (typeof id!=='string' || !postId.test(id) || typeof title!=='string' || !title.trim() ||
      (version!=null && (typeof version!=='number' || !Number.isSafeInteger(version) || version<1)))
    throw new Error('引用内容不可用，请重新插入帖子。')
  return {id,title,version:version ?? null}
}

function references(doc?:Node) {
  const result=new Map<string,number>()
  if (doc) walk(doc,node=>{
    if (node.type!=='reference') return
    const {id,version}=refAttrs(node)
    // A link without an explicit revision doesn't establish new evidence.
    if (version===null) return
    if (result.has(id) && result.get(id)!==version)
      throw new Error('同一篇帖子引用的版本不一致，请重新插入最新版本。')
    result.set(id,version)
  })
  return result
}

export function referenceChanges(doc:Node,original?:Original|null):ReadingLink[]|undefined {
  const next=references(doc), before=references(original?.doc)
  if (original?.id && next.has(original.id)) throw new Error('不能引用当前正在编辑的帖子，请移除这条引用。')
  if (next.size===before.size && [...next].every(([id,v])=>before.get(id)===v)) return
  const links:ReadingLink[]=[]
  // Preserve independent evidence, notes and reading links created outside the editor.
  for (const {target,version,purpose,note} of original?.links || []) {
    const link={target,version,purpose,...(note && {note})}
    if (purpose==='reading') {
      if (before.has(target) && !next.has(target)) continue
      link.version=next.get(target) ?? version
      next.delete(target)
    }
    links.push(link)
  }
  for (const [target,version] of next) links.push({target,version,purpose:'reading'})
  if (links.length>32) throw new Error('每篇帖子最多保留 32 条引用，请减少引用后再试。')
  return links
}

// The working-copy API stores the same JSON on all platforms. Translate
// the protocol names at this boundary, including pre-migration snapshots.
const savedNames=new Map(Object.entries({
  hard_break:'hardBreak', horizontal_rule:'horizontalRule', code_block:'codeBlock',
  bullet_list:'bulletList', ordered_list:'orderedList', list_item:'listItem',
  em:'italic',strong:'bold',
}))
const nativeNames=new Map([...savedNames].map(([saved,native])=>[native,saved]))

function draftNode(node:Node,loading:boolean):Node {
  const names=loading ? savedNames : nativeNames
  const type=names.get(node.type) || node.type
  const out:Node={type}
  const attrs=node.attrs || {}
  if (type==='reference') out.attrs=refAttrs(node)
  else if (type==='photo') out.attrs={...attrs}
  else if (type==='orderedList') out.attrs={start:attrs.order ?? attrs.start ?? 1}
  else if (type==='ordered_list') out.attrs={order:attrs.start ?? 1,tight:true}
  else if (type==='bullet_list') out.attrs={tight:true}
  else if (type==='heading') out.attrs={level:attrs.level}
  else if (type==='codeBlock') out.attrs={language:attrs.params || attrs.language || null}
  else if (type==='code_block') out.attrs={params:attrs.language || ''}
  else if (type==='taskItem') out.attrs={checked:!!attrs.checked}
  else if (type==='text') out.text=node.text
  else if (!['doc','paragraph','blockquote','hardBreak','hard_break','horizontalRule',
    'horizontal_rule','bulletList','listItem','list_item','taskList'].includes(type))
    throw new Error('草稿包含无法识别的内容，请检查后再试。')
  if (node.marks?.length) out.marks=node.marks.map(mark=>{
    if (mark.type==='link' && !allowedLink(mark.attrs?.href)) throw new Error('草稿中有无效链接。')
    return {...mark,type:names.get(mark.type) || mark.type}
  })
  if (node.content?.length) out.content=node.content.map(n=>draftNode(n,loading))
  return out
}

export function fromDraft(doc:Node):Node {
  if (doc?.type!=='doc') throw new Error('草稿内容不可用。')
  return draftNode(doc,true)
}

export function toDraft(doc:Node):Node {
  return draftNode(doc,false)
}

// Restore only standalone attachment markers from the same revision. Fences,
// link destinations and escaped markers are already distinguished by NSH.
function inline(node:Node,versions:Map<string,number>):Node[] {
  const link=node.marks?.find(m=>m.type==='link')
  const id=postURL.exec(String(link?.attrs?.href || ''))?.[1]
  const marks=node.marks?.filter(m=>m.type!=='link' || allowedLink(m.attrs?.href))
  const style=marks?.length ? {marks} : {}
  if (node.type==='image') {
    const text=String(node.attrs?.alt || '')
    return text ? [{type:'text',text,...style}] : []
  }
  if (node.type!=='text' || !node.text) return [node]
  if (id) return [{type:'reference',attrs:{id,title:node.text,version:versions.get(id) ?? null},...style}]
  return node.text.split('\n').flatMap((text,i)=>[
    ...(i ? [{type:'hardBreak'}] : []),
    ...(text ? [{type:'text',text,...style}] : []),
  ])
}

function asPhoto(image:any):Photo {
  const path=image.private ? '/api/v1/draft-images/' : '/api/v1/images/'
  return {id:image.id || null,caption:image.caption || '',
    url:image.url || (image.id ? attachmentUrl(path+encodeURIComponent(image.id)) : '')}
}

export function deserializePost(item:{id?:string,body?:string,images?:any[],links?:ReadingLink[]}) {
  const {id,body='',links=[]}=item
  const versions=new Map(links.filter(l=>l.purpose==='reading').map(l=>[l.target,l.version]))
  const images=(item.images || []).map(asPhoto)
  const source=body.replace(/\r\n?/g,'\n')
  const layout=/(?:^|\n\n)\[symbia-cover\]: attachment:([01])[ \t]*\n?$/.exec(source)
  const cover=layout?.[1]==='0' ? null : images[0] || null
  const unplaced=new Set(layout ? images.filter(image=>image!==cover) : [])
  const photo=(attrs:Photo):Node=>({type:'photo',attrs})
  const blocks:Node[]=layout ? [] : images.map(photo)
  const schema=starterSchema()
  let parsed:Node
  try { parsed=schema.parseMarkdown(layout ? source.slice(0,layout.index) : source) }
  finally { schema.dispose() }

  // A paragraph inside a quote or a list can contain exactly the same photo
  // markers as one at the top level. Split it in place, preserving its parent.
  function clean(block:Node):Node[] {
    if (block.type==='codeBlock') return [block]
    if (block.type!=='paragraph' && block.type!=='heading') {
      if (!block.content) return [block]
      const content=block.content.flatMap(clean)
      if (['listItem','taskItem'].includes(block.type) && content[0]?.type!=='paragraph')
        content.unshift({type:'paragraph'})
      if (block.type==='blockquote' && !content.length) content.push({type:'paragraph'})
      return [{...block,content}]
    }
    const {textAlign,...attrs}=block.attrs || {}
    const nodes=(block.content || []).flatMap(c=>c.type==='image' ? [c] : inline(c,versions))
    const parts:Node[]=[]
    let start=0
    const flush=(end:number)=>{
      if (end<=start) return
      const content=nodes.slice(start,end).flatMap(c=>c.type==='image' ? inline(c,versions) : [c])
      if (content.length) parts.push({type:block.type,...(Object.keys(attrs).length ? {attrs} : {}),content})
    }
    for (const [i,node] of nodes.entries()) {
      if (node.type!=='image') continue
      const match=/^attachment:([1-9]\d*)$/.exec(String(node.attrs?.src || ''))
      if (!match) continue
      const index=Number(match[1])
      const image=layout && index!==Number(layout[1]) && images[index-1]
      if (block.type!=='paragraph' || node.marks?.length ||
          (i && nodes[i-1].type!=='hardBreak') ||
          (nodes[i+1] && nodes[i+1].type!=='hardBreak')) {
        if (image) throw new Error('正文图片需要独占一行，无法安全打开这篇帖子。原图已保留。')
        continue
      }
      flush(i-1)
      if (image) {unplaced.delete(image);parts.push(photo(image))}
      start=i+2
    }
    flush(nodes.length)
    if (!nodes.length) parts.push({type:block.type,...(Object.keys(attrs).length ? {attrs} : {})})
    return parts
  }

  for (const block of parsed.content || []) blocks.push(...clean(block))
  // A source from another client may contain an attachment without a marker.
  // Neither discard it on the next save nor silently expose a hidden photo.
  if (unplaced.size) throw new Error('正文中有图片缺少对应位置，无法安全打开这篇帖子。原图已保留。')
  if (!blocks.length || blocks.at(-1)?.type==='photo') blocks.push({type:'paragraph'})
  return {id,body,images,links,doc:{type:'doc',content:blocks} as Node,cover,legacy:!layout}
}

// NSH's Markdown exporter skips custom atoms. Project them to standard
// nodes first so the native serializer still handles escaping and nesting.
export function serializePost(doc:Node,cover:Photo|null=null,legacy=false) {
  const blocks=doc.content || []
  let first=0
  const images:Photo[]=[]
  if (legacy && cover && blocks[0]?.type==='photo' && blocks[0].attrs?.url===cover.url) {
    while (blocks[first]?.type==='photo') first++
    if (first!==photoCount(doc) || !plainText(doc).trim()) first=0
  }
  if (first) {
    for (const node of blocks.slice(0,first)) images.push(node.attrs as Photo)
  } else if (cover) images.push(cover)
  function project(node:Node):Node {
    if (node.type==='photo') {
      const index=images.push(node.attrs as Photo)
      return {type:'paragraph',content:[{type:'image',attrs:{src:'attachment:'+index,alt:''}}]}
    }
    if (node.type==='reference') {
      const {id,title}=refAttrs(node)
      const marks:Mark[]=[{type:'link',attrs:{href:'/i/'+id}},
        ...(node.marks || []).filter(m=>m.type!=='link')]
      return {type:'text',text:title,marks}
    }
    if (node.type==='image') throw new Error('请使用插图工具添加图片。')
    if (node.marks?.some(m=>m.type==='link' && !allowedLink(m.attrs?.href)))
      throw new Error('正文中有无效链接，请修改后再发布。')
    if (!node.content) return node
    // The list schema needs a leading paragraph. When a photo comes first,
    // its Markdown paragraph assumes that role, avoiding an empty list item.
    const content=node.content
    const firstPhoto=['listItem','taskItem'].includes(node.type) && content[0]?.type==='paragraph' &&
      !content[0].content?.length && content[1]?.type==='photo'
    return {...node,content:(firstPhoto ? content.slice(1) : content).map(project)}
  }
  const content=blocks.slice(first).map(project)
  const schema=starterSchema()
  let body:string
  try { body=schema.serialize({type:'doc',content},'markdown').trim() }
  finally { schema.dispose() }
  if (images.length && !first) body+='\n\n[symbia-cover]: attachment:'+(cover ? '1' : '0')
  return {body:body.trim(),images}
}
