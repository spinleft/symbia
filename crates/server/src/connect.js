// Only server-owned origins and profiles enter installer links. Nothing from
// the query string can set a command, a credential or an endpoint.
const $ = id => document.getElementById(id)
const query = new URLSearchParams(location.search)
const marks = {
  'deepseek-harness': ['DS', '#3259c9'], 'qoder-ide': ['Q', '#00755b'],
  'workbuddy': ['W', '#265dc5'], codex: ['>_', '#225171'], 'claude-code': ['C', '#ae5029'],
  cursor: ['Cu', '#434653'], 'vscode-copilot': ['VS', '#10679e'], 'qoder-cli': ['Q_', '#00755b'],
  'gemini-cli': ['G', '#5747ba'], openclaw: ['OC', '#b03839'], opencode: ['<>', '#434653'],
  chatgpt: ['Ch', '#247368']
}
let profiles, origin, release, selected, value, check, pending, revision = 0
const endpoint = () => origin + '/mcp'

function installer(id, url) {
  const encode = encodeURIComponent
  const config = JSON.stringify({url})
  switch (id) {
    case 'qoder-ide':
      return 'qoder://aicoding.aicoding-deeplink/mcp/add?name=symbia&config=' + encode(btoa(encode(config)))
    case 'cursor':
      return 'cursor://anysphere.cursor-deeplink/mcp/install?name=symbia&config=' + encode(btoa(config))
    case 'vscode-copilot':
      return 'vscode:mcp/install?' + encode(JSON.stringify({name:'symbia',type:'http',url}))
  }
}

function message(id, text, state = '') {
  const target = $(id)
  target.textContent = text
  target.hidden = !text
  target.dataset.state = state
}

function instructions(profile) {
  const {id, name} = profile
  const url = endpoint()
  const link = installer(id, url)
  const client = id === 'vscode-copilot' ? 'VS Code' : name
  const local = origin.startsWith('http:')
  if (link) return {
    link, kind: '快速安装', heading: '确认服务地址', label: '在 ' + client + ' 中安装并自检',
    help: '浏览器会请求打开 ' + client + '。请核对 symbia 的地址并确认安装。已有同名服务时，请更新原配置。'
  }
  const commands = {
    codex: ['codex mcp add symbia --url ',
      '运行后用 codex mcp list 查看连接。需要授权时运行 codex mcp login symbia。'],
    'claude-code': ['claude mcp add --transport http symbia ',
      '在目标项目目录运行，然后在 Claude Code 中用 /mcp 查看连接。'],
    'gemini-cli': ['gemini mcp add --transport http symbia ',
      '在目标项目目录运行，并在 Gemini CLI 中用 /mcp 核对连接。']
  }
  if (commands[id]) return {
    kind: '终端命令', heading: '复制命令到终端执行', label: '复制命令并自检',
    text: commands[id][0] + url, help: commands[id][1], command: true
  }
  if (id === 'workbuddy' || id === 'chatgpt') return {
    kind: '远程连接器', heading: '添加自定义连接器', label: '复制地址并自检',
    help: (id === 'workbuddy' ? '在「专家 · 技能 · 连接器」中选择连接器，添加自定义 Streamable HTTP 服务。' :
      '在允许自定义 MCP 的工作区添加应用，填写上方服务器地址。') +
      (local ? ' 当前是本机地址，云端客户端需要可访问的 HTTPS 站点。' : '')
  }
  const hints = {
    'deepseek-harness': '将 YAML 列表项合并到 Harness 的插件列表。也可以在 MCP 设置中添加 Streamable HTTP 服务并填入上方地址。',
    'qoder-cli': '合并到 ~/.qoder/settings.json 的 mcpServers 中，再运行 qoder mcp list 检查。',
    openclaw: '合并到网关的 mcp.servers 中，用 openclaw mcp doctor symbia --probe 核对。',
    opencode: '合并到项目 opencode.json 的 mcp.servers 中，然后重载配置。'
  }
  return {kind: '配置文件', heading: '添加 MCP 服务', label: '复制配置并自检',
    text: profile.config.trim(), help: hints[id] || profile.install}
}

function showRelease() {
  $('release-version').textContent = release.version
  $('release-notes').textContent = release.notes
  $('check-interval').textContent = release.checkIntervalDays
  if (/^[a-f\d]{64}$/i.test(release.signingKey)) {
    message('signing-status', '本站提供清单签名，页面未验证签名。')
    $('signing-key').textContent = release.signingKey
    $('signing-guide').hidden = false
    $('signature').href = '/connect/manifest.sig'
    $('signature').hidden = false
  } else {
    message('signing-status', '本站未配置有效签名公钥，不能自动更新。请通过可信渠道手动核对接入包的 SHA-256，确认后再安装。')
    $('signing-status').classList.add('warning')
  }
}

