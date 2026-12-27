import { cleanup, openUrl, signal, Text, View, WebView, type WebViewRef } from 'nsh'
import { nativeOrigin as site } from './deployment'
import { Button } from './ui'
import { body, hint, inset, primary, wrap } from './space/shared'
import type { Context } from './core'

type Challenge = {id:string, proof:string, bind:string, code:string|null}
type Bridge = {bind:string, finish:(ok:boolean)=>void}
type Session = {account:string, cookie:string, firstLogin:boolean}
const failed = '未能验证设备会话，请检查网络后重试。'
const throttled = '登录请求过于频繁，请稍后重试。'
const secret = /^[A-Za-z0-9_-]{43}$/

// This transport never sends the browser cookie or a previous API session.
// Only the one-time exchange may supply a new in-memory API credential.
async function post(path:'start'|'poll'|'exchange',body:object) {
  const controller = new AbortController()
  const timeout = setTimeout(()=>controller.abort(),15000)
  try {
    const response = await fetch(site+'/native/'+path,{
      method:'POST',credentials:'omit',redirect:'error',cache:'no-store',signal:controller.signal,
      headers:{'Content-Type':'application/json','X-Symbia-Native':'1'},body:JSON.stringify(body),
    })
    if (!response.ok) throw new Error(response.status===429?throttled:failed)
    return {data:await response.json(),header:response.headers.get('set-cookie')}
  } finally {clearTimeout(timeout)}
}

export function deviceCookie(header:string|null,secure:boolean) {
  const name = secure ? '__Host-symbia_sid=' : 'symbia_sid='
  const value = header?.split(';')[0]
  return value?.startsWith(name) && secret.test(value.slice(name.length)) ? value : ''
}

async function start(mode:'restore'|'login'):Promise<Challenge> {
  const {data} = await post('start',{mode})
  if (![data.id,data.proof,data.bind].every(s=>typeof s==='string' && secret.test(s)) ||
      (mode==='login' ? !/^[A-Z0-9]{8}$/.test(data.code) : data.code!==null)) throw new Error(failed)
  return data
}

export function createDevice() {
  const bridge = signal<Bridge|null>(null)
  cleanup(()=>bridge()?.finish(false))
  async function connect(challenge:Challenge):Promise<Session|null> {
    if (bridge()) throw new Error(failed)
    const ok = await new Promise<boolean>(resolve=>{
      const timeout = setTimeout(()=>finish(false),20000)
      function finish(result:boolean) {
        if (bridge()?.finish!==finish) return
        clearTimeout(timeout)
        bridge.set(null)
        resolve(result)
      }
      bridge.set({bind:challenge.bind,finish})
    })
    if (!ok) throw new Error(failed)
    const {data,header} = await post('exchange',{proof:challenge.proof})
    if (!challenge.code && data.status==='guest') return null
    const cookie = deviceCookie(header,site.startsWith('https://'))
    if (!cookie || data.status!=='ok' || !/^gh-[0-9]+$/.test(data.account)) throw new Error(failed)
    return {cookie,account:data.account,firstLogin:data.firstLogin===true}
  }
  return {bridge,connect,restore:async()=>connect(await start('restore'))}
}

// Only the first document request gets the one-use bind header. The trusted
// server sets the HttpOnly cookie directly in the device login profile.
export function DeviceBridge(props:{job:Bridge}) {
  const {job} = props
  const ready = site+'/native/ready', target = site+'/native/bridge'
  let view:WebViewRef|undefined, sent = false
  return <WebView src={ready} javaScriptEnabled={false} allowNavigation={[new URL(site).hostname]}
    ref={ref=>view=ref} onError={()=>job.finish(false)}
    onLoad={e=>{
      if (e.url===ready && !sent && view) {
        sent = true
        view.load({src:target,headers:{'X-Symbia-Bind':job.bind}})
      } else if (sent && e.url===target) job.finish(true)
    }} style={{position:'absolute',width:1,height:1,right:0,bottom:0}}/>
}

export function DeviceLogin(props:{ctx:Context}) {
  const {ctx} = props
  const code = signal(''), note = signal(''), busy = signal(false)
  let current:Challenge|undefined, timer:ReturnType<typeof setTimeout>|undefined
  let active = true
  function cancel(text='') {
    if (timer) clearTimeout(timer)
    current = undefined
    code.set('')
    busy.set(false)
    note.set(text)
  }
  cleanup(()=>{active=false; if (timer) clearTimeout(timer)})
  async function begin() {
    if (busy() || current) return
    busy.set(true)
    note.set('')
    try {
      const attempt = await start('login')
      if (!active) return
      current = attempt
      code.set(attempt.code!)
      busy.set(false)
    } catch (e:any) { if (active) cancel(e.message===throttled?throttled:'未能开始登录，请稍后重试。') }
  }
  async function launch() {
    const attempt = current
    if (!attempt || busy()) return
    try {
      const result = await openUrl(site+'/native/authorize/'+attempt.id)
      if (!result.opened) throw new Error()
      if (!active || attempt!==current) return
      note.set('等待浏览器确认，完成后请回到这里。')
      if (!timer) timer = setTimeout(()=>void check(attempt),5000)
    } catch { if (active && attempt===current) note.set('无法打开系统浏览器，请重试。') }
  }
  async function check(attempt:Challenge) {
    if (!active || attempt!==current || busy()) return
    if (timer) clearTimeout(timer)
    timer = undefined
    busy.set(true)
    let approved = false
    try {
      const {data} = await post('poll',{proof:attempt.proof})
      if (!active || attempt!==current) return
      if (data.status==='pending') {
        note.set('等待浏览器确认，完成后请回到这里。')
        busy.set(false)
        timer = setTimeout(()=>void check(attempt),5000)
        return
      }
      if (data.status!=='approved') return cancel(data.status==='denied'?'登录已被拒绝。':'验证码已失效，请重新登录。')
      approved = true
      note.set('正在验证设备…')
      await ctx.signIn(attempt)
    } catch (e:any) {
      if (!active || attempt!==current) return
      if (e.message===throttled) return cancel(throttled)
      if (approved) return cancel(failed)
      busy.set(false)
      note.set('暂时无法查询授权结果。网络恢复后请点「我已确认」。')
    }
  }
  return <View style={{gap:12}}>
    <If when={code()} else={<Button primary label="使用 GitHub 登录" action={begin} disabled={busy()}/>}>
      <View style={{...inset,alignItems:'center'}}>
        <Text style={hint}>本机登录码 · 10 分钟内有效</Text>
        <Text style={{fontSize:30,fontWeight:700,color:primary,letterSpacing:3}}>{code()}</Text>
      </View>
      <Text style={body}>记住登录码，打开浏览器核对账号。在 {new URL(site).host} 输入上方登录码，只确认自己发起的请求。</Text>
      <Button primary label="打开系统浏览器" action={launch} disabled={busy()}/>
      <View style={{...wrap,justifyContent:'space-between'}}>
        <Button label="取消登录" small action={()=>cancel()} disabled={busy()}/>
        <Button label="我已确认" small action={()=>current && void check(current)} disabled={busy()}/>
      </View>
    </If>
    <If when={note()}><Text style={hint}>{note()}</Text></If>
  </View>
}
