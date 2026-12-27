// Run at the repo root with the seeded demo database on :4174 and the NSH gateway on :4175.
// Get-Content -Raw -Encoding utf8 tools/local/nsh-smoke.test.tsx | .data/nsh-sdk/nsh/bin/nsh.exe test apps/symbia/App.tsx
//
// NSH injects app, open, expect and the async steps wrapper under .nsh/test/.
// Keep live requests out of the app's isolated suite. No login, mutations, model calls,
// experience searches (POST), clipboard, external URLs or test receipts.
const base = "http://127.0.0.1:4175/"
const garden = "用双向链接整理读书笔记，半年后我留下了什么？"
const readPaths = new Set([
  "/api/v1/state", "/api/v1/items/garden", "/api/v1/questions", "/api/v1/proposals", "/api/v1/automations",
  "/api/v1/attempts/alerts", "/home/recommendations", "/home/profile", "/home/insights", "/home/author",
  "/home/knowledge-rule", "/home/claims", "/home/tasks", "/home/inbox", "/connect/profiles",
])
type Screen = typeof app
type Platform = "web" | "windows" | "android"
function readsOnly(page:Screen) {
  const requests = page.requests()
  expect(requests.length>0).toBe(true)
  for(const r of requests) {
    expect(r.method).toBe("GET")
    expect(r.url.startsWith(base)).toBe(true)
    const path = new URL(r.url).pathname
    expect(readPaths.has(path) || path.startsWith("/api/v1/images/")).toBe(true)
  }
  expect(page.openedUrls().length).toBe(0)
  expect(page.texts().some(t=>/暂时无法显示此页|无法连接社区|找不到这个页面|暂时无法完成操作/.test(t))).toBe(false)
}
function calls(page:Screen,path:string) {
  return page.requests().filter(r=>r.url.split("?")[0]===base+path)
}
async function check(platform:Platform,path:string,run:(screen:Screen)=>Promise<void>) {
  const page = await open("../../App.tsx",{
    platform,width:platform==="android"?390:1271,height:1080,network:"live",
    modules:{nsh:{"UrlScheme.url":base+"#/"+path}},
  })
  try {
    await page.waitFor("label:个人空间")
    await run(page)
    readsOnly(page)
    console.log(platform+" /"+path+"   GET × "+page.requests().length)
  } finally { page.dispose() }
}

await app.waitFor("text:"+garden)
readsOnly(app)

// Open the persisted analysis, not the nearby "问问 AI" action.
for(const platform of ["web","windows","android"] as const) {
  await check(platform,"",async page=>{
    await page.waitFor("text:"+garden)
    await page.press("text:"+garden)
    await page.waitFor("id:reader-guide")
    expect(calls(page,"api/v1/items/garden").length).toBe(1)
    await page.press("id:reader-guide")
    await page.waitUntil(()=>page.texts().some(t=>/根据第 \d+ 版正文整理/.test(t)))
    await page.press("id:reader-guide")
    await page.press("id:reader-term-双向链接")
    await page.waitFor("label:收起概念解释")
    await page.press("label:收起概念解释")
  })
}

await check("windows","me/posts",async page=>{
  await page.waitFor("text:@alice")
  await page.waitFor("label:编辑《"+garden+"》")
  await page.press("label:我的收藏")
  await page.waitFor("label:搜索收藏的帖子或作者")
  await page.press("label:列表视图")
  await page.press("label:我的知识")
  // Select a proposition by its evidence counts rather than a particular model's wording.
  const firstStatement = ()=> {
    const rows=page.texts()
    const index=rows.findIndex(t=>/^支持 \d+/.test(t))
    return index<0?"":rows[index+1]
  }
  await page.waitUntil(()=>!!firstStatement())
  await page.press("label:"+firstStatement())
  await page.waitUntil(()=>page.texts().some(t=>/^支持依据\s+[1-9]/.test(t)))
  expect(page.texts().some(t=>/^反驳依据\s+\d+/.test(t))).toBe(true)
  await page.press("label:我的发现")
  await page.press("label:我的提问")
  await page.waitFor("text:提问进展")
  const library=calls(page,"home/insights").map(r=>Object.entries(r.headers)
    .some(([key,value])=>key.toLowerCase()==="x-symbia-library" && value==="knowledge"))
  expect(library).toEqual([true,false])
  await page.press("label:我的 Agent")
  await page.waitFor("label:每周回顾")
  await page.press("label:每周回顾")
  await page.waitFor("label:管理项目自动化")
  await page.press("label:待确认")
  await page.waitFor("text:仅自己可见")
  await page.waitUntil(()=>page.texts().some(t=>/ · 版本 \d+|暂无待确认的草稿|恢复稍后处理的草稿/.test(t)))
  expect(calls(page,"api/v1/proposals").length).toBe(1)
  expect(calls(page,"api/v1/automations").length).toBe(2)
})

await check("android","u/bob",async page=>{
  await page.waitFor("text:@bob")
  expect(calls(page,"home/author").length).toBe(1)
  await page.press("label:观点与依据")
  await page.waitUntil(()=>page.texts().some(t=>t.startsWith("AI 从公开帖子中整理")))
  expect(calls(page,"home/author").length).toBe(2)
  expect(calls(page,"home/insights").length).toBe(0)
})

await check("windows","browse/questions",async page=>{
  await page.waitUntil(()=>page.texts().some(t=>/^(待解决|部分解决|已解决)/.test(t)))
  await page.press("text:社区命题")
  await page.waitUntil(()=>page.texts().some(t=>/^原文 · 第 \d+ 版/.test(t)))
  expect(calls(page,"home/claims").length).toBe(1)
  await page.press("text:社区任务")
  await page.waitFor("text:我的任务")
  await page.waitUntil(()=>calls(page,"home/tasks").length>0)
})

await check("android","notifications",async page=>{
  await page.waitFor("label:全部已读")
  for(const tab of ["未读","互动","关注","助手与系统","全部"])await page.press("label:"+tab)
  await page.waitUntil(()=>calls(page,"home/knowledge-rule").length>0)
})

await check("windows","settings",async page=>{
  await page.waitFor("label:昵称")
  await page.press("label:经验保存")
  await page.waitFor("text:经验保存方式")
  await page.press("label:模型与助手")
  await page.waitFor("text:自动整理我的知识")
  await page.waitFor("text:助手授权")
  expect(calls(page,"home/profile").length).toBe(1)
  expect(calls(page,"home/knowledge-rule").length).toBe(1)
})

await check("android","connect/codex",async page=>{
  await page.waitFor("text:连接 Codex")
  await page.press("label:手动配置")
  await page.waitUntil(()=>page.texts().some(t=>t.startsWith("codex mcp add symbia --url ")))
  expect(calls(page,"connect/profiles").length).toBe(1)
})