function render(profile) {
  check?.abort()
  pending?.abort()
  check = pending = undefined
  revision++
  selected = profile
  history.replaceState(null, '', '/connect?' + new URLSearchParams({agent:profile.id}))
  $('agent-select').value = profile.id
  for (const b of $('agents').children) b.setAttribute('aria-pressed', b.dataset.agent === profile.id)
  $('next-step').textContent = (['chatgpt','workbuddy'].includes(profile.id) && origin.startsWith('http:'))
    ? '云端连接需要可访问的 HTTPS 地址。请在正式站点复制提示词，或请助手先检查接入条件。'
    : '把提示词发给 ' + profile.name + '，让它检查已有配置、补齐或更新组件并测试连接。'
  $('install-prompt').textContent = profile.prompt
  $('skill-guide').textContent = profile.skillGuide
  $('plugin-guide').textContent = profile.pluginGuide
  message('prompt-note','')
  const setup = instructions(profile)
  $('method').textContent = setup.kind
  $('agent-name').textContent = profile.name
  $('instruction').textContent = setup.heading
  $('install-help').textContent = setup.help
  $('endpoint').textContent = endpoint()
  $('snippet').hidden = !setup.text
  $('snippet').firstElementChild.textContent = setup.text || ''
  value = setup.text || endpoint()
  $('launch').hidden = !setup.link
  $('copy').hidden = !!setup.link
  $('launch').removeAttribute('href')
  if (setup.link) $('launch').href = setup.link
  $(setup.link ? 'launch' : 'copy').textContent = setup.label
  $('kit').href = '/connect/kits/' + profile.id + '.zip'
  $('kit-name').textContent = profile.id + '.zip · SHA-256'
  $('kit-hash').textContent = profile.sha256
  $('wb-skills').hidden = profile.id !== 'workbuddy'
  $('filename').textContent = profile.file
  $('config').textContent = profile.config.trim()
  $('install-detail').textContent = profile.install
  for (const details of document.querySelectorAll('#setup details')) details.open = false
  $('proof').disabled = false
  $('run-test').disabled = false
  $('run-test').textContent = '立即自检'
  $('stages').hidden = true
  $('stages').replaceChildren()
  message('action-note','')
  message('receipt','')
  message('challenge','')
  message('result', '先检查本站服务，再验证 Agent 的实际连接。')
}

async function copy(text, node, success, status = 'action-note') {
  const started = revision
  try {
    await navigator.clipboard.writeText(text)
    if (started === revision) message(status,success)
  } catch {
    if (started !== revision) return
    node.closest('details')?.setAttribute('open', '')
    const range = document.createRange()
    range.selectNodeContents(node)
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    message(status,'浏览器未允许复制，已选中内容。请手动复制。','failed')
  }
}

// No cookies, authorization header, user query, or third-party request.
async function request(path, options = {}) {
  const r = await fetch(path, {credentials:'omit',cache:'no-store',redirect:'error',...options})
  if (!r.ok) throw new Error(r.status === 429 ? '请求较频繁，请稍等一分钟再试。' : '服务返回 HTTP ' + r.status + '，请检查站点和反向代理。')
  return r.status === 202 ? null : r.json()
}

function requireResult(condition, reason) {
  if (!condition) throw new Error(reason)
}

