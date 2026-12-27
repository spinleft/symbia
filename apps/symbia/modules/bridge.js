// Keep the return address in this tab, never in the provider URL. Only the
// shell can interpret it, after checking the session and allow-listing views.
const pendingLogin = 'symbia.github.return'
let redirecting = false
try {
  const entry = sessionStorage.getItem(pendingLogin)
  sessionStorage.removeItem(pendingLogin)
  const pending = entry && JSON.parse(entry)
  const error = new URLSearchParams(location.search).has('authError')
  const first = location.hash==='#/onboarding'
  if (pending && location.pathname==='/' && (!location.search || error) && (!location.hash || first)
      && pending.time<=Date.now() && Date.now()-pending.time<600000 && typeof pending.next==='string'
      && pending.next.length<=900 && /^\/(?!\/)/.test(pending.next)) {
    const page = error ? '/login?' : first ? '/onboarding?' : '/login?resume=1&'
    history.replaceState(history.state,'','/'+location.search+'#'+page+'next='+encodeURIComponent(pending.next))
  }
} catch { /* Storage blocked or stale. The server still provides a safe landing page. */ }
function sync() {
  const login = document.querySelector('meta[name="symbia-login"]')?.content
  if (login && !redirecting) {
    const {provider,next} = JSON.parse(login)
    if (provider!=='github') return
    redirecting = true
    try {sessionStorage.setItem(pendingLogin,JSON.stringify({time:Date.now(),next}))} catch {}
    location.replace('/api/v1/auth/github')
    return
  }
}
new MutationObserver(sync).observe(document.head,{subtree:true,childList:true,attributes:true,attributeFilter:['content']})
sync()
