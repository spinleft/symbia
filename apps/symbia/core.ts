import { cleanup, platform, signal, windowSize, UrlScheme } from 'nsh'
import {nativeOrigin} from './deployment'
import { BackHandler } from 'nsh/mobile'

// Native hosts reach the loopback gateway through adb reverse on Android.
// Web uses its own origin and the browser's HttpOnly cookie jar.
export const native = platform.os !== 'web'
const address = native ? '' : UrlScheme.url()
export const origin = address && /^https?:\/\//.test(address) ? new URL(address).origin : nativeOrigin
type Options = {method?:string, key?:string, revision?:number, library?:boolean, anonymous?:boolean, signal?:AbortSignal}
export type Context = ReturnType<typeof createContext>
const errors:Record<number,string> = {
  400:'请检查填写的内容。',401:'请先登录。',403:'当前账号没有操作权限。',404:'内容不存在或已撤回。',
  409:'内容已更新，请刷新后重试。',412:'这条经验已在其他窗口修改。',413:'图片或正文过大。',429:'操作太频繁，请稍后重试。'
}
export function routePath(path:string) {
  if (path === '/') return path
  if (!/^\/[a-z]+(?:\/[^/?#\\\s]+)?(?:\?[^#\s]*)?$/.test(path) || path.length > 1200) return '/'
  try {
    const arg = decodeURIComponent(path.split('?')[0].split('/')[2] ?? '')
    if (arg === '.' || arg === '..' || /[\\\0]/.test(arg) || (arg.includes('/') && !path.startsWith('/draft/'))) return '/'
  } catch { return '/' }
  return path
}
function currentPath() {
  return routePath((UrlScheme.url() || '').split('#')[1] || '/')
}
export function createContext() {
  const state = signal<any>(null)
  const problem = signal('')
  const suggested = signal<string[]>([])
  const message = signal('')
  const order = signal('推荐')
  const menu = signal('')
  const recent = signal<string[]>([])
  const query = signal('')
  const result = signal<any>(null)
  const page = signal({path:currentPath()})
  const feedPosition = {y:0}
  const stack:ReturnType<typeof page>[] = []
  let ticket = 0, timer:ReturnType<typeof setTimeout> | undefined, cookie = ''
  let disposed = false
  const width = () => windowSize().width
  function url(path:string) {
    if (!path) return ''
    if (/^https:\/\/avatars\.githubusercontent\.com\//.test(path)) return path
    if (path.startsWith(origin + '/')) return path
    return origin + '/' + path.replace(/^\/+/,'')
  }
  function toast(value:string) {
    message.set(value)
    if (timer) clearTimeout(timer)
    timer = setTimeout(()=>message.set(''),2800)
  }
  async function api(path:string,body?:any,options:Options = {}):Promise<any> {
    const full = path.startsWith('/') ? path : '/api/v1/' + path
    if (!/^\/(api\/v1|home)\//.test(full)) throw new Error('无效的请求路径。')
    const headers:Record<string,string> = {}
    if (native) headers['X-Symbia-Native'] = '1'
    if (!options.anonymous) {
      if (native && cookie) headers.Cookie = cookie
      if (state()?.user && path !== 'state') headers['X-Symbia-Account'] = state().user.id
    }
    if (options.library) headers['X-Symbia-Library'] = 'knowledge'
    if (options.key) headers['Idempotency-Key'] = options.key
    if (options.revision != null) headers['If-Match'] = '"' + options.revision + '"'
    if (body != null) headers['Content-Type'] = 'application/json'
    const response = await fetch(url(full),{
      method:options.method || (body == null ? 'GET' : 'POST'), headers, signal:options.signal,
      credentials:options.anonymous ? 'omit' : 'same-origin',cache:'no-store',redirect:'error',
      body:body == null ? undefined : JSON.stringify(body),
    })
    if (native && !options.anonymous) {
      const sid = response.headers.get('set-cookie')?.match(/^symbia_sid=[^;,\s]*/)
      if (sid) cookie = sid[0]
    }
    if (!response.ok) throw new Error(errors[response.status] || '暂时无法完成操作，请稍后重试。')
    return response.status === 204 ? {} : response.json()
  }
  async function refresh() {
    const id = ++ticket
    try {
      const data = await api('state')
      if (disposed || id !== ticket) return
      if (data.user?.id !== state()?.user?.id) {
        feedPosition.y = 0
        suggested.set([])
        recent.set([])
        result.set(null)
        query.set('')
      }
      state.set(data)
      problem.set('')
      const ids = data.user ? await api('/home/recommendations').catch(()=>[]) : []
      if (id === ticket && Array.isArray(ids)) suggested.set(ids)
    } catch (error) {
      if (disposed || id !== ticket) return
      const text = '无法连接社区，请检查本地联调服务。'
      if (state()) toast(text)
      else problem.set(text)
      console.warn('Symbia state', String(error))
    }
  }
  const changing = new Set<string>()
  async function mark(kind:string,target:string,enabled:boolean) {
    const key = kind + '/' + target
    if (changing.has(key)) return
    changing.add(key)
    try {
      await api('marks',{kind,target,enabled})
      await refresh()
    } finally { changing.delete(key) }
  }
  function activate(next:{path:string},push:boolean) {
    menu.set('')
    page.set(next)
    if (next.path.startsWith('/read/')) {
      const id = decodeURIComponent(next.path.slice(6).split('?')[0])
      recent.update(old=>[id,...old.filter(k=>k!==id)].slice(0,8))
    }
    if (push && !native) {
      const here = (UrlScheme.url() || origin + '/').split('#')[0]
      UrlScheme.setUrl(here + '#' + next.path,{history:'push'})
    }
  }
  function navigate(raw:string) {
    const path = routePath(raw)
    menu.set('')
    if (page().path === path) return
    if (path === '/') stack.length = 0
    else stack.push(page())
    activate({path},true)
  }
  function back() {
    if (menu()) { menu.set(''); return }
    activate(stack.pop() || {path:'/'},false)
    if (!native) UrlScheme.setUrl(origin + '/#' + page().path)
    void refresh()
  }
  // The editor was closed. A subsequent Back must not reopen a submitted
  // form or a pending revision which no longer exists.
  function finishEditor(raw:string) {
    const path = routePath(raw)
    if (path === '/') stack.length = 0
    if (stack.at(-1)?.path === path) stack.pop()
    activate({path},false)
    void refresh()
  }
  cleanup(UrlScheme.on('change',()=>{
    const path = currentPath()
    if (path==='/back' && /^\/(new|edit|draft)\b/.test(page().path)) return back()
    if (path !== page().path) {
      if (/^\/(new|edit|draft)\b/.test(page().path)) return finishEditor(path)
      if (stack.at(-1)?.path === path) stack.pop()
      else if (path === '/') stack.length = 0
      activate({path},false)
      void refresh()
    }
  }))
  if (platform.os === 'android') cleanup(BackHandler.on('press',()=>{
    if (!menu() && page().path === '/') return false
    back()
    return true
  }))
  cleanup(()=>{ disposed = true; if (timer) clearTimeout(timer) })
  function editorUrl(path:string) {
    return origin+'/editor/index.html?owner='+encodeURIComponent(state().user.id)+'#'+path
  }
  // Native WebView requests do not inherit fetch's cookie jar.
  function openEditor(ref:import('nsh').WebViewRef,path:string) {
    ref.load({src:editorUrl(path),headers:cookie && origin==='http://127.0.0.1:4175'?{'X-Symbia-Preview-Session':cookie}:{}})
  }
  return {editorUrl,openEditor,finishEditor,feedPosition,state,menu,width,api,url,refresh,mark,toast,problem,message,page,order,suggested,query,recent,result,
    go:navigate,back}
}
