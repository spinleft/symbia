import {expect, open, test} from 'nsh/test'

const member={id:'member',name:'一舟',bio:'阅读和思考'}
const example={
  items:[],marks:[],users:[member],user:member,experienceMode:'manual',demo:true,
  connections:[{id:'demo',name:'内置模型',provider:'demo',spent:0,ready:true,models:['demo-test']}],
  interactiveConnection:{models:['private-interactive'],monthlyLimit:100},tokens:[],
}
async function preferences(width:number, extra:Record<string,unknown>={}) {
  const app=await open('../App.tsx',{width,height:1500,network:{
    '*/api/v1/state':{body:{...example,...extra}},
    '*/home/recommendations':{body:[]},
    '*/home/profile':{body:{user:member}},
    'POST */home/profile':{body:{user:{...member,name:'新用户'}}},
    '*/home/knowledge-rule':{body:{available:true,firstRun:true,historyCount:4,enabled:false}},
    'POST */home/knowledge-rule':{body:{available:true,enabled:true,connectionId:'demo',model:'demo-test'}},
    '*/api/v1/automations':{body:{enabled:true,projects:[{name:'读书会',id:'book',sources:[
      {id:'source',title:'共读',kind:'step',body:'共读资料'},
    ]}],rules:[],jobs:[]}},
    'POST */api/v1/tokens':{body:{token:'one-time-test-value'}},
    'POST */api/v1/rules/preview':{body:{previewId:'preview',provider:'demo',sources:[],reservation:.05,unit:'usd'}},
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
  await app.press('进入社区')
  await app.waitFor('帖子排序')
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
  const app=await preferences(1200)
  await app.press('模型与助手')
  await app.waitFor('授权并开启')
  expect(app.texts().join('')).toContain('已有的 4 条资料')
  expect(app.requests().filter(r=>r.method==='POST')).toEqual([])
  await app.press('我同意按上述范围自动整理')
  await app.press('授权并开启')
  await app.waitFor('已授权')
  const post=app.requests().find(r=>r.method==='POST' && r.url.endsWith('/home/knowledge-rule'))
  expect(JSON.parse(post?.body || '{}')).toEqual({enabled:true,confirmed:true,connectionId:'demo',model:'demo-test'})
  expect(app.requests().some(r=>r.url.endsWith('/automations'))).toBe(false)
  await app.press('项目自动化')
  await app.waitFor('新建项目')
})

test('an access token needs explicit scopes and review and is erased after dismissal',async()=>{
  const app=await preferences(1200)
  await app.press('模型与助手')
  await app.press('添加助手')
  await app.press('创建访问令牌')
  await app.type('设备或助手名称','手帐')
  await app.press('读取任务')
  await app.press('核对权限')
  expect(app.requests().filter(r=>r.method==='POST')).toEqual([])
  await app.press('确认创建令牌')
  await app.waitFor('one-time-test-value')
  const post=app.requests().find(r=>r.method==='POST' && r.url.endsWith('/tokens'))
  expect(JSON.parse(post?.body || '{}')).toEqual({name:'手帐',space:'personal',scopes:['tasks']})
  await app.press('完成')
  expect(app.texts()).not.toContain('one-time-test-value')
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
