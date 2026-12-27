import {expect, open, test, type StubRequest} from 'nsh/test'
import {availableModels} from './agent'

const member={id:'member',name:'一舟',bio:'阅读和思考'}
const example={
  items:[],marks:[],users:[member],user:member,experienceMode:'manual',demo:true,
  connections:[{id:'demo',name:'内置模型',provider:'demo',spent:0,ready:true,models:['demo-test']}],
  interactiveConnection:{models:['private-interactive'],monthlyLimit:100},tokens:[],
}
const first={owner:member.id,available:true,firstRun:true,historyCount:4,enabled:false}
const started={...first,firstRun:false,enabled:true,connectionId:'demo',model:'demo-test',mode:'demo',ruleRevision:'r1'}
async function preferences(width:number, extra:Record<string,unknown>={},rule?:{
  read:()=>any, write?:(request:StubRequest)=>any
}) {
  const app=await open('../App.tsx',{width,height:1500,...(rule?{clock:{}}:{}),network:{
    '*/api/v1/state':{body:{...example,...extra}},
    '*/home/recommendations':{body:[]},
    '*/home/profile':{body:{user:member}},
    'POST */home/profile':{body:{user:{...member,name:'新用户'}}},
    '*/home/knowledge-rule':()=>({body:rule?.read()??first}),
    'POST */home/knowledge-rule':(request:StubRequest)=>rule?.write?.(request)??{body:started},
    '*/api/v1/automations':{body:{enabled:true,projects:[{name:'读书会',id:'book',sources:[
      {id:'source',title:'共读',kind:'step',body:'共读资料'},
    ]}],rules:[],jobs:[]}},
    'POST */api/v1/tokens':{body:{token:'one-time-test-value'}},
    'POST */api/v1/rules/preview':req=>({body:{previewId:'preview',provider:'demo',sources:[],reservation:.05,
      unit:'usd',monthlyLimit:JSON.parse(req.body!).monthlyLimit}}),
    'POST */api/v1/rules':{body:{id:'created'}},
    'POST */api/v1/connections':{body:{}},
    'POST */api/v1/connections/personal-deepseek/budget':{body:{}},
    'POST */api/v1/connections/model-a/disconnect':{body:{}},
  }})
  await app.waitFor('个人空间')
  await app.press('个人空间')
  await app.press('设置')
  await app.waitFor('昵称')
  return app
}

test('settings keeps an unsaved profile edit, then saves text without overwriting the avatar',async()=>{
  const app=await preferences(390)
  await app.clear('昵称')
  await app.type('昵称','新用户')
  await app.press('经验保存')
  await app.press('不保留新经验')
  expect(app.texts().join('')).toContain('暂停个人自动化')
  await app.press('个人资料')
  await app.waitFor('新用户')
  expect(app.requests().filter(r=>r.method==='POST')).toEqual([])
  await app.press('保存修改')
  const post=app.requests().find(r=>r.method==='POST' && r.url.endsWith('/home/profile'))
  expect(JSON.parse(post?.body || '{}')).toEqual({name:'新用户',bio:member.bio})
})

test('first login walks through profile and privacy without granting anything by default',async()=>{
  const user={...member,id:'alice'}
  let signedIn=false
  const app=await open('../App.tsx',{width:390,height:1100,network:{
    '*/api/v1/state':()=>({body:{...example,users:[user],user:signedIn?user:null}}),
    '*/home/recommendations':{body:[]},
    'POST */api/v1/auth/demo':()=>{signedIn=true;return {body:{}}},
    '*/home/profile':{body:{user}},
  }})
  await app.waitFor('发布')
  await app.press('发布')
  await app.press('一舟 · @alice')
  await app.waitFor('昵称')
  await app.press('下一步')
  await app.waitFor('经验保存方式')
  await app.press('下一步')
  await app.waitFor('查看接入方法')
  await app.press('返回原页面')
  await app.waitFor('个人空间')
  // The editor owns the screen on /new and hides the header's publish action.
  expect(app.texts()).not.toContain('发布')
  expect(app.texts()).not.toContain('登录共栖社区')
  expect(app.requests().filter(r=>r.method==='POST').map(r=>r.url.split('/').pop())).toEqual(['demo'])
})

