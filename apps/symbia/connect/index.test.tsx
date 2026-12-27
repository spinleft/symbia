import {open,test,expect} from 'nsh/test'
import {checkedCatalog} from '../domain/connect-profile'
const root="http://localhost:4174"
const prompt=(id:string)=>"请按 "+root+"/connect/"+id+".txt 接入 Symbia，主动申请额外权限并做只读验证。"
const data={origin:root,release:{version:"1",notes:"sample"},profiles:["codex","cursor","chatgpt"].map(id=>({
 id,name:id,config:root+"/mcp",file:"test",install:"install",prompt:prompt(id),skillGuide:"skill",pluginGuide:"plugin",sha256:"a".repeat(64)
}))}
test("Setup prompts point only to the selected client's guide on this site",()=>{
 for(const wrong of [prompt("cursor"),prompt("codex").replace(root,"https://other.example"),
    prompt("codex")+" https://other.example",prompt("codex").replace(".txt",".txt?other"),prompt("codex")+"\nmore"]){
   let rejected=false
   try {checkedCatalog({...data,profiles:[{...data.profiles[0],prompt:wrong}]})} catch {rejected=true}
   expect(rejected).toBe(true)
 }
})
for(const width of [1271,390])test("MCP setup, anonymous diagnostics and test receipt at "+width,async()=>{
 const a=await open("../App.tsx",{width,height:1080,clock:{},platform:width>400?"windows":"android",network:{
   "*/api/v1/state":{body:{user:{id:"member",name:"M"},items:[],marks:[],mcpResource:root+"/mcp"}},
   "*/home/recommendations":{body:[]},"*/connect/profiles":{body:data},
   "POST */connect/probe":{body:{status:"waiting"}},"*/connect/probe?*":{body:{status:"seen"}},
   "POST */mcp":r=>{
     const {id,params}=JSON.parse(r.body!)
     if(!id)return {status:202}
     const versions={workflowVersion:"sample",toolsetHash:"catalog"}
     if(id===5)expect(params).toEqual({name:"read_symbia",arguments:{operation:"search_knowledge",input:{query:"symbia"}}})
     return {body:{jsonrpc:"2.0",id,result:[
       null,{serverInfo:{name:"symbia"},protocolVersion:"2025-11-25",capabilities:{tools:{listChanged:false}}},
       {tools:["get_symbia_capabilities","search_knowledge","get_symbia_workflow","read_symbia"].map(name=>({name}))},
       {structuredContent:{integrationVersion:"1",...versions}},
       {structuredContent:{...versions,publicReads:[{name:"search_knowledge",inputSchema:{type:"object"}}]}},
       {structuredContent:{items:[],symbiaGuide:{workflowVersion:"sample",steps:["Check sources"]}}}
     ][id]}}
   },
   "*/.well-known/oauth-protected-resource/mcp":{body:{resource:root+"/mcp",authorization_servers:[root+"/oauth"]}},
   "*/.well-known/oauth-authorization-server/oauth":{body:{issuer:root+"/oauth",authorization_endpoint:root+"/oauth/authorize",token_endpoint:root+"/oauth/token",registration_endpoint:root+"/oauth/register",code_challenge_methods_supported:["S256"]}},
 }})
 await a.waitFor("label:个人空间")
 await a.press("label:个人空间")
 await a.press("label:连接 Agent")
 await a.waitFor("label:复制接入提示词")
 expect(a.shows("text:"+prompt("codex"))).toBe(true)
 expect(a.texts().some(t=>t.includes("请按需勾选，拒绝后仍可搜索公开帖子"))).toBe(true)
 expect(a.shows("label:查看完整指南")).toBe(true)
 await a.press("label:复制接入提示词")
 await a.waitUntil(()=>!a.texts().some(t=>t.includes("已请求复制")||t.includes("已复制，请粘贴")))
 expect(a.requests().some(r=>r.url.endsWith("/connect/codex.txt"))).toBe(false)
 await a.press("label:手动配置")
 expect(a.texts().some(t=>t.includes("--scopes"))).toBe(true)
 await a.press("label:连接遇到问题？检查本站服务")
 expect(a.shows("text:开始自检")).toBe(true)
 await a.press("label:开始自检")
 await a.waitFor("text:授权入口正常")
 expect(a.shows("text:已收到工作流")).toBe(true)
 await a.press("label:复制测试指令")
 await a.waitUntil(()=>a.texts().some(t=>t.includes("已收到测试查询")))
 for(const r of a.requests().filter(r=>/\/(?:mcp|connect|\.well-known)/.test(r.url))){
   expect(Object.keys(r.headers).some(k=>/^(?:cookie|authorization|x-symbia-account)$/i.test(k))).toBe(false)
 }
 if(width>400){
   await a.press("label:cursor")
   await a.waitFor("text:在 cursor 中安装")
   await a.press("label:快速接入")
   await a.waitFor("text:"+prompt("cursor"))
   await a.press("label:chatgpt")
   await a.waitUntil(()=>a.texts().some(t=>t.includes("云端客户端")))
 }
})
