import { checkedCatalog, instructions } from "../domain/connect-profile"
import { native, origin } from "../core"

export { instructions }
export type Profile = {
  id:string, name:string, prompt:string, config:string, file:string, install:string,
  pluginGuide:string, skillGuide:string, sha256:string,
}
export type Catalog = {
  origin:string, profiles:Profile[], release:{version:string,notes:string,signingKey?:string},
}
export type Stage = {title:string, state:"running"|"ok"|"failed", info:string}
const order = ["codex","claude-code","cursor","chatgpt","gemini-cli","vscode-copilot",
  "deepseek-harness","openclaw","opencode","qoder-ide","qoder-cli","workbuddy"]
export function clients(list:Profile[],query:string) {
  const normalize = (s:string) => s.toLowerCase().replace(/[^a-z0-9]/g,"")
  const q = normalize(query)
  if(query.trim() && !q)return []
  const rank = (p:Profile) => order.indexOf(p.id)+1 || Infinity
  return list.filter(p => [p.name,p.id].some(name => normalize(name).includes(q))).sort((a,b)=>rank(a)-rank(b))
}

// No Symbia cookie, account, private data, or connection secret is needed for
// any of the diagnostic requests. Only app-owned relative paths are fetched.
async function request(path:string, signal:AbortSignal, body?:object, version?:string):Promise<any> {
  signal.throwIfAborted()
  const headers:Record<string,string> = {}
  if (native) headers["X-Symbia-Native"]="1"
  if (body) headers["Content-Type"]="application/json"
  if (path==="/mcp") headers.Accept="application/json, text/event-stream"
  if (version) headers["MCP-Protocol-Version"]=version
  const res = await fetch(origin+path,{method:body?"POST":"GET",credentials:"omit",cache:"no-store",redirect:"error",
    signal,headers,body:body?JSON.stringify(body):undefined})
  if(!res.ok)throw new Error(res.status===429?"请求较频繁，请稍等一分钟再试。":"服务返回 HTTP "+res.status+"，请检查站点和反向代理。")
  const data = res.status===202?null:await res.json()
  signal.throwIfAborted()
  return data
}

export async function loadCatalog(resource:string,cancel:AbortSignal):Promise<Catalog> {
  const signal = AbortSignal.any([cancel,AbortSignal.timeout(10000)])
  const data = checkedCatalog(await request("/connect/profiles",signal))
  // The web preview is a proxy. Compare the official address against the
  // backend's resource, never against the preview port or supplied route.
  if (!resource || data.origin+"/mcp" !== resource)
    throw new Error("本站服务地址与接入配置不一致，请刷新页面后重试。")
  return data
}

function requireResult(ok:unknown,message:string) { if(!ok) throw new Error(message) }

