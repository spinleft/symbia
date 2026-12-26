import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'

const origin = new URL(process.env.SYMBIA_READER_TEST_URL)
assert(['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))
const folder = 'target/gpui-workspace'
await mkdir(folder, { recursive: true })
const browser = await chromium.launch({
  channel: process.platform === 'win32' ? 'msedge' : undefined,
  args: ['--enable-unsafe-swiftshader', '--disable-features=Vulkan'],
})
const page = await browser.newPage({ viewport: { width: 1180, height: 870 } })
const state = {
  user: { id: 'tester', name: 'Test member', role: 'admin', banned: false },
  instanceId: 'workspace-test',
  items: [],
  notifications: [],
  marks: [],
  experienceMode: 'manual',
  demo: true,
  answersReady: true,
  modelProviders: [
    {
      id: 'mock',
      name: '测试连接',
      endpoint: 'https://example.invalid/test',
      maxCost: 0.08,
    },
  ],
  connections: [
    {
      id: 'personal-deepseek',
      provider: 'test',
      name: '演示模型',
      ready: true,
      managed: true,
      host: 'example.invalid',
      settingsVersion: 'ver-7',
      monthlyLimit: 100000,
      maxMonthlyLimit: 120000,
      reservation: 1000,
      unit: 'tokens',
      spent: 0,
      models: ['mock'],
    },
  ],
  tasks: [],
  tokens: [],
}
const writes = []
const proposals = [
  {
    id: 'reply', target: {action:'answer', itemId:'q1', version:3, questionId:'topic-a'},
    targetTitle: '如何记录数据？', publicPayload: {body:'先记录对照组。'},
  },
  {
    id: 'article', target: {action:'article'},
    publicPayload: {
      title:'测量笔记', body:'对照组样本较少。', conditions:'重复五次', questions:['如何复验？'],
      links:[{target:'mine',version:2,purpose:'evidence',note:'方法来源'}],
    },
  },
  {
    id: 'counter', target: {action:'feedback',itemId:'i',version:4,claimId:'claim-b',claimVersion:2},
    targetTitle:'重复可降低误差', publicPayload: {outcome:'challenge',body:'偏差仍然存在。'},
  },
  {
    id: 'report', target:{action:'practice'}, publicPayload:{
      title:'改变记录频率', summary:'每次间隔两秒', conditions:'相同环境', outcome:'partial',
    },
  },
].map(row => ({
  revision:3,status:'pending',space:'lab_2',client:'入口甲',reason:'仅我可见 <b>说明</b>',
  createdAt:'2026-12-26',expiresAt:'2027-01-26',...row,
}))
let staleArticle = true
let searched
let conflict = false
page.setDefaultTimeout(7000)
page.on('pageerror', (e) => console.log('pageerror', e.message.slice(0, 400)))
page.on('console', (m) => {
  if (m.type() === 'error') console.log(m.text().slice(0, 400))
})
const box = page.locator('dialog#symbia-tools')
const button = (label) => box.getByRole('button', { name: label, exact: true }).click()
const goto = async (label) => {
  await box.getByText('切换工作区', { exact: true }).click()
  await button(label)
  await box.getByRole('heading', { name: label, exact: true }).first().waitFor()
}
const saved = async () => {
  await box.getByText('操作已完成', { exact: true }).waitFor()
  await button('刷新工作区')
}
const shot = (label) => page.screenshot({ path: folder + '/' + label + '.png' })
try {
  let first = true
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.slice(8)
    if (path === 'changes') return route.fulfill({json:{instanceId:'workspace-test',cursor:'0',changes:[],reset:false,hasMore:false}})
    if (request.method()==='GET' && ['items','feed'].includes(path)) return route.continue()
    if (first && path === 'state' && !request.headers()['x-symbia-account']) first = false
    else assert.equal(request.headers()['x-symbia-account'], 'tester', path)
    if (path === 'state')
      return route.fulfill(
        conflict ? { status: 409, json: { error: 'Account changed' } } : { json: state },
      )
    if (path === 'automations')
      return route.fulfill({
        json: {
          enabled: true,
          projects: [{ id: 'p', name: '测量项目', sources: [] }],
          rules: [],
          drafts: [],
          jobs: [],
        },
      })
    if (path === 'attempts/search')
      return route.fulfill({
        json: {
          attempts: [
            {
              id: 'a',
              itemId: 'i',
              title: '我的方法',
              usedVersion: 3,
              currentVersion: 4,
              status: 'in_progress',
              revision: 7,
              conditions: '室内',
              expected: '改善',
              tracking: false,
              steps: [{ action: '固定装置', observation: '保持位置' }],
            },
          ],
        },
      })
    if (path === 'experiences/search') {
      searched = request.postDataJSON()
      return route.fulfill({ json: { experiences: [] } })
    }
    if (path === 'proposals') {
      assert.equal(request.method(), 'GET')
      return route.fulfill({json:{proposals:proposals.filter(row => row.status === 'pending')}})
    }
    if (path === 'practices/search') {
      const query=request.postDataJSON()
      if (query.author) assert.deepEqual(query,{author:'tester',offset:0})
      const more = query.offset === 20
      return route.fulfill({json:{
        practices: more ? [{id:'s2',author:'other',entry:{title:'第二份实践'}}] : [{id:'rp',author:'tester',entry:{title:'我的实践'}}],
        nextOffset: more || query.author ? null : 20
      }})
    }
    if(path==='items/i') return route.fulfill({json:{
        item:{id:'i',title:'我的方法',author:'tester',body:'作者原文',version:4,status:'published',conditions:'',questions:[]},
        comments:[],answers:[],
        graph:{claims:[
          {id:'claim-a',item:'i',author:'tester',version:2,status:'candidate',sourceVersion:4,body:'模型解读',excerpt:'作者原文',concepts:[]},
          {id:'claim-b',item:'i',author:'other',version:1,status:'reviewed',sourceVersion:4,body:'其他作者',excerpt:'他人原文',concepts:[]}
        ]}
    }})
    if (path === 'items/q1')
      return route.fulfill({
        json: {
          item: {
            id: 'q1',
            status:'published',
            questions:[{id:'topic-a',itemId:'q1',author:'tester',body:'如何记录数据？',revision:7,status:'open',demands:3}],
            title: '已发布的问题',
            version: 3,
          },
          comments: [
            { id: 'cm', body: '补充数据条件' },
            { id: 'elsewhere', questionId:'topic-b', body: '另一个问题的回答' },
            { id: 'bot', agent: 'reviewer', body: '不可附加' },
          ],
          answers: [
            { id: 'ans', requestedBy: 'tester', answer: '已核查' },
            { id: 'other', requestedBy: 'other', answer: '其他' },
          ],
        },
      })
    if (request.method() !== 'POST') return route.abort()
    assert(request.headers()['idempotency-key'])
    writes.push([path, request.postDataJSON()])
    if (path.startsWith('proposals/')) {
      const input = request.postDataJSON()
      const row = proposals.find(row => path === 'proposals/' + row.id + '/review')
      assert(row && row.status === 'pending')
      assert.equal(input.revision, row.revision)
      if (input.action === 'edit') {
        row.revision++
        row.publicPayload = input.publicPayload
      } else if (input.action === 'ignore') {
        row.status = 'ignored'
      } else {
        assert.equal(input.action, 'approve')
        if (row.id === 'article' && staleArticle) {
          staleArticle = false
          row.revision++
          return route.fulfill({status:409,json:{error:'Proposal changed'}})
        }
        row.status = 'approved'
      }
      const result = {ok:true, status:row.status, revision:row.revision}
      if (row.status === 'approved') {
        if (row.id === 'report') result.practiceId = 'report-42'
        else result.itemId = row.target.itemId ?? 'published'
        if (row.id === 'reply') result.commentId = 'cm'
      }
      return route.fulfill({json:result})
    }
    if (path === 'items')
      return route.fulfill({ json: { item: { id: 'q1', version: 3 } } })
    if (path === 'ask')
      return route.fulfill({
        json: { answer: '仅作个人核对', draft: '拟公开的问题' },
      })
    if (path === 'rules/preview')
      return route.fulfill({
        json: {
          previewId: 'proof',
          provider: 'Test',
          reservation: 900,
          sources: [{ title: '只读来源' }],
        },
      })
    return route.fulfill({ json: { ok: true } })
  })
  await page.goto(new URL('/settings', origin).href)
  await box.getByRole('heading', { name: '模型与额度' }).waitFor({ timeout: 40000 })
  await page.waitForTimeout(600)
  await shot('settings')
  assert.equal(await box.getByLabel('每月 Token 上限').getAttribute('min'), '1000')
  await box.getByLabel('每月 Token 上限').fill('80000')
  await button('核对额度与授权')
  assert.equal(writes.length, 0)
  await button('确认调用或授权费用')
  await saved()
  assert.deepEqual(writes.at(-1), [
    'connections/personal-deepseek/budget',
    { settingsVersion: 'ver-7', enabled: true, monthlyLimit: 80000 },
  ])
  await box
    .getByText(/新增连接/)
    .first()
    .click()
  await box.getByLabel('连接名称').fill('测试模型')
  assert.equal(await box.getByLabel('每月美元上限').getAttribute('min'), '0.08')
  await box.getByLabel('服务商 API 密钥').fill('fake-private-test-only')
  await box.getByLabel('每月美元上限').fill('4')
  await button('核对新连接')
  assert(!(await box.innerText()).includes('fake-private-test-only'))
  await button('确认调用或授权费用')
  await saved()
  assert.equal(writes.at(-1)[0], 'connections')
  await goto('个人问答')
  await box.getByRole('combobox', { name: '模型', exact: true }).selectOption('mock')
  await box.getByLabel('你的问题').fill('如何记录光线？')
  await button('核对发送范围与费用')
  await button('确认调用或授权费用')
  await box.getByText('仅作个人核对').waitFor()
  assert.equal(writes.at(-1)[1].temporary, true)
  await shot('ask')
  await button('刷新工作区')
  await goto('项目与自动化')
  await box.locator('summary').filter({ hasText: '测量项目' }).click()
  const rule = box.getByRole('form', { name: /新增规则/ })
  await rule.getByRole('combobox', { name: '模型', exact: true }).selectOption('mock')
  await rule.getByLabel('规则用途').selectOption('post')
  await rule.getByLabel(/每月上限/).fill('8300')
  await rule.getByLabel(/规则到期时间/).fill('2027-04-19T12:00')
  await button('预演规则')
  await button('确认站内预演')
  await box.getByText('只读来源').waitFor()
  await shot('rule')
  assert.equal(writes.at(-1)[0], 'rules/preview')
  await button('确认调用或授权费用')
  await saved()
  assert.equal(writes.at(-1)[1].previewId, 'proof')
  await goto('图文发布')
  assert((await box.innerText()).includes('社区 AI'))
  await box.locator('input[name=title]').first().fill('测量')
  await box.locator('textarea[name=body]').first().fill('测试\n正文')
  await box.getByText(/图片与讨论邀请/).click()
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  await box.getByLabel('图片 1', { exact: true }).setInputFiles({
    name: 'pixel.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  })
  await box.getByLabel('图片说明 1', { exact: true }).fill('静态图片')
  await button('预览公开内容')
  await box.getByRole('img', { name: '静态图片' }).waitFor()
  await shot('image')
  await button('确认公开发布')
  await saved()
  assert.deepEqual(writes.at(-1)[1].images, [{ data: png, caption: '静态图片' }])
  await goto('我的尝试')
  await box
    .getByText(/我的方法/)
    .first()
    .click()
  await box.locator('select[name=status]').first().selectOption('recorded')
  await box.getByRole('combobox', { name: '结果', exact: true }).selectOption('partial')
  await button('核对记录')
  await button('确认私密保存')
  await saved()
  assert.equal(writes.at(-1)[1].expectedRevision, 7)
  assert.equal(writes.at(-1)[1].steps[0].action, '固定装置')
  await goto('个人代理与隐私')
  await button('检查保存方式')
  await box.getByRole('button', { name: '确认权限变更' }).waitFor()
  await button('返回修改')
  await goto('公开实践')
  await box.locator('summary').filter({ hasText: '我的实践 · rp' }).click()
  await button('撤回公开实践')
  await button('确认移除')
  await saved()
  assert.deepEqual(writes.at(-1), ['practices/rp/withdraw', {}])
  await goto('我的尝试')
  await box.getByText(/我的方法/).first().click()
  await button('查看当前版本并反馈')
  const claimReview=box.getByRole('form',{name:'审核知识点',exact:true}).first()
  await claimReview.locator('select[name=status]').selectOption('disputed')
  await claimReview.locator('textarea[name=reason]').fill('有反向数据')
  await claimReview.getByRole('button',{name:'核对知识点状态'}).click()
  await button('确认治理操作')
  await saved()
  assert.deepEqual(writes.at(-1),['claims/claim-a/review',{version:2,status:'disputed',reason:'有反向数据'}])
  state.user.role = 'member'
  const entry = {
    questions: [],
    status: 'published',
    version: 2,
    conditions: '',
    tags: [],
  }
  state.items = [
    { ...entry, author: 'tester', title: '自己的帖子', id: 'mine' },
    { ...entry, author: 'other', title: '他人的帖子', id: 'other' },
  ]
  await goto('我的尝试')
  await box.getByText(/我的方法/).first().click()
  await button('查看当前版本并反馈')
  const correction=box.getByRole('form', {name:'纠正 AI 对我内容的理解'}).locator('textarea[name=body]')
  await correction.waitFor()
  assert.equal(await correction.count(),1)
  await correction.fill('更正后的内容')
  await button('核对更正')
  await button('确认公开发布')
  await saved()
  assert.deepEqual(writes.at(-1),['claims/claim-a/corrections',{version:2,sourceVersion:4,body:'更正后的内容'}])
  const outcome=box.getByRole('form',{name:'反馈与反例'})
  await outcome.locator('[name=claimId]').selectOption('claim-b')
  await outcome.locator('[name=outcome]').selectOption('challenge')
  await outcome.locator('textarea[name=body]').fill('补充另一组结果')
  await button('预览反馈')
  await button('确认公开发布')
  await saved()
  assert.equal(writes.at(-1)[0],'outcomes')
  assert.equal(writes.at(-1)[1].claimId,'claim-b')
  await page.setViewportSize({ width: 390, height: 844 })
  await goto('私密经验')
  await box.getByText('新增私密经验', { exact: true }).click()
  await box.locator('input[name=title]').first().fill('室内测量')
  await box.locator('textarea[name=summary]').first().fill('调整频率')
  await shot('narrow')
  assert(await box.evaluate((el) => el.scrollWidth <= el.clientWidth + 2))
  await button('核对私密经验')
  const before = writes.length
  conflict = true
  await button('确认私密保存')
  await box.getByText(/账号已更改/).waitFor()
  assert.equal(writes.length, before)
  assert(!(await box.innerText()).includes('室内测量'))
  conflict = false
  const direct = async (path, heading) => {
    first = true
    const n = writes.length
    await page.goto(new URL(path, origin).href)
    await box
      .getByRole('heading', { name: heading, exact: true })
      .first()
      .waitFor({ timeout: 35000 })
    assert.equal(writes.length, n)
  }
  await direct('/new?evidence=mine&practice=rp', '图文发布')
  assert(await box.locator('input[name="_evidence"][value="mine:2"]').isChecked())
  await box.locator('summary').filter({ hasText: '引用与延伸阅读' }).click()
  await box.locator('input[name="_reading"][value="other:2"]').check()
  await box.getByLabel('标题', { exact: true }).fill('记录误差')
  await box.getByLabel('正文', { exact: true }).fill('实测成功')
  await box.locator('summary').filter({hasText:'添加问题'}).click()
  await box.locator('[name=question0]').fill('怎样控制变量？')
  await box.locator('[name=question2]').fill('还可以复验吗？')
  await box.locator('summary').filter({hasText:'引用公开实践'}).click()
  await button('更多实践')
  await box.locator('input[name=practiceIds][value=s2]').check()
  await button('预览公开内容')
  await box.locator('#tools-review').getByText(/引用实践 · 我的实践/).waitFor()
  await box.locator('#tools-review').getByText(/引用实践 · 第二份实践/).waitFor()
  await button('确认公开发布')
  await saved()
  assert.deepEqual(writes.at(-1)[1].links,[{target:'mine',version:2,purpose:'evidence'},{target:'other',version:2,purpose:'reading'}])
  assert.deepEqual(writes.at(-1)[1].practiceIds, ['rp','s2'])
  assert.deepEqual(writes.at(-1)[1].questions,['怎样控制变量？','还可以复验吗？'])
  state.answersReady=false
  await direct('/ask?q=' + encodeURIComponent('如何记录数据？'), '社区公开问答')
  assert.equal(await box.getByRole('textbox', { name: '公开问题', exact: true }).inputValue(), '如何记录数据？')
  await button('预览公开问题')
  await button('确认公开发布')
  await box.getByText('操作已完成',{exact:true}).waitFor()
  assert.deepEqual(writes.at(-1),['items',{title:'如何记录数据？',body:'',questions:['如何记录数据？']}])
  state.answersReady=true
  await button('核对并申请公开解答')
  await box.getByText('附带一条评论申请解答').click()
  assert.equal(await box.getByRole('button', { name: '附带这条评论' }).count(), 1)
  await button('附带这条评论')
  assert((await box.innerText()).includes('补充数据条件'))
  await button('确认调用或授权费用')
  await saved()
  assert.deepEqual(writes.at(-1), [
    'public-answers',
    { questionId: 'topic-a', version: 3, confirmed: true, supplementId: 'cm' },
  ])
  await button('我也关心')
  await button('确认公开发布')
  await saved()
  assert.deepEqual(writes.at(-1),['questions/topic-a/follow',{}])
  await box.locator('select[name=status]').selectOption('partial')
  await button('核对问题状态')
  await button('确认公开发布')
  await saved()
  assert.deepEqual(writes.at(-1),['questions/topic-a/status',{revision:7,status:'partial'}])
  await box.getByLabel('新问题',{exact:true}).fill('该怎样修改？')
  await button('预览追问')
  await button('确认公开发布')
  await saved()
  assert.deepEqual(writes.at(-1),['items/q1/questions',{version:3,body:'该怎样修改？'}])
  await direct('/ask?item=q1', '社区公开问答')
  await box.getByLabel('公开回答',{exact:true}).fill('我记录了每一步读数。')
  await button('预览回答')
  await button('确认公开发布')
  await saved()
  assert.deepEqual(writes.at(-1),['items/q1/comments',{questionId:'topic-a',body:'我记录了每一步读数。'}])
  await box.locator('summary').filter({ hasText: '公开解答 · ans' }).click()
  await button('撤回解答，保留问题')
  await button('确认移除')
  await saved()
  assert.deepEqual(writes.at(-1), ['public-answers/ans/withdraw', {}])
  const prefix = '测'.repeat(179)
  const longQuestion = prefix+'💡怎样记录？'
  await direct('/ask?q='+encodeURIComponent(longQuestion),'社区公开问答')
  await button('预览公开问题')
  await button('确认公开发布')
  await box.getByText('操作已完成',{exact:true}).waitFor()
  assert.deepEqual(writes.at(-1),['items',{title:prefix,body:'',questions:[longQuestion]}])
  await direct('/settings#mcp-tokens', '接入助手')
  const space = box.getByLabel('私密空间', {exact:true})
  assert.equal(await space.inputValue(),'personal')
  await box.getByLabel('设备或助手名称').fill('项目助手')
  await space.fill('lab_2')
  await box.getByLabel('创建私密投稿草稿').check()
  await button('核对令牌权限')
  await box.locator('#tools-review').getByText('draft:create', {exact:true}).waitFor()
  await button('确认权限变更')
  await saved()
  assert.deepEqual(writes.at(-1), ['tokens',{name:'项目助手',space:'lab_2',scopes:['draft:create']}])
  await goto('私密经验')
  const filter = box.getByRole('form',{name:'检索私密记录'})
  await filter.getByLabel('私密空间').fill('lab_2')
  await filter.getByLabel('关键词').fill('样本')
  await button('查找')
  await box.getByText('新增私密经验', {exact:true}).click()
  assert.deepEqual(searched,{space:'lab_2',query:'样本',offset:0})
  const record = box.getByRole('form',{name:'保存经验'})
  assert.equal(await record.getByLabel('私密空间').inputValue(),'lab_2')
  await record.getByLabel('标题').fill('样本测量')
  await record.getByLabel('摘要').fill('两次测量相差很小')
  await button('核对私密经验')
  await button('确认私密保存')
  await saved()
  assert.deepEqual(writes.at(-1), ['experiences',{title:'样本测量',summary:'两次测量相差很小',conditions:'',outcome:'unverified',space:'lab_2'}])
  await direct('/proposals?id=article', '投稿待审箱')
  const review = box.locator('#tools-review')
  const proposal = box.locator('details.card[open]')
  await proposal.getByText('仅我可见 <b>说明</b>', {exact:true}).waitFor()
  assert.equal(await proposal.locator('b').count(),0)
  const beforeProposal = writes.length
  await button('编辑投稿')
  await box.getByRole('textbox', {name:'正文',exact:true}).fill('补做三次对照。')
  await box.getByRole('textbox', {name:'问题 2',exact:true}).fill('条件改变会怎样？')
  await button('核对投稿修改')
  assert.equal(writes.length,beforeProposal)
  await button('确认私密保存')
  await saved()
  const edited = {
    title:'测量笔记', body:'补做三次对照。', conditions:'重复五次', questions:['如何复验？','条件改变会怎样？'],
    links:[{target:'mine',version:2,purpose:'evidence',note:'方法来源'}],
  }
  assert.deepEqual(writes.at(-1), ['proposals/article/review',{revision:3,action:'edit',publicPayload:edited}])
  await button('核对公开投稿')
  const preview = await review.innerText()
  for (const text of ['补做三次对照。','重复五次','条件改变会怎样？','mine · v2','方法来源','Test member','v4','社区 AI'])
    assert(preview.includes(text), text)
  for (const privateText of ['lab_2','入口甲','仅我可见']) assert(!preview.includes(privateText))
  assert.equal(writes.length,beforeProposal+1)
  await shot('review')
  await button('确认公开发布')
  await box.getByText(/版本、来源或授权已变更/).waitFor()
  assert.deepEqual(writes.at(-1), ['proposals/article/review',{revision:4,action:'approve'}])
  assert.equal(await box.getByRole('button',{name:'确认公开发布'}).count(), 0)
  await button('刷新记录')
  await button('核对公开投稿')
  assert((await review.innerText()).includes('v5'))
  await button('确认公开发布')
  await saved()
  assert.deepEqual(writes.at(-1), ['proposals/article/review',{revision:5,action:'approve'}])
  await box.locator('summary').filter({hasText:'知识点反馈'}).click()
  assert((await proposal.innerText()).includes('claim-b · v2'))
  await button('忽略投稿')
  await button('确认忽略')
  await saved()
  assert.deepEqual(writes.at(-1), ['proposals/counter/review',{revision:3,action:'ignore'}])
  await box.locator('summary').filter({hasText:'回答问题'}).click()
  assert.equal(await proposal.getByRole('link',{name:'核对目标原文'}).getAttribute('href'), '/i/q1#q-topic-a')
  await button('核对公开投稿')
  await button('确认公开发布')
  await box.locator('a[href="/i/q1#c-cm"]').waitFor()
  await saved()
  await box.locator('summary').filter({hasText:'改变记录频率'}).click()
  await button('核对公开投稿')
  await button('确认公开发布')
  await box.locator('a[href="/p/report-42"]').waitFor()
  await saved()
  await box.getByText('暂无待审投稿。').waitFor()
  await direct('/settings#experience-mode', '个人代理与隐私')
  assert.equal(await box.getByText(/切换演示身份/).count(),0)
  await direct('/agent', '个人问答')
  console.log(
    'Rust browser workspace passed',
    writes.map(([k]) => k),
  )
} catch (error) {
  await shot('error')
  throw error
} finally {
  await browser.close()
}