async function diagnose() {
  if (check) return
  const controller = new AbortController()
  const signal = controller.signal
  check = controller
  const timeout = setTimeout(() => controller.abort(), 15000)
  const stages = $('stages')
  const run = $('run-test')
  run.disabled = true
  run.textContent = '检查中…'
  message('result','正在检查本站的 MCP 服务…')
  stages.hidden = false
  stages.replaceChildren()
  let phase
  const step = (title) => {
    const li = document.createElement('li')
    li.textContent = title
    li.append(document.createElement('span'))
    stages.append(li)
    return li
  }
  function mark(li, state, info) {
    li.dataset.state = state
    li.lastElementChild.textContent = info
    phase = li
  }
  const version = '2025-11-25'
  async function rpc(id, method, params) {
    const result = await request('/mcp', {
      method:'POST', signal, headers:{
        'Content-Type':'application/json','Accept':'application/json, text/event-stream',
        ...(method === 'initialize' ? {} : {'MCP-Protocol-Version':version})
      },
      body:JSON.stringify({jsonrpc:'2.0',id,method,params})
    })
    if (id === undefined) {
      requireResult(result === null, '初始化通知未被接受。')
      return
    }
    requireResult(result?.jsonrpc === '2.0' && result.id === id && result.result && !result.result.isError,
      '未收到预期的 MCP 响应，请检查服务版本。')
    return result.result
  }
  try {
    mark(step('协议握手'),'running','连接中')
    const init = await rpc(1,'initialize',{protocolVersion:version,capabilities:{},clientInfo:{name:'symbia-setup',version:'1'}})
    requireResult(init.serverInfo?.name === 'symbia' && init.protocolVersion === version && init.capabilities?.tools,
      '请核对 MCP 服务器地址和协议版本。')
    await rpc(undefined,'notifications/initialized',{})
    mark(phase,'ok','通过')
    mark(step('工具发现'),'running','读取中')
    const {tools} = await rpc(2,'tools/list',{})
    requireResult(Array.isArray(tools) && tools.some(t => t.name === 'search_knowledge'), '没有找到检索工具。')
    mark(phase,'ok',tools.length + ' 项可用')
    mark(step('接入服务版本'),'running','核对中')
    requireResult(tools.some(t => t.name === 'get_symbia_capabilities'), '本站 MCP 缺少版本查询工具，请联系管理员更新服务。')
    const capabilities = await rpc(3,'tools/call',{name:'get_symbia_capabilities',arguments:{}})
    requireResult(capabilities.structuredContent?.integrationVersion === release.version,
      '本站 MCP 与接入包版本不一致，请刷新页面重试。若仍不一致，请联系管理员。')
    mark(phase,'ok','v' + release.version)
    mark(step('知识检索'),'running','查询中')
    const search = await rpc(4,'tools/call',{name:'search_knowledge',arguments:{query:'symbia'}})
    requireResult(Array.isArray(search.structuredContent?.items),'检索响应格式不正确，请核对社区服务版本。')
    mark(phase,'ok','通过')
    mark(step('账号授权入口'),'running','检查中')
    const resource = await request('/.well-known/oauth-protected-resource/mcp',{signal})
    const auth = await request('/.well-known/oauth-authorization-server/oauth',{signal})
    const issuer = origin + '/oauth'
    requireResult(resource.resource === origin + '/mcp' && resource.authorization_servers?.includes(issuer) &&
      auth.issuer === issuer && auth.authorization_endpoint === issuer + '/authorize' && auth.token_endpoint === issuer + '/token' &&
      auth.registration_endpoint === issuer + '/register' && auth.code_challenge_methods_supported?.includes('S256'),
      '授权地址或 PKCE 配置不匹配，请联系站点管理员。')
    mark(phase,'ok','授权入口正常')
    const sameSite = origin === location.origin || (origin.startsWith('http://localhost:') &&
      location.origin.replace('127.0.0.1','localhost') === origin)
    requireResult(sameSite,'当前访问地址与配置中的站点地址不一致，请从站点正式地址重试。')
    const hosted = ['chatgpt','workbuddy'].includes(selected.id) && origin.startsWith('http:')
    message('result', (hosted ? '本机服务已通过。云端连接还需要可访问的 HTTPS 站点。' :
      '本站服务自检通过。重载客户端后可在下方验证回执。'),'ok')
  } catch (error) {
    if (controller !== check) return
    if (phase) mark(phase,'failed','未通过')
    const reason = signal.aborted ? '连接超时，请确认服务在线后重试。'
      : error instanceof TypeError || error instanceof SyntaxError ? '无法访问 MCP 服务，请检查网络和反向代理。' : error.message
    message('result', reason, 'failed')
  } finally {
    clearTimeout(timeout)
    if (controller === check) {
      check = undefined
      run.disabled = false
      run.textContent = '重新自检'
    }
  }
}

