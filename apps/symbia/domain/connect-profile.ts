// Only the public site catalog supplies endpoints, prompts or download IDs.
// In particular, never interpolate the current URL into a shell command.
export function guideUrl(origin:string, id:string) {
  return origin + "/connect/" + id + ".txt"
}

function validPrompt(prompt:string, expectedUrl:string) {
  const links = prompt.match(/\S*https?:\/\/\S*/gi)
  return !/[\r\n]/.test(prompt) && links?.length===1 && links[0]===expectedUrl
}

export function checkedCatalog(data:any) {
  const {origin,profiles,release} = data || {}
  let url
  try { url = new URL(origin) } catch {}
  if (!url || !/^https?:\/\/(?:[a-z0-9.-]+|\[[a-f\d:]+\])(?::\d+)?$/i.test(origin) ||
      url.origin !== origin || (url.protocol === 'http:' && !['localhost','127.0.0.1','[::1]'].includes(url.hostname))) {
    throw new Error('当前站点地址无法生成配置。请使用 HTTPS 站点或本机回环地址。')
  }
  const valid = (p:any) => /^[a-z][a-z0-9-]*$/.test(p?.id || '') && /^[a-f\d]{64}$/.test(p.sha256)
    && ['name','prompt','config','file','install','skillGuide','pluginGuide'].every(k => typeof p[k] === 'string' && p[k].trim())
    && p.config.includes(origin + '/mcp') && validPrompt(p.prompt,guideUrl(origin,p.id))
  if (!release?.version || !Array.isArray(profiles) || !profiles.length || !profiles.every(valid) ||
      new Set(profiles.map((p:any) => p.id)).size !== profiles.length) {
    throw new Error('本站接入包版本或校验信息不完整，请刷新页面重试。')
  }
  return data
}

function installer(id:string, url:string) {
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

export function instructions(profile:{id:string,name:string,config:string,install:string},origin:string) {
  const {id, name} = profile
  const url = origin + '/mcp'
  const link = installer(id, url)
  const client = id === 'vscode-copilot' ? 'VS Code' : name
  const local = origin.startsWith('http:')
  if (link) return {
    link, kind: '快速安装', heading: '确认服务地址', label: '在 ' + client + ' 中安装并自检',
    help: '浏览器会请求打开 ' + client + '。请核对 symbia 的地址并确认安装。已有同名服务时，请更新原配置。'
  }
  const commands:Record<string,string[]> = {
    codex: ['codex mcp add symbia --url ',
      '用 codex mcp list 核对服务名。申请额外权限时，请使用「快速接入」完整指南中带 --scopes 的登录命令。'],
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
      '在允许自定义 MCP 的工作区添加应用，填写 MCP 服务地址。') +
      (local ? ' 当前是本机地址，云端客户端需要可访问的 HTTPS 站点。' : '')
  }
  const hints:Record<string,string> = {
    'deepseek-harness': '将 YAML 列表项合并到 Harness 的插件列表。也可以在 MCP 设置中添加 Streamable HTTP 服务并填入地址。',
    'qoder-cli': '合并到 ~/.qoder/settings.json 的 mcpServers 中，再运行 qoder mcp list 检查。',
    openclaw: '合并到网关的 mcp.servers 中，用 openclaw mcp doctor symbia --probe 核对。',
    opencode: '合并到项目 opencode.json 的 mcp.servers 中，然后重载配置。'
  }
  return {kind: '配置文件', heading: '添加 MCP 服务', label: '复制配置并自检',
    text: profile.config.trim(), help: hints[id] || profile.install}
}
