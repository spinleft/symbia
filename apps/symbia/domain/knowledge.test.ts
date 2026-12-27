import {expect,test} from 'nsh/test'
import {propositionText,propositions,type KnowledgeSnapshot,type KnowledgeClaim} from './knowledge'
import {knowledgeReport,modelLabel} from './knowledge-status'

const member = 'alice'
function claim(id:string,proposition:string,author = member):KnowledgeClaim {
  return {id,item:id,author,kind:'observation',sourceKind:'item',sourceVersion:2,
    body:proposition,excerpt:proposition,proposition}
}

function library(...claims:KnowledgeClaim[]):KnowledgeSnapshot {
  const items = claims.map(c=>({id:c.item,title:c.item,author:c.author,body:c.excerpt,version:c.sourceVersion}))
  return {items,claims,relations:[]}
}

test('Knowledge requires a supported statement, preserving quoted punctuation and corrections',()=>{
  const point = claim('a','原文确实有两张插图。')
  for (const proposition of [null,'','  ','删去了几张图？  ','How?','多行\n内容','x'.repeat(241)]) {
    expect(propositionText({...point,proposition})).toBe('')
  }
  expect(propositionText({...point,excerpt:''})).toBe('')
  for (const text of ['《为什么？》的“我计划”一章删去了两张图。','The new edition of "Why?" omits two illustrations.']) {
    expect(propositionText({...point,proposition:text})).toBe(text)
    expect(propositionText({...point,corrected:true,body:text})).toBe(text)
  }
  expect(propositionText({...point,corrected:true,body:'新版删去了几张图？'})).toBe('')
})

test('Knowledge filters stale, unowned, mismatched and non-factual source records',()=>{
  const first = claim('a','颜色有差别。')
  const second = claim('b','颜色有差别。','bob')
  const data = library(first,second)
  const saved = new Set(['b'])
  expect(propositions(data,member,new Set())[0].points.length).toBe(1)
  expect(propositions(data,member,saved)[0].points.length).toBe(2)
  for (const change of [{author:'bob'},{sourceKind:'comment'},{status:'superseded'},{sourceVersion:1},
    {item:'missing'},{kind:'question'},{kind:'hypothesis'},{kind:'plan'}]) {
    data.claims = [{...first,...change}]
    expect(propositions(data,member,saved)).toEqual([])
  }
})

test('Knowledge keeps contested claims and separates distinct conditions',()=>{
  const first = {...claim('a','颜色有差别。'),conditions:'同一配方'}
  const second = {...claim('b','颜色有差别'),conditions:first.conditions,status:'disputed'}
  const result = propositions(library(first,second,{...claim('c','颜色有差别。'),conditions:'不同配方'}),member,new Set())
  expect(result.length).toBe(2)
  expect(result[0].points.length).toBe(2)
  expect(result[0].points[1].status).toBe('disputed')
  expect(result[0].evidence.length).toBe(2)
})

test('Only explicit semantic matches merge claims, with counterexamples and concept links separate',()=>{
  const first = claim('a','旧链接在换电脑后失效了。')
  const second = claim('b','换了电脑，原先的链接打不开了。')
  const other = claim('c','新电脑不能识别原来的盘符。')
  const opposite = claim('d','换电脑后原链接依然能用。')
  const data = library(first,second,other,opposite)
  const edge = (c:KnowledgeClaim,kind:string) => ({
    leftClaim:first.id,rightClaim:c.id,leftItem:first.item,rightItem:c.item,
    leftTitle:'原文',rightTitle:'对照',leftExcerpt:first.excerpt,rightExcerpt:c.excerpt,
    reason:'链接在新电脑上的表现',kind,sameProposition:true
  })
  data.relations = [edge(second,'supports'),edge(other,'equivalent'),edge(opposite,'conflicts')]
  const show = () => propositions(data,member,new Set())
  const notes = show()
  expect(notes.length).toBe(3)
  expect(notes[0].points.length).toBe(2)
  expect(notes[0].evidence.map(e=>e.stance)).toEqual(['support','support','refute'])
  expect(notes[0].related[0].id).toBe('c')
  data.relations[0].sameProposition = false
  expect(show().length).toBe(4)
  data.relations[0].sameProposition = true
  first.corrected = true
  expect(show().length).toBe(4)
})