const sample='iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAI0lEQVR4nGP4wMV1R9xoX1RKRUUAQ1RKXlTKNDndqGcfTgAAf5gKqYfv5WIAAAAASUVORK5CYII='
test('profile only opens the photo picker on request and discards a cancelled crop',async()=>{
  const app=await preferences(390)
  expect(app.picks()).toEqual([])
  await app.press('更换头像')
  expect(app.picks()[0].kind).toBe('images')
  app.onPick(()=>[{name:'sample.png',type:'image/png',data:Buffer.from(sample,'base64')}])
  await app.press('选择头像图片')
  await app.waitFor('使用头像')
  await app.press('放大')
  await app.press('重置')
  await app.press('取消')
  expect(app.texts().includes('撤销修改')).toBe(false)
  expect(app.requests().filter(r=>r.method==='POST')).toEqual([])
})

test('automatic knowledge requires consent and never uses the interactive-only connection',async()=>{
  const app=await preferences(1200,{experienceRevision:'17'})
  await app.press('模型与助手')
  await app.waitFor('授权并开启')
  expect(app.texts().join('')).toContain('已有的 4 条资料')
  expect(app.texts().join('')).toContain('仅供手动临时使用')
  expect(app.texts().join('')).toContain('演示模型 · demo-test')
  expect(app.texts().join('')).toContain('不向外部服务发送资料，不扣费')
  expect(app.enabled('授权并开启')).toBe(false)
  expect(app.requests().filter(r=>r.method==='POST')).toEqual([])
  await app.press('我同意按上述范围自动整理')
  await app.press('授权并开启')
  await app.waitFor('已授权')
  const post=app.requests().find(r=>r.method==='POST' && r.url.endsWith('/home/knowledge-rule'))
  expect(JSON.parse(post?.body || '{}')).toEqual({enabled:true,confirmed:true,connectionId:'demo',model:'demo-test',
    experienceRevision:'17',ruleRevision:'',firstRun:true,historyCount:4})
  expect(app.requests().some(r=>r.url.endsWith('/automations'))).toBe(false)
  await app.press('项目自动化')
  await app.waitFor('新建项目')
})

const managed={id:'personal-deepseek',provider:'personal-deepseek',name:'托管额度',unit:'tokens',ready:true,
  managed:true,host:'test.example.com',reservation:200,monthlyLimit:800,maxMonthlyLimit:2000,spent:600,
  settingsVersion:'v1',models:['alpha','beta']}
const live={demo:false,interactiveConnection:null,connections:[managed]}
const consent='我同意按上述范围自动整理'

test('automation excludes temporary connections and enforces the remaining monthly allowance',()=>{
  const state={...live,connections:[managed,{...managed,interactiveOnly:true},{...managed,id:'local-interactive'},
    {...managed,ready:false},{...managed,monthlyLimit:null},{...managed,spent:601},...example.connections]}
  expect(availableModels(state).map(o=>o.model)).toEqual(['alpha','beta'])
  expect(availableModels(state,false).some(o=>o.connection.interactiveOnly || o.connection.id==='local-interactive')).toBe(false)
  const unlimited={...managed,monthlyLimit:'unlimited',spent:120000}
  expect(availableModels({...live,connections:[unlimited]}).map(o=>o.model)).toEqual(['alpha','beta'])
})

test('unlimited monthly spending is explicit and still requires a versioned setting change',async()=>{
  const app=await preferences(390,{...live,connections:[{...managed,maxMonthlyLimit:'unlimited'}]})
  await app.press('模型与助手')
  await app.press('托管额度')
  await app.press('使用无限配额')
  expect(app.texts().join('')).toContain('不设月度上限')
  expect(app.requests().some(r=>r.method==='POST')).toBe(false)
  await app.press('保存设置')
  const post=app.requests().find(r=>r.method==='POST' && r.url.endsWith('/personal-deepseek/budget'))
  expect(JSON.parse(post?.body || '{}')).toEqual({settingsVersion:'v1',enabled:true,monthlyLimit:'unlimited'})
})