export async function checkService(catalog:Catalog,cancel:AbortSignal,report:(stage:Stage)=>void) {
  const signal = AbortSignal.any([cancel,AbortSignal.timeout(15000)])
  const version = "2025-11-25"
  let phase = ""
  function update(state:Stage["state"],info:string) {
    cancel.throwIfAborted()
    report({title:phase,state,info})
  }
  async function rpc(id:number|undefined,method:string,params:object) {
    const response = await request("/mcp",signal,{jsonrpc:"2.0",id,method,params},method==="initialize"?undefined:version)
    if(id===undefined) {
      requireResult(response===null,"初始化通知未被接受。")
      return
    }
    requireResult(response?.jsonrpc==="2.0" && response.id===id && response.result && !response.result.isError,
      "未收到预期的 MCP 响应，请检查服务版本。")
    return response.result
  }
  try {
    phase="协议握手"; update("running","连接中")
    const init = await rpc(1,"initialize",{protocolVersion:version,capabilities:{},clientInfo:{name:"symbia-setup",version:"1"}})
    requireResult(init.serverInfo?.name==="symbia" && init.protocolVersion===version && init.capabilities?.tools,
      "请核对 MCP 服务器地址和协议版本。")
    await rpc(undefined,"notifications/initialized",{})
    update("ok","通过")
    phase="工具发现"; update("running","读取中")
    const {tools} = await rpc(2,"tools/list",{})
    requireResult(Array.isArray(tools)&&tools.some(t=>t.name==="search_knowledge"),"没有找到检索工具。")
    update("ok",tools.length+" 项可用")
    phase="接入服务版本"; update("running","核对中")
    requireResult(tools.some((t:any)=>t.name==="get_symbia_capabilities"),"本站 MCP 缺少版本查询工具，请联系管理员更新服务。")
    const meta = await rpc(3,"tools/call",{name:"get_symbia_capabilities",arguments:{}})
    requireResult(meta.structuredContent?.integrationVersion===catalog.release.version,"本站 MCP 与接入包版本不一致，请刷新后重试。")
    update("ok","v"+catalog.release.version)
    phase="实时工作流"; update("running","核对中")
    requireResult(["get_symbia_workflow","read_symbia"].every(name=>tools.some((t:any)=>t.name===name)),
      "本站缺少工作流或公开读取入口，请联系管理员更新服务。")
    const {structuredContent:workflow} = await rpc(4,"tools/call",{name:"get_symbia_workflow",arguments:{}})
    requireResult(workflow?.workflowVersion && workflow.workflowVersion===meta.structuredContent.workflowVersion &&
      workflow.toolsetHash && workflow.toolsetHash===meta.structuredContent.toolsetHash &&
      Array.isArray(workflow.publicReads) && workflow.publicReads.some((r:any)=>r.name==="search_knowledge" && r.inputSchema),
      "本站工作流和公开工具目录不一致，请稍后重试。")
    update("ok","目录可用")
    phase="固定入口检索"; update("running","查询中")
    const found = await rpc(5,"tools/call",{name:"read_symbia",arguments:{operation:"search_knowledge",input:{query:"symbia"}}})
    const guide = found.structuredContent?.symbiaGuide
    requireResult(Array.isArray(found.structuredContent?.items) && guide?.workflowVersion===workflow.workflowVersion &&
      Array.isArray(guide.steps) && guide.steps.length>0,"检索未返回当前工作流，请核对社区服务版本。")
    update("ok","已收到工作流")
    phase="账号授权入口"; update("running","检查中")
    const resource = await request("/.well-known/oauth-protected-resource/mcp",signal)
    const auth = await request("/.well-known/oauth-authorization-server/oauth",signal)
    const issuer = catalog.origin+"/oauth"
    requireResult(resource.resource===catalog.origin+"/mcp" && resource.authorization_servers?.includes(issuer) &&
      auth.issuer===issuer && auth.authorization_endpoint===issuer+"/authorize" && auth.token_endpoint===issuer+"/token" &&
      auth.registration_endpoint===issuer+"/register" && auth.code_challenge_methods_supported?.includes("S256"),
      "授权地址或 PKCE 配置不匹配，请联系站点管理员。")
    update("ok","授权入口正常")
  } catch (err) {
    update("failed","未通过")
    if (signal.aborted) throw new Error("连接超时，请确认服务在线后重试。")
    if(err instanceof TypeError || err instanceof SyntaxError) throw new Error("无法访问 MCP 服务，请检查网络和反向代理。")
    throw err
  }
}

function wait(signal:AbortSignal) {
  signal.throwIfAborted()
  return new Promise<void>((resolve,reject)=>{
    function stop(){clearTimeout(timer);reject(signal.reason)}
    const timer = setTimeout(()=>{signal.removeEventListener("abort",stop);resolve()},2500)
    signal.addEventListener("abort",stop,{once:true})
  })
}

// This single-use challenge identifies a public test query only. No API
// key or OAuth token is ever copied, persisted, or sent to a client.
export async function verifyClient(cancel:AbortSignal,challenge:(prompt:string)=>void,waiting:()=>void) {
  cancel.throwIfAborted()
  const code = Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,"0")).join("")
  challenge("请仅调用 Symbia 的 search_knowledge 工具一次，query 参数使用 symbia-check-"+code+
    "。不要改写查询或调用其他工具，告诉我工具是否调用成功。")
  const signal = AbortSignal.any([cancel,AbortSignal.timeout(180000)])
  try {
    const result = await request("/connect/probe",signal,{code})
    requireResult(result?.status==="waiting","无法开始验证，请重新复制测试指令。")
    waiting()
    while(true) {
      await wait(signal)
      const {status} = await request("/connect/probe?code="+code,signal)
      if(status==="seen") return
      requireResult(status==="waiting","验证已过期。请重新复制测试指令。")
    }
  } catch (err) {
    cancel.throwIfAborted()
    if (signal.aborted) throw new Error("等待超时。请确认助手已加载检索工具，再重试。")
    if (err instanceof TypeError || err instanceof SyntaxError) throw new Error("无法获取回执，请检查连接后重试。")
    throw err
  }
}
