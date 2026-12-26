// HTML stays the primary document until someone explicitly chooses the GPUI
// reader. On exit we re-request the current URL. An earlier HTML snapshot
// could contain a post that was withdrawn while the canvas was open.
const main = document.querySelector('main')
const start = document.getElementById('symbia-interactive')
const workspace = main?.querySelector('[data-workspace]')
const readerOnly = new URLSearchParams(location.search).get('view') === 'reader'
// The browser may restore a snapshot even if a source has been withdrawn.
window.addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload()
})
const supported =
  /^\/(?:|(?:i|answers|p|u)\/[\w-]+|explore|knowledge|questions|search|tasks|practices)\/?$/
if (start && main && (workspace || supported.test(location.pathname)) && window.WebAssembly) {
  const english = (() => {
    try {
      return localStorage.getItem('symbia-lang') === 'en'
    } catch {
      return false
    }
  })()
  const label = (zh, en) => (english ? en : zh)
  start.hidden = false
  start.textContent = label('打开交互版', 'Open interactive reader')
  const assist = document.createElement('span')
  assist.role = 'status'
  start.after(assist)
  const style = document.createElement('style')
  style.textContent = `
    html[data-gpui] body > canvas { position:fixed; inset:0; visibility:hidden; pointer-events:none }
    html[data-gpui="ready"], html[data-gpui="ready"] body { margin:0; padding:0; overflow:hidden; height:100%; width:100%; }
    html[data-gpui="ready"] body > canvas { visibility:visible; pointer-events:auto }
    #symbia-html { position:fixed; z-index:10; bottom:12px; right:12px; background:white; color:#184d3e; border:1px solid #bdccc6; padding:.5em 1em; border-radius:1em; cursor:pointer }
  `
  document.head.append(style)
  let failed = false
  let timeout
  const fallback = () => {
    if (failed) return
    failed = true
    clearTimeout(timeout)
    if (main.isConnected) {
      document.documentElement.dataset.gpui = 'error'
      assist.textContent = label(
        ' 交互版暂不可用，可继续阅读。',
        ' Interactive mode unavailable. Continue reading.',
      )
      start.disabled = false
      start.textContent = label('重试交互版', 'Retry interactive mode')
      start.onclick = () => location.reload()
    } else {
      const target = new URL(location.href)
      target.searchParams.set('view', 'reader')
      location.replace(target.href)
    }
  }
  start.addEventListener(
    'click',
    async () => {
      start.disabled = true
      assist.textContent = label(' 正在启动…', ' Launching…')
      document.documentElement.dataset.gpui = 'starting'
      timeout = setTimeout(fallback, 30000)
      window.addEventListener('symbia:error', fallback, { once: true })
      window.addEventListener(
        'symbia:paint',
        () => {
          if (failed) return
          clearTimeout(timeout)
          const canvas = document.querySelector('body > canvas')
          if (!canvas) return fallback()
          canvas.addEventListener('webglcontextlost', fallback, { once: true })
          document.title = 'Symbia'
          main.replaceChildren()
          main.remove()
          document.documentElement.dataset.gpui = 'ready'
          const back = document.createElement('button')
          back.id = 'symbia-html'
          back.textContent = label('阅读版', 'Read HTML')
          back.onclick = () => {
            const target = new URL(location.href)
            target.searchParams.set('view', 'reader')
            location.assign(target.href)
          }
          document.body.append(back)
          canvas.focus()
          // Enter GPUI on the next turn, after the paint callback releases the app.
          if (workspace) queueMicrotask(() => window.dispatchEvent(new Event('symbia:workspace')))
        },
        { once: true },
      )
      try {
        // Start both transfers on the first explicit click. Pass the response
        // through to wasm-bindgen so streaming compilation remains available.
        const [wasm, binary] = await Promise.all([
          import('./symbia_web.js'),
          fetch(new URL('./symbia_web_bg.wasm', import.meta.url), { credentials: 'omit' }),
        ])
        if (!binary.ok) return fallback()
        await wasm.default({ module_or_path: binary })
        if (!failed) wasm.launch()
      } catch {
        fallback()
      }
    },
    { once: true },
  )
  if (workspace && !workspace.querySelector('[data-manual]') && !readerOnly) start.click()
}
