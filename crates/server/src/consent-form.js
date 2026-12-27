const permissions = new Map([
  ['read',['阅读公开内容','检索社区帖子与公开资料。']],
  ['tasks',['查看任务','读取社区任务和你有权查看的进度。']],
  ['draft:create',['提交私密草稿','将投稿交给你审核，需要你确认才能公开。']],
  ['experience:read',['读取私密经验','查找指定经验空间里的记录并查看详情。']],
  ['experience:write',['写入私密经验','开启「自动私密保存」后可保存个人经验。']],
  ['attempt:read',['查看个人尝试','读取尝试条件、步骤、结果与提醒。']],
  ['attempt:write',['管理个人尝试','新建或修改尝试记录，包括替换已有步骤。']],
])

export function validRequest(request) {
  if (!request?.owner || !request.clientName || !Array.isArray(request.scopes) ||
      !request.scopes.length || !request.scopes.every(scope => permissions.has(scope)) ||
      new Set(request.scopes).size !== request.scopes.length || !(Date.parse(request.expiresAt) > Date.now())) return false
  let url
  try { url = new URL(request.redirectUri) } catch { return false }
  const local = url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname) && !!url.port
  return (url.protocol === 'https:' || local) && !url.username && !url.password && !url.search && !url.hash
}

export function validReply(target,request,issuer) {
  let url
  try { url = new URL(target) } catch { return false }
  const callback = new URL(request.redirectUri)
  return url.origin === callback.origin && url.pathname === callback.pathname &&
    !url.username && !url.password && !url.hash && !!issuer &&
    url.searchParams.getAll('iss').length === 1 && url.searchParams.get('iss') === issuer
}

function el(tag,text,cls) {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (cls) node.className = cls
  return node
}

export function consentForm(request,origin,submit) {
  const form = el('form',null,'consent-form')
  form.id = 'decision'
  form.autocomplete = 'off'
  const title = el('h2')
  const client = el('bdi',request.clientName)
  client.id = 'client'
  title.append(client,' 请求访问你的账号')
  const account = el('p','@' + request.owner + ' · ' + origin,'consent-account')
  account.id = 'account'
  const facts = el('div',null,'consent-facts')
  const destination = el('code',new URL(request.redirectUri).href)
  destination.id = 'destination'
  const duration = el('span',request.renewable?'可续期，最长 30 天':'1 小时，不可续期')
  duration.id = 'duration'
  facts.append(el('span','回调地址'),destination,el('span','授权时长'),duration)
  form.append(title,account,facts,el('p','请核对客户端和回调地址。助手可能把读取的内容发送给它的模型服务商，只勾选你需要的权限。'))

  const group = el('fieldset')
  group.append(el('legend','允许使用的权限'))
  const boxes = request.scopes.map(scope => {
    const box = el('input')
    box.type = 'checkbox'
    box.checked = false
    box.value = scope
    const label = el('label')
    const [name,help] = permissions.get(scope)
    const text = el('span',name)
    text.append(el('small',help))
    label.append(box,text)
    group.append(label)
    return box
  })
  const row = el('label','经验空间','consent-space')
  row.id = 'space-row'
  const space = el('input')
  space.id = 'space'
  space.value = 'personal'
  space.maxLength = 40
  space.pattern = '[a-zA-Z0-9_\\-]+'
  space.required = true
  space.title = '使用 1 至 40 位英文字母、数字、下划线或短横线'
  row.append(space,el('small','同一空间的助手可以在授权范围内共享经验。'))
  const actions = el('div',null,'consent-actions')
  const allow = el('button','确认允许')
  allow.type = 'submit'
  const reject = el('button','拒绝')
  reject.type = 'button'
  reject.id = 'deny'
  const count = el('small')
  count.setAttribute('aria-live','polite')
  actions.append(count,reject,allow)
  form.append(group,row,actions)
  let pending = false
  const scopes = () => boxes.filter(box => box.checked).map(box => box.value)
  function change() {
    const selected = scopes()
    count.textContent = '已选 ' + selected.length + ' 项'
    allow.disabled = pending || !selected.length
    row.hidden = !selected.some(s => s.startsWith('experience:') || s === 'draft:create')
    space.disabled = pending || row.hidden
  }
  form.onchange = change
  change()
  function decide(approve) {
    if (pending) return
    const chosen = approve ? scopes() : []
    if (approve && !chosen.length) return
    const selectedSpace = approve && !space.disabled ? space.value : 'personal'
    pending = allow.disabled = reject.disabled = space.disabled = group.disabled = true
    submit({owner:request.owner,decision:approve?'approve':'deny',scopes:chosen,space:selectedSpace})
  }
  form.onsubmit = event => { event.preventDefault(); decide(true) }
  reject.onclick = () => decide(false)
  return form
}
