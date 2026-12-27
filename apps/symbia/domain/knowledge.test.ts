import {expect,test} from 'nsh/test'
import {propositionText,propositions,type KnowledgeSnapshot,type KnowledgeClaim} from './knowledge'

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
