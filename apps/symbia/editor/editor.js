import { editorAccount, submission } from './client.js'
import { renderCompose } from './compose.js'

const route = location.hash.slice(1)
const [,mode,encoded] = route.split('/')
const controller = new AbortController()
const {signal} = controller
const root = document.getElementById('view')
const notice = document.getElementById('toast')
let timeout
function el(tag,text,className) {
  const element = document.createElement(tag)
  if (text != null) element.textContent = text
  if (className) element.className = className
  if (tag === 'select' && typeof HTMLSelectedContentElement !== 'undefined') {
    const button = document.createElement('button')
    button.append(document.createElement('selectedcontent'))
    element.append(button)
  }
  return element
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg')
  const use = document.createElementNS(svg.namespaceURI,'use')
  use.setAttribute('href','#'+name)
  svg.setAttribute('aria-hidden','true')
  svg.append(use)
  return svg
}
function toast(text) {
  clearTimeout(timeout)
  notice.textContent = text
  timeout = setTimeout(()=>{notice.textContent=''},3000)
}
let beforeLeave
async function leave(path) {
  if (beforeLeave && !await beforeLeave()) return
  if (signal.aborted) return
  controller.abort()
  if (window.parent !== window) window.parent.postMessage({symbia:path},location.origin)
  else if (window.nsh) window.nsh.postMessage(path)
  else location.assign('/#' + (path === 'back' ? '/' : path))
}
const back = ()=>leave(mode==='draft'?'/me/pending':'back')
async function start() {
  const id = decodeURIComponent(encoded || '')
  const account = await editorAccount(new URLSearchParams(location.search).get('owner'),signal)
  const create = submission((payload,key)=>account.write('items',payload,key))
  let destination, editing
  const ctx = {
    ...account, signal, el, icon, back, toast,
    async publish(payload) {
      const {item} = await create(payload)
      destination = '/read/'+encodeURIComponent(item.id)
    },
    // Unmounting a WebView cancels in-flight requests. Wait for the editor
    // to finish clearing the matching draft revision before navigating.
    afterSubmit:()=>{ beforeLeave = null; leave(destination) },
  }
  if (mode==='edit') {
    const {item,links} = await account.detail(id)
    if (item.author !== account.user.id || item.agent || item.status!=='published') throw new Error('只能编辑自己发布的帖子。')
    editing = {...item,links:links || [],key:id+'/'+item.version,kind:'post'}
    const update = submission((body,key)=>account.write('items/'+encoded+'/edit',body,key))
    ctx.saveEdit = async payload=>{
      await update({...payload,expectedVersion:item.version})
      destination = '/read/'+encoded
    }
  } else if (mode==='draft') {
    const {pendingDraft} = await import('./pending.js')
    editing = await pendingDraft(ctx,id)
    destination = '/me/pending'
  } else if (mode!=='new') throw new Error('未知编辑方式。')
  signal.throwIfAborted()
  await renderCompose(root,ctx,editing)
  beforeLeave = ctx.beforeLeave
}
document.addEventListener('click',e=>{
  const href = e.target.closest('a')?.getAttribute('href')
  if (!href?.startsWith('#/')) return
  e.preventDefault()
  leave(href.slice(1))
})
start().catch(error=>{
  if (signal.aborted) return
  const backButton = el('button','返回','primary')
  backButton.onclick = back
  const box = el('section',null,'page-status')
  box.append(el('p',error.message || '编辑器加载失败'),backButton)
  root.replaceChildren(box)
})
