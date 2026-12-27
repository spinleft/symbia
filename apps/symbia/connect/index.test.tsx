import {open,test,expect} from 'nsh/test'
const root="http://localhost:4174"
const data={origin:root,release:{version:"1",notes:"sample"},profiles:["codex","cursor","chatgpt"].map(id=>({
 id,name:id,config:root+"/mcp",file:"test",install:"install",prompt:"Test prompt "+root+"/mcp",skillGuide:"skill",pluginGuide:"plugin",sha256:"a".repeat(64)
}))}
for(const width of [1271,390])test("MCP setup, anonymous diagnostics and test receipt at "+width,async()=>{
 const a=await open("../App.tsx",{width,height:1080,clock:{},platform:width>400?"windows":"android",network:{
   "*/api/v1/state":{body:{user:{id:"member",name:"M"},items:[],marks:[],mcpResource:root+"/mcp"}},
   "*/home/recommendations":{body:[]},"*/connect/profiles":{body:data},
   "POST */connect/probe":{body:{status:"waiting"}},"*/connect/probe?*":{body:{status:"seen"}},
   "POST */mcp":r=>{
     const {id}=JSON.parse(r.body!)
     if(!id)return {status:202}
     return {body:{jsonrpc:"2.0",id,result:[
       null,{serverInfo:{name:"symbia"},protocolVersion:"2025-11-25",capabilities:{tools:{}}},
       {tools:[{name:"get_symbia_capabilities"},{name:"search_knowledge"}]},
       {structuredContent:{integrationVersion:"1"}},{structuredContent:{items:[]}}
     ][id]}}
   },
   "*/.well-known/oauth-protected-resource/mcp":{body:{resource:root+"/mcp",authorization_servers:[root+"/oauth"]}},
   "*/.well-known/oauth-authorization-server/oauth":{body:{issuer:root+"/oauth",authorization_endpoint:root+"/oauth/authorize",token_endpoint:root+"/oauth/token",registration_endpoint:root+"/oauth/register",code_challenge_methods_supported:["S256"]}},
 }})
 await a.waitFor("label:个人空间")
 await a.press("label:个人空间")
 await a.press("label:连接 Agent")
 await a.waitFor("label:查看提示词")
 await a.press("label:查看提示词")
 expect(a.shows("text:Test prompt "+root+"/mcp")).toBe(true)
 await a.press("label:手动配置")
 await a.press("label:连接遇到问题？检查本站服务")
 expect(a.shows("text:开始自检")).toBe(true)
 await a.press("label:开始自检")
 await a.waitFor("text:授权入口正常")
 await a.press("label:复制测试指令")
 await a.waitUntil(()=>a.texts().some(t=>t.includes("已收到测试查询")))
 for(const r of a.requests().filter(r=>/\/(?:mcp|connect|\.well-known)/.test(r.url))){
   expect(Object.keys(r.headers).some(k=>/^(?:cookie|authorization|x-symbia-account)$/i.test(k))).toBe(false)
 }
 if(width>400){
   await a.press("label:cursor")
   await a.waitFor("text:在 cursor 中安装")
   await a.press("label:chatgpt")
   await a.waitUntil(()=>a.texts().some(t=>t.includes("云端客户端")))
 }
})