test('an unlimited rule sends the same explicit grant for preview and confirmation',async()=>{
  const app=await preferences(1200)
  for(const step of ['模型与助手','项目自动化','读书会','新建规则','规则使用无限配额','预览规则']) await app.press(step)
  await app.waitFor('确认授权并启用')
  expect(app.texts().join('')).toContain('使用无限配额')
  await app.press('确认授权并启用')
  const posts=app.requests().filter(r=>r.method==='POST' && r.url.includes('/rules'))
  expect(posts.map(p=>JSON.parse(p.body!).monthlyLimit)).toEqual(['unlimited','unlimited'])
})

test('a tightened operator cap can replace a previously unlimited grant without changing the effective number',async()=>{
  const app=await preferences(390,{...live,connections:[{...managed,monthlyLimit:2000,requestedUnlimited:true}]})
  await app.press('模型与助手')
  await app.press('托管额度')
  expect(app.texts().join('')).toContain('当前受站点上限约束')
  expect(app.texts()).not.toContain('使用无限配额')
  await app.press('保存设置')
  const post=app.requests().find(r=>r.method==='POST' && r.url.endsWith('/personal-deepseek/budget'))
  expect(JSON.parse(post?.body || '{}').monthlyLimit).toBe(2000)
})

test('live consent follows the chosen model and scope, then polls history and incremental progress',async()=>{
  const granted={...started,mode:'live',connectionId:managed.id,model:'beta',provider:managed.provider}
  let rule:any=first
  const app=await preferences(390,live,{read:()=>rule,write:()=>{
    rule={...granted,pending:2,historySucceeded:1,historyPending:2,historyInvalidated:1}
    return {body:rule}
  }})
  await app.press('模型与助手')
  await app.waitFor('授权并开启')
  expect(app.texts().join('')).toContain('单次预留 200 Token')
  expect(app.texts().join('')).toContain('私人经验')
  await app.press(consent)
  await app.press('自动整理使用的模型')
  await app.press('真实模型 · beta · 托管额度 · test.example.com')
  expect(app.enabled('授权并开启')).toBe(false)
  await app.press(consent)
  await app.press('授权并开启')
  await app.waitFor('整理中')
  expect(app.texts().join('')).toContain('首扫成功 1 / 4')
  expect(app.texts().join('')).toContain('首扫已失效 1')
  rule={...granted,pending:0,historySucceeded:3,historyInvalidated:1,incrementalSucceeded:2}
  await app.wait(5100)
  await app.waitFor('已授权')
  expect(app.texts().join('')).toContain('增量成功 2')
  const posts=app.requests().filter(r=>r.method==='POST')
  expect(posts.length).toBe(1)
  expect(JSON.parse(posts[0].body!)).toEqual({enabled:true,confirmed:true,connectionId:managed.id,model:'beta',
    settingsVersion:'v1',ruleRevision:'',firstRun:true,historyCount:4})
})

test('paused and stale grants can be revoked, and a stale confirmation cannot revoke a replacement',async()=>{
  let rule:any={...started,pending:2,pausedForBudget:true}
  const app=await preferences(1200,{},{
    read:()=>rule,write:()=>({body:{...first,firstRun:false,historyCount:0}})
  })
  await app.press('模型与助手')
  await app.waitFor('额度不足')
  await app.wait(5500)
  expect(app.requests().filter(r=>r.url.endsWith('/knowledge-rule')).length).toBe(1)
  await app.press('撤销自动整理授权')
  await app.waitFor('确认撤销')
  expect(app.texts().join('')).toContain('阻止迟到结果写入')
  rule={...rule,ruleRevision:'r2',available:false,enabled:false}
  await app.press('刷新整理状态')
  await app.waitFor('站点暂停')
  expect(app.shows('确认撤销')).toBe(false)
  await app.press('撤销自动整理授权')
  expect(app.requests().filter(r=>r.method==='POST')).toEqual([])
  await app.press('确认撤销')
  await app.waitFor('已撤销授权')
  const request=app.requests().find(r=>r.method==='POST')!
  expect(JSON.parse(request.body!)).toEqual({enabled:false,ruleRevision:'r2'})
  expect(app.texts().join('')).toContain('重新授权只处理之后')
  expect(app.enabled('授权并开启')).toBe(false)
})