async function verifyClient() {
  if (pending) return
  const controller = new AbortController()
  pending = controller
  const signal = controller.signal
  const code = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,'0')).join('')
  const prompt = '请仅调用 Symbia 的 search_knowledge 工具一次，query 参数使用 symbia-check-' + code +
    '。不要改写查询或调用其他工具，告诉我工具是否调用成功。'
  const deadline = Date.now() + 180000
  const timer = setTimeout(() => controller.abort(), 180000)
  $('proof').disabled = true
  message('challenge',prompt)
  message('receipt','正在准备验证…')
  // Start the clipboard operation during the user gesture.
  const copied = Promise.resolve().then(() => navigator.clipboard.writeText(prompt)).then(() => true, () => false)
  try {
    await request('/connect/probe', {method:'POST',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({code})})
    const note = await copied ? '测试指令已复制。' : '请手动复制上面的指令。'
    if (pending !== controller) return
    message('receipt',note + '等待客户端发起测试查询…')
    while (Date.now() < deadline && !signal.aborted) {
      await new Promise(resolve => setTimeout(resolve, 2500))
      if (pending !== controller) return
      const {status} = await request('/connect/probe?code=' + code, {signal})
      if (pending !== controller) return
      if (status === 'seen') {
        message('receipt','已收到验证查询。检索请求已到达本站。','ok')
        message('challenge','')
        return
      }
      if (status !== 'waiting') break
    }
    message('receipt','验证已过期。请重新复制测试指令。','failed')
  } catch (error) {
    if (pending !== controller) return
    message('receipt',signal.aborted ? '等待超时。请确认助手已加载检索工具，再重试。' :
      '无法获取回执，请检查连接后重试。','failed')
  } finally {
    clearTimeout(timer)
    if (pending === controller) {
      pending = undefined
      $('proof').disabled = false
    }
  }
}

async function start() {
  const data = await request('/connect/profiles', {signal:AbortSignal.timeout(10000)})
  origin = data.origin
  // Restrict copyable shell commands to ordinary ASCII authorities. Never
  // interpolate a path, userinfo or a URL from the browser's address bar.
  if (!/^https?:\/\/(?:[a-z0-9.-]+|\[[a-f\d:]+\])(?::\d+)?$/i.test(origin) ||
      new URL(origin).origin !== origin || !data.profiles.length) {
    message('setup-error','当前站点地址无法生成配置。请使用 HTTPS 站点或本机回环地址。')
    return
  }
  release = data.release
  if (!release?.version || !data.profiles.every(p => /^[a-f\d]{64}$/.test(p.sha256))) {
    message('setup-error','本站接入包版本或校验信息不完整，请刷新页面重试。')
    return
  }
  showRelease()
  profiles = new Map(data.profiles.map(p => [p.id,p]))
  for (const [id,[mark,tone]] of Object.entries(marks)) {
    const profile = profiles.get(id)
    if (!profile) continue
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.dataset.agent = id
    const icon = document.createElement('span')
    icon.className = 'monogram'
    icon.textContent = mark
    icon.style.setProperty('--tone', tone)
    icon.setAttribute('aria-hidden','true')
    btn.append(icon, profile.name)
    btn.addEventListener('click',() => { if (profile !== selected) render(profile) })
    $('agents').append(btn)
    $('agent-select').add(new Option(profile.name,id))
  }
  $('agent-select').addEventListener('change', e => render(profiles.get(e.target.value)))
  $('copy-prompt').onclick = () => {
    copy(selected.prompt, $('install-prompt'), '已复制。请粘贴到 ' + selected.name + ' 的对话中。', 'prompt-note')
    diagnose()
  }
  $('copy-url').onclick = () => {
    copy(endpoint(),$('endpoint'),'服务地址已复制。')
    diagnose()
  }
  $('copy-file').onclick = () => {
    copy(selected.config.trim(),$('config'),'配置已复制。请合并到现有设置。')
    diagnose()
  }
  $('copy').onclick = () => {
    const command = instructions(selected).command
    copy(value, $('snippet').hidden ? $('endpoint') : $('snippet'),
      command ? '命令已复制。请在终端执行后验证客户端。' : '已复制。请在客户端中粘贴并保存。')
    diagnose()
  }
  $('launch').onclick = () => {
    message('action-note','请在客户端确认安装。未能打开时，可复制地址或下载接入包。')
    diagnose()
  }
  $('kit').onclick = () => {
    message('action-note','解压后可把 INSTALL.txt 发给助手。手动安装请参阅 README.md。')
    diagnose()
  }
  $('run-test').onclick = diagnose
  $('proof').onclick = verifyClient
  render(profiles.get(query.get('agent')) || profiles.get('deepseek-harness'))
  document.querySelector('main > section details[data-address]')?.removeAttribute('open')
  $('setup').hidden = false
}

start().catch(() => {
  message('setup-error','暂时无法加载接入向导，请刷新页面或使用下方手动配置。')
})
