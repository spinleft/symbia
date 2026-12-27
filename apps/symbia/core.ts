import { cleanup, platform, signal, windowSize, UrlScheme } from 'nsh'
import {nativeOrigin} from './deployment'
import {createDevice} from './device'
import {authMessage,destination,withDestination} from './domain/session'
import {createFeedPages} from './domain/feed-pages'
import {requestError} from './domain/errors'
import { BackHandler } from 'nsh/mobile'

// Native hosts reach the loopback gateway through adb reverse on Android.
// Web uses its own origin and the browser's HttpOnly cookie jar.
export const native = platform.os !== 'web'
const address = native ? '' : UrlScheme.url()
export const origin = address && /^https?:\/\//.test(address) ? new URL(address).origin : nativeOrigin
// NSH checks absolute image URLs against the native host list even on Web.
// Root-relative paths keep web attachments on the current deployment.
export function attachmentUrl(path:string, base = native ? origin : '') {
  return base + path
}
type Options = {method?:string, key?:string, revision?:number, library?:boolean, anonymous?:boolean, signal?:AbortSignal}
export type Context = ReturnType<typeof createContext>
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
  const device = createDevice()
  const state = signal<any>(null)
  const feedPages = createFeedPages(state,api)
  const problem = signal('')
  const suggested = signal<string[]>([])
  const message = signal('')
  const order = signal('推荐')
  const menu = signal('')
  const recent = signal<string[]>([])
  const query = signal('')
  const result = signal<any>(null)
  const failure = address ? authMessage(new URL(address,origin).searchParams.get('authError')) : ''
  const authIssue=signal(failure)
  const initial=currentPath()
  const page = signal({path:failure ? withDestination('/login',destination(initial)) : initial})
  if (failure) UrlScheme.setUrl(origin+'/#'+page().path)
  const loginTarget=()=>destination(page().path)
  const pendingCount = () => state()?.pendingCount ?? state()?.proposalCount ?? 0
  const feedPosition = {y:0}
  const stack:ReturnType<typeof page>[] = []
  let ticket = 0, timer:ReturnType<typeof setTimeout> | undefined, cookie = ''
  let disposed = false, polling = false, restoring = false, signingIn = false
  const restoreFailed = signal(false)
  let startup = native
  let nativeOwner = ''
  const width = () => windowSize().width
  function url(path:string) {
    if (!path) return ''
    if (path.startsWith('/api/v1/images/')) return attachmentUrl(path)
    if (/^https:\/\/avatars\.githubusercontent\.com\//.test(path)) return path
    if (path.startsWith(origin + '/')) return path
    return origin + '/' + path.replace(/^\/+/,'')
  }
  function toast(value:string) {
    message.set(value)
    if (timer) clearTimeout(timer)
    timer = setTimeout(()=>message.set(''),2800)
  }
  async function request(path:string,body?:any,options:Options = {}) {
    const full = path.startsWith('/') ? path : '/api/v1/' + path
    if (!/^\/(api\/v1|home)\//.test(full)) throw new Error('无效的请求路径。')
    const headers:Record<string,string> = {}
    const session = cookie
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
    if (native && !nativeOwner && session===cookie && !options.anonymous &&
        (path==='state' || path==='auth/demo' || path==='logout')) {
      const sid = response.headers.get('set-cookie')?.match(/^symbia_sid=[^;,\s]*/)
      if (sid) cookie = sid[0]
    }
    if (nativeOwner && session===cookie && !options.anonymous && response.status===401 && path!=='state') {
      void refresh()
    }
    if (!response.ok) throw await requestError(response)
    return response
  }
  async function api(path:string,body?:any,options:Options = {}):Promise<any> {
    const response = await request(path,body,options)
    return response.status === 204 ? {} : response.json()
  }
  // Image hosts have their own cookie jars. Keep private media on the same
  // authenticated transport as the draft, including the expected account.
  async function draftImage(id:string,signal:AbortSignal) {
    const owner = state()?.user?.id
    if (!owner || !id || id==='.' || id==='..') throw new Error('无效的草稿图片。')
    const response = await request('draft-images/'+encodeURIComponent(id),undefined,{signal})
    if (response.status!==200 || response.headers.get('content-type')!=='image/webp') throw new Error('图片格式不正确。')
    const blob = await response.blob()
    if (disposed || signal.aborted || owner!==state()?.user?.id || !blob.size) throw new Error('图片已失效。')
    return blob
  }
  function resetAccountView() {
    feedPages.reset()
    stack.length = 0
    menu.set('')
    feedPosition.y = 0
    suggested.set([])
    recent.set([])
    result.set(null)
    query.set('')
  }
  function clearSession() {
    ticket++
    nativeOwner = cookie = ''
    restoreFailed.set(false)
    resetAccountView()
    state.set(null)
  }
  async function signOut(destination='/') {
    const owner = state()?.user?.id
    await api('logout',{})
    if (disposed || state()?.user?.id!==owner) return
    if (nativeOwner) {
      clearSession()
      activate({path:destination},false)
    } else replacePage(destination)
    await refresh()
  }
  async function signIn(attempt:Parameters<typeof device.connect>[0]) {
    if (!native || signingIn || restoring || state()?.user) return
    const target=loginTarget()
    signingIn = true
    try {
      const session = await device.connect(attempt)
      if (!session || disposed) return
      clearSession()
      cookie = session.cookie
      nativeOwner = session.account
      replacePage(session.firstLogin?withDestination('/onboarding',target):target)
    } finally {signingIn=false}
    await refresh()
  }
  async function retryRestore() {
    if (!restoreFailed() || signingIn || restoring || state()?.user) return
    clearSession()
    startup = true
    await refresh()
  }
  async function refresh() {
    if (restoring || signingIn || disposed) return
    const id = ++ticket
    try {
      let data = await api('state')
      if (disposed || id !== ticket) return
      if (startup && data.nativeSessions && !data.demo) {
        restoring = true
        try {
          const session = await device.restore().catch(()=>{
            if (!disposed && id===ticket) {
              restoreFailed.set(true)
              toast('暂时无法恢复会话，可在登录页重试。')
            }
            return null
          })
          if (disposed || id!==ticket) return
          if (session) {
            cookie = session.cookie
            nativeOwner = session.account
            startup = false
            data = await api('state')
            if (disposed || id!==ticket) return
          }
        } finally {restoring=false}
      }
      startup = false
      if (native && (nativeOwner || data.nativeSessions) && nativeOwner!==(data.user?.id || '')) {
        clearSession()
        replacePage(withDestination('/login',loginTarget()))
        toast('登录已失效，请重新登录。')
        if (data.user) {
          problem.set('账号与设备不一致，请重新加载。')
          return
        }
      }
      if (data.user?.id !== state()?.user?.id) resetAccountView()
      if (native && nativeOwner && /^\/login(?:\?|$)/.test(page().path) && !state()?.user) {
        replacePage(loginTarget())
      }
      if (!native && page().path.startsWith('/login?') &&
          new URLSearchParams(page().path.split('?')[1]).get('resume')==='1') {
        const target=loginTarget()
        replacePage(data.user ? target : withDestination('/login',target))
        if (!data.user) authIssue.set('登录会话未建立，请允许本站使用 Cookie 后重试。')
      }
      feedPages.refresh(data)
      problem.set('')
      const ids = data.user ? await api('/home/recommendations').catch(()=>[]) : []
      if (id === ticket && Array.isArray(ids)) suggested.set(ids)
    } catch (err:any) {
      if (disposed || id !== ticket) return
      const text = err?.status ? err.message : '无法连接社区或恢复会话，请检查网络后重试。'
      if (state()) toast(text)
      else problem.set(text)
    }
  }
  function setPendingCount(value:number) {
    if (value!==pendingCount()) state.update(old=>({...old,pendingCount:value}))
  }
  // Check a small session projection between full refreshes. A read receipt
  // or queue action made during the request takes precedence over its result.
  async function pollInbox() {
    const snapshot = state(), id = ticket, entry = page()
    if (polling || !snapshot?.user || /^\/(new|edit|draft)\b/.test(entry.path)) return
    polling = true
    try {
      const inbox = await api('/home/inbox')
      if (disposed || id!==ticket || state()!==snapshot || page()!==entry) return
      if (inbox.id!==snapshot.user.id) {
        resetAccountView()
        state.set(null)
        return await refresh()
      }
      const unread = snapshot.notificationUnread ?? snapshot.notifications?.filter((n:any)=>!n.read).length ?? 0
      if (inbox.unread!==unread || ('experienceRevision' in inbox && inbox.experienceRevision!==snapshot.experienceRevision) ||
          ('latestNoticeId' in inbox && inbox.latestNoticeId!==(snapshot.notifications?.[0]?.id ?? null))) {
        return await refresh()
      }
      if (typeof inbox.pendingCount==='number') setPendingCount(inbox.pendingCount)
    } catch { /* A temporary outage should not interrupt the current page. */ }
    finally { polling = false }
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
    if (!next.path.startsWith('/login')) authIssue.set('')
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
  function replacePage(path:string) {
    activate({path:routePath(path)},false)
    if (!native) UrlScheme.setUrl(origin+'/#'+page().path)
  }
  function onboarding() {
    replacePage(withDestination('/onboarding',loginTarget()))
  }
  function finishOnboarding() {
    replacePage(loginTarget())
  }
  // A single in-flight save owns navigation. An unmounted form must never
  // redirect a new editor or another account after a slow request.
  type Leave = (back:boolean)=>Promise<boolean>
  let editor:Leave|undefined
  let leaving:Leave|undefined
  function attachEditor(leave:Leave) {
    editor=leave
    cleanup(()=>{if (editor===leave) editor=undefined})
    return (destination?:string)=>{
      if (editor!==leave) return
      editor=undefined
      if (destination) finishEditor(destination)
      else goBack()
    }
  }
  async function guarded(back:boolean,commit:()=>void) {
    const active=editor
    if (!active) return commit()
    menu.set('')
    if (leaving===active) return restoreAddress()
    leaving=active
    try {
      const allowed=await active(back)
      if (editor!==active) return
      if (allowed) commit()
      else restoreAddress()
    } catch (err:any) {
      if (editor!==active) return
      restoreAddress()
      toast(err.message || '未能保存，已留在编辑页。')
    } finally {if (leaving===active) leaving=undefined}
  }
  function restoreAddress() {
    if (!native && currentPath()!==page().path) UrlScheme.setUrl(origin+'/#'+page().path)
  }
  function navigate(raw:string) {
    const path = raw==='/login' && !state()?.user ? withDestination('/login',loginTarget()) : routePath(raw)
    menu.set('')
    if (page().path === path) return
    if (editor) return guarded(false,()=>finishEditor(path))
    if (path === '/') stack.length = 0
    else stack.push(page())
    activate({path},true)
  }
  function back() {
    if (menu()) { menu.set(''); return }
    guarded(true,goBack)
  }
  function goBack() {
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
    restoreAddress()
    void refresh()
  }
  cleanup(UrlScheme.on('change',()=>{
    const path = currentPath()
    if (path !== page().path) {
      if (editor) return guarded(true,()=>finishEditor(path))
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
  cleanup(()=>{ disposed = true; feedPages.reset(); if (timer) clearTimeout(timer) })
  return {attachEditor,guarded,feedPosition,feedPages,state,menu,width,api,draftImage,url,refresh,mark,toast,problem,message,page,order,suggested,query,recent,result,
    loginTarget,authIssue,onboarding,finishOnboarding,
    bridge:device.bridge,signIn,signOut,restoreFailed,retryRestore,pendingCount,setPendingCount,pollInbox,go:navigate,back}
}