test('another owner’s grant is never displayed or authorized, and a changed first scan requires fresh consent',async()=>{
  let rule:any={...started,owner:'other',model:'wrong-account-model'}
  const app=await preferences(390,{},{
    read:()=>rule,write:()=>{rule={...first,historyCount:7};return {status:409,body:{error:'changed'}}}
  })
  await app.press('模型与助手')
  await app.waitFor('状态未知')
  expect(app.texts().join('')).not.toContain('wrong-account-model')
  expect(app.shows('授权并开启')).toBe(false)
  rule=first
  await app.press('重新读取')
  await app.waitFor('授权并开启')
  await app.press(consent)
  await app.press('授权并开启')
  await app.wait(150)
  expect(app.texts().join('')).toContain('已有的 7 条资料')
  expect(app.enabled('授权并开启')).toBe(false)
  expect(app.requests().filter(r=>r.method==='POST')).toHaveLength(1)
})

test('an access token needs explicit scopes and review and is erased after dismissal',async()=>{
  const app=await preferences(1200)
  await app.press('模型与助手')
  await app.press('添加助手')
  await app.press('创建访问令牌')
  expect(app.texts()).not.toContain('经验空间')
  await app.type('设备或助手名称','手帐')
  await app.press('读取任务')
  await app.press('核对权限')
  expect(app.requests().filter(r=>r.method==='POST')).toEqual([])
  await app.press('确认创建令牌')
  await app.waitFor('one-time-test-value')
  const post=app.requests().find(r=>r.method==='POST' && r.url.endsWith('/tokens'))
  expect(JSON.parse(post?.body || '{}')).toEqual({name:'手帐',scopes:['tasks']})
  await app.press('完成')
  expect(app.texts()).not.toContain('one-time-test-value')
})

test('personal library access review explains the full read grant separately from conditional writes',async()=>{
  const app=await preferences(390,{tokens:[{name:'笔记助手',id:'a',scopes:['experience:read','experience:write']}]})
  await app.press('经验保存')
  expect(app.texts().join('')).toContain('1 项读取授权、1 项写入授权')
  await app.press('自动私密保存')
  expect(app.texts().join('')).toContain('已有写入授权的助手可直接保存经验')
  expect(app.texts().join('')).toContain('撤销知识自动整理授权')
  await app.press('核对或撤销授权')
  await app.press('笔记助手')
  expect(app.texts().join('')).toContain('可以检索你的全部个人经验')
  expect(app.texts().join('')).toContain('写入权限将在开启')
  expect(app.requests().filter(r=>r.method==='POST')).toEqual([])
})

test('privacy saves verify the server mode and revision and recover from a concurrent change',async()=>{
  let mode='manual', revision='3', posts=0
  const app=await open('../App.tsx',{width:390,height:1300,network:{
    '*/api/v1/state':()=>({body:{...example,experienceMode:mode,experienceRevision:revision}}),
    '*/home/recommendations':{body:[]},
    '*/home/profile':{body:{user:member}},
    'POST */api/v1/experiences/mode':()=>{
      if (++posts===1) return {body:{}}
      if (posts===2) {
        mode='off'
        revision='4'
        return {status:409,body:{error:'Privacy settings changed'}}
      }
      mode='manual'
      revision='5'
      return {body:{mode,experienceRevision:revision}}
    },
  }})
  await app.waitFor('个人空间')
  await app.press('个人空间')
  await app.press('设置')
  await app.press('经验保存')
  await app.press('自动私密保存')
  await app.press('保存设置')
  await app.waitFor('未能确认保存结果，请刷新后核对当前设置。')
  expect(app.texts()).not.toContain('设置已保存')
  await app.press('保存设置')
  await app.waitFor('隐私设置已在其他页面更改，请核对当前设置后重试。')
  expect(app.enabled('保存设置')).toBe(false)
  expect(app.texts().join('')).toContain('当前设置为「不保留新经验」')
  await app.press('手动保存')
  await app.press('保存设置')
  await app.waitFor('设置已保存')
  expect(app.enabled('保存设置')).toBe(false)
  expect(app.requests().filter(r=>r.method==='POST').map(r=>JSON.parse(r.body!))).toEqual([
    {mode:'private',experienceRevision:'3'},{mode:'private',experienceRevision:'3'},
    {mode:'manual',experienceRevision:'4'},
  ])
})

