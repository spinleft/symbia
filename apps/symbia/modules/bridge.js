// The editor needs the site's HttpOnly browser session. The native hosts use
// WebView, while NSH Web declares the editor and its bounds through Head.
let frame
function sync() {
  if (document.querySelector('meta[name="symbia-login"]')?.content === 'github') {
    location.assign('/api/v1/auth/github')
    return
  }
  const meta = document.querySelector('meta[name="symbia-editor"]')
  if (!meta) {
    frame?.remove()
    frame = undefined
    return
  }
  const {src,top,menu} = JSON.parse(meta.content)
  const url = new URL(src, location.origin)
  if (url.origin !== location.origin || url.pathname !== '/editor/index.html') return
  if (!frame) {
    frame = document.createElement('iframe')
    frame.title = '帖子编辑器'
    frame.style.cssText = 'position:fixed;left:0;width:100%;border:0;z-index:1;background:#f8f8fe'
    document.body.append(frame)
  }
  if (frame.src !== url.href) frame.src = url.href
  frame.style.top = top+'px'
  frame.style.height = 'calc(100% - '+top+'px)'
  frame.style.visibility = menu ? 'hidden' : 'visible'
}
new MutationObserver(sync).observe(document.head,{subtree:true,childList:true,attributes:true,attributeFilter:['content']})
sync()
window.addEventListener('message',event=>{
  if (!frame || event.source !== frame.contentWindow || event.origin !== location.origin) return
  const path = event.data?.symbia
  if (path === 'back') location.replace('#/back')
  else if (typeof path === 'string' && /^\/(?!\/)/.test(path)) location.replace('#'+path)
})