test('Personal groups verify all evidence and discard stale or inaccessible private wording',()=>{
  const first = claim('a','圆桌旁发言的人更多。')
  const second = claim('b','围坐时接话更自然。','bob')
  const data = library(first,second)
  const note = {id:'n',owner:member,title:'聚会',summary:'一次尝试',space:'personal',
    details:{steps:[{action:'围坐',observation:'全程只有一人说话。'}]}}
  data.experiences = [note]
  const statement = '围坐有助于交谈。'
  data.knowledge = {groups:[{statement,evidence:[
    {id:first.id,source:'claim',stance:'support',excerpt:first.excerpt},
    {id:second.id,source:'claim',stance:'support',excerpt:second.excerpt},
    {id:note.id,source:'experience',stance:'refute',excerpt:'全程只有一人说话。'},
  ]},{statement:'围坐能增进交谈吗？',evidence:[{id:first.id,source:'item',stance:'support',excerpt:first.excerpt}]}]}
  const show = (saved=['b']) => propositions(data,member,new Set(saved))
  const notes = show()
  expect(notes.length).toBe(1)
  expect(notes[0].statement).toBe(statement)
  expect(notes[0].evidence.map(e=>e.origin)).toEqual(['mine','saved','experience'])
  expect(notes[0].evidence.map(e=>e.stance)).toEqual(['support','support','refute'])
  expect(show([]).map(n=>n.statement)).toEqual([first.proposition])
  for (const change of [{owner:'bob'},{space:'project'},{details:{steps:[]}}]) {
    data.experiences = [{...note,...change}]
    expect(show().map(n=>n.statement)).toEqual([first.proposition,second.proposition])
  }
})

test('Identical personal and public wording does not pool model provenance or evidence',()=>{
  const s = '操作时长有所缩短。'
  const a = {...claim('a',s),mode:'live' as const,model:'actual'}
  const b = {...claim('b',s),mode:'demo' as const,model:'simulated'}
  const data = library(a,b)
  data.knowledge = {groups:[{statement:s,mode:'unknown',evidence:[
    {source:'item',id:a.item,item:a.item,excerpt:s,stance:'support'},
  ]}]}
  const output = propositions(data,member,new Set())
  expect(output.map(n=>[n.personal,n.mode,n.evidence.length])).toEqual([
    [true,'unknown',1],[false,'live',1],[false,'demo',1],
  ])
  expect(propositions({...data,owner:'other'},member,new Set())).toEqual([])
  expect(modelLabel({model:'simulated'})).toContain('模型来源未确认')
  expect(modelLabel({mode:'live',billing:'uncertain'})).toContain('用量待核实')
})

test('A private group requires the exact quoted result, recorded observation and current bookmark',()=>{
  const c = claim('a','只用了一小时。','bob')
  const data = library(c)
  const post = data.items[0]
  const evidence = [
    {source:'item' as const,id:'a',item:'a',excerpt:c.excerpt,resultQuote:'一小时',stance:'support' as const},
    {source:'experience' as const,id:'n',excerpt:'仍需两小时',resultQuote:'两小时',stance:'refute' as const},
  ]
  const note = {id:'n',title:'复核',summary:'次日记录',owner:member,details:{steps:[
    {action:'计划再测'},{action:'复查',observation:'仍需两小时。'},
  ]}}
  data.experiences=[note]
  const show = (saved:boolean, change={}) => {
    data.knowledge={groups:[{statement:'一小时内完成。',mode:'live',evidence:[evidence[0],{...evidence[1],...change}]}]}
    return propositions(data,member,saved?new Set(['a']):new Set()).filter(n=>n.personal)
  }
  post.bookmarked = true
  expect(show(false)).toHaveLength(1)
  for (const change of [{resultQuote:'计划再测'},{excerpt:'计划再测',resultQuote:'再测'},{id:'old'},
    {mode:'demo'},{item:'wrong'},{...evidence[0],stance:'refute'}]) {
    expect(show(true,change)).toEqual([])
  }
  post.bookmarked=false
  expect(show(true)).toEqual([])
})

test('Authorization counts only successful imports, tracks invalidation and stops polling on revoke',()=>{
  const base={available:true,historyCount:10,firstRun:true,enabled:false}
  expect(knowledgeReport(base).progress).toContain('首次授权将整理已有的 10 条资料')
  const active={...base,enabled:true,firstRun:false,connectionId:'live',mode:'live',historyPending:4,
    historyFailed:1,historySucceeded:3,historyInvalidated:2,incrementalPending:1,incrementalSucceeded:2,pending:5}
  const report=knowledgeReport(active)
  for (const text of ['首扫成功 3 / 10','首扫待处理 4','首扫未完成 1','首扫已失效 2','增量成功 2','增量待处理 1']) {
    expect(report.progress).toContain(text)
  }
  expect(report.pending).toBe(true)
  for (const change of [{available:false},{pausedForBudget:true},{enabled:false}]) {
    const issue=knowledgeReport({...active,...change})
    expect(issue.pending).toBe(false)
    expect(!!issue.issue).toBe(true)
  }
  const revoked=knowledgeReport({...active,enabled:false,connectionId:undefined})
  expect(revoked.badge).toBe('已撤销授权')
  expect(revoked.progress).toContain('重新授权只处理之后新增或修改的资料')
  expect(revoked.pending).toBe(false)
})