test('rules require a server preview before authorization',async()=>{
  const app=await preferences(1200)
  await app.press('模型与助手')
  await app.press('项目自动化')
  await app.waitFor('读书会')
  await app.press('读书会')
  await app.press('新建规则')
  await app.type('每月上限','5')
  await app.press('预览规则')
  await app.waitFor('确认授权并启用')
  expect(app.texts().join('')).toContain('由内置演示模型模拟处理，不扣费')
  expect(app.requests().some(r=>r.url.endsWith('/rules'))).toBe(false)
  await app.press('确认授权并启用')
  const post=app.requests().find(r=>r.method==='POST' && r.url.endsWith('/rules'))
  expect(JSON.parse(post?.body || '{}')).toMatchObject({
    confirmed:true,previewId:'preview',connectionId:'demo',model:'demo-test',projectId:'book',action:'weekly',monthlyLimit:5,
  })
})

test('custom HTTPS endpoints are normalized and changing a destination clears the old credential',async()=>{
  const app=await preferences(1200,{demo:false,modelProviders:[],connections:[],customModelsEnabled:true,interactiveConnection:null})
  await app.press('模型与助手')
  await app.press('添加连接')
  await app.press('模型提供商')
  await app.press('自定义')
  await app.type('自定义 URL','https://test.example.com/v1')
  await app.type('模型 ID','example')
  await app.type('每月上限（美元）','6')
  await app.type('API Key','dummy-one')
  await app.clear('自定义 URL')
  await app.type('自定义 URL','https://another.example.com')
  await app.type('API Key','dummy-two')
  await app.press('保存到服务器')
  const post=app.requests().find(r=>r.method==='POST' && r.url.endsWith('/connections'))
  expect(JSON.parse(post?.body || '{}')).toMatchObject({
    provider:'custom',endpoint:'https://another.example.com/v1/chat/completions',monthlyLimit:6,model:'example',key:'dummy-two',maxCost:.05,
  })
})

test('custom connections retain a finite reservation even with an explicit unlimited monthly allowance',async()=>{
  const app=await preferences(1200,{demo:false,modelProviders:[],connections:[],customModelsEnabled:true,interactiveConnection:null})
  for (const step of ['模型与助手','添加连接','模型提供商','自定义']) await app.press(step)
  await app.type('自定义 URL','https://test.example.com/v1')
  await app.type('模型 ID','example')
  await app.press('使用无限配额')
  expect(app.texts().join('')).toContain('仍会产生费用')
  await app.type('API Key','dummy-key')
  await app.press('保存到服务器')
  const post=app.requests().find(r=>r.method==='POST' && r.url.endsWith('/connections'))
  expect(JSON.parse(post?.body || '{}')).toMatchObject({provider:'custom',monthlyLimit:'unlimited',maxCost:.05})
})

test('managed budget is versioned and disconnect requires a second confirmation',async()=>{
  const app=await preferences(1200,{demo:false,interactiveConnection:null,connections:[
    {id:'personal-deepseek',name:'额度',ready:true,managed:true,reservation:200,monthlyLimit:5000,maxMonthlyLimit:9000,
      unit:'tokens',spent:0,settingsVersion:'v3',models:['ab']},
    {id:'model-a',name:'自有连接',ready:true,monthlyLimit:3,spent:0,models:['cd']},
  ]})
  await app.press('模型与助手')
  await app.press('额度')
  await app.clear('每月 Token 上限')
  await app.type('每月 Token 上限','6000')
  await app.press('保存设置')
  const post=app.requests().find(r=>r.method==='POST' && r.url.endsWith('/personal-deepseek/budget'))
  expect(JSON.parse(post?.body || '{}')).toEqual({settingsVersion:'v3',enabled:true,monthlyLimit:6000})
  await app.press('自有连接')
  await app.press('断开连接')
  expect(app.requests().some(r=>r.url.endsWith('/disconnect'))).toBe(false)
  await app.press('确认断开')
  expect(app.requests().some(r=>r.url.endsWith('/model-a/disconnect'))).toBe(true)
})
