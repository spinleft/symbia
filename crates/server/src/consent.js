// Browser-bound, one-use MCP consent. All display values come from the
// authenticated preview. The callback is selected and signed off by the server.
const description = new Map([
  ['read','读取社区公开内容'],
  ['draft:create','将脱敏投稿草稿交给你审核，确认后才能公开'],
  ['tasks','查看社区任务及你有权读取的进度'],
  ['experience:read','搜索你的私密经验和详情'],
  ['experience:write','在已开启自动保存时写入私密经验'],
  ['attempt:read','读取个人尝试、条件、步骤和提醒'],
  ['attempt:write','新建或修改个人尝试，包括替换步骤'],
])
const element = id => document.getElementById(id)
const notice = element('notice')
const details = element('details')
const form = element('decision')
const allow = form.querySelector('[type=submit]')
const reject = element('deny')
const handle = new URLSearchParams(location.search).getAll('request')
const unavailable = () => {
  details.hidden = true
  details.replaceChildren()
  notice.textContent = '请求已失效、账号已变更或结果无法确认。请回到客户端核对授权状态。'
}
addEventListener('pagehide', unavailable, {once:true})
element('retry').onclick = () => location.reload()
async function openConsent() {
  if (handle.length!==1 || !/^[A-Za-z0-9_-]{43}$/.test(handle[0])) return unavailable()
  const path='/api/v1/mcp/consent/'+handle[0]
  const response=await fetch(path,{cache:'no-store',redirect:'error'})
  if (response.status===401||response.status===403) {
    element('login').hidden=false
    notice.textContent='请先在此站点登录，再检查客户端请求。'
    return
  }
  if(!response.ok) return unavailable()
  const request=await response.json()
  const expiry=Date.parse(request.expiresAt)
  const callback=new URL(request.redirectUri)
  const local=callback.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(callback.hostname) && callback.port
  if(!(expiry>Date.now()) || (!local && callback.protocol!=='https:') ||
     callback.username||callback.password||callback.search||callback.hash||
     !request.scopes.length||!request.scopes.every(s=>description.has(s))) return unavailable()
  element('client').textContent=request.clientName
  element('account').textContent='授权账号 '+request.owner+' · '+location.origin
  element('destination').textContent='回调地址 '+callback.href
  element('duration').textContent=request.renewable?'可续期，最长 30 天。':'一小时后到期，不能续期。'
  notice.textContent='请在 '+new Date(expiry).toLocaleTimeString()+' 前完成确认。'
  const boxes=request.scopes.map(s=>{
    const box=document.createElement('input')
    box.type='checkbox'
    box.value=s
    const label=document.createElement('label')
    label.append(box,description.get(s)+' ('+s+')')
    form.querySelector('fieldset').append(label)
    return box
  })
  element('space-row').hidden=!request.scopes.some(s=>s.startsWith('experience:')||s==='draft:create')
  details.hidden=false
  const timer=setTimeout(unavailable,expiry-Date.now())
  let pending=false
  form.onchange=()=>{allow.disabled=pending||!boxes.some(e=>e.checked)}
  async function submit(approved) {
    if(pending||details.hidden||Date.now()>=expiry) return
    const scopes=approved?boxes.filter(b=>b.checked).map(b=>b.value):[]
    if(approved&&!scopes.length)return
    pending=true
    allow.disabled=reject.disabled=true
    for(const box of boxes)box.disabled=true
    notice.textContent='正在处理…'
    const answer=await fetch(path,{method:'POST',redirect:'error',
      headers:{'content-type':'application/json','x-symbia-account':request.owner},
      body:JSON.stringify({owner:request.owner,decision:approved?'approve':'deny',scopes,space:approved?element('space').value:'personal'})})
    if(!answer.ok||details.hidden)return unavailable()
    const redirect=new URL((await answer.json()).redirect)
    if(redirect.origin!==callback.origin||redirect.pathname!==callback.pathname||
       redirect.username||redirect.password||redirect.hash||
       redirect.searchParams.get('iss')!==document.querySelector('main').dataset.issuer)return unavailable()
    clearTimeout(timer)
    location.replace(redirect.href)
  }
  form.onsubmit=event=>{event.preventDefault();submit(true).catch(unavailable)}
  reject.onclick=()=>submit(false).catch(unavailable)
}
openConsent().catch(unavailable)
