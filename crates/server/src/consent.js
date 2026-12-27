import {consentForm,validRequest,validReply} from '/connect/consent-form.js'

// Browser-bound, one-use MCP consent. All display values come from the
// authenticated preview. The callback is selected by the server.
const element = id => document.getElementById(id)
const notice = element('notice')
const details = element('details')
const handle = new URLSearchParams(location.search).getAll('request')
const controller = new AbortController()
const options = {cache:'no-store',redirect:'error',credentials:'same-origin',signal:controller.signal}
let timer
function unavailable() {
  clearTimeout(timer)
  controller.abort()
  details.hidden = true
  details.replaceChildren()
  element('login').hidden = true
  notice.textContent = '请求已失效、账号已变更或结果无法确认。请回到客户端核对授权状态，必要时重新发起请求。'
}
addEventListener('pagehide',unavailable,{once:true})
element('retry').onclick = () => location.reload()
async function openConsent() {
  if (handle.length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(handle[0])) return unavailable()
  const path = '/api/v1/mcp/consent/' + handle[0]
  const response = await fetch(path,options)
  if (response.status === 401 || response.status === 403) {
    element('login').hidden = false
    notice.textContent = '请先登录，再检查客户端请求。'
    return
  }
  if (!response.ok) return unavailable()
  const request = await response.json()
  if (!validRequest(request) || controller.signal.aborted) return unavailable()
  const expiry = Date.parse(request.expiresAt)
  notice.textContent = '请在 ' + new Date(expiry).toLocaleTimeString() + ' 前完成确认。'
  timer = setTimeout(unavailable,expiry-Date.now())
  async function submit(payload) {
    if (details.hidden || Date.now() >= expiry) return unavailable()
    notice.textContent = '正在处理…'
    const answer = await fetch(path,{...options,method:'POST',
      headers:{'content-type':'application/json','x-symbia-account':request.owner},
      body:JSON.stringify(payload)})
    if (!answer.ok) return unavailable()
    const {redirect} = await answer.json()
    if (details.hidden || !validReply(redirect,request,document.querySelector('main').dataset.issuer)) return unavailable()
    clearTimeout(timer)
    location.replace(new URL(redirect).href)
  }
  details.append(consentForm(request,location.origin,result => submit(result).catch(unavailable)))
  details.hidden = false
}
openConsent().catch(unavailable)
