import {expect,test} from 'nsh/test'
import {createRichEditor,insertText,setTextSelection,toggleMark,undo,type RichNodeJSON as Node} from 'nsh/base'
import {extensions,plainText} from './document'
import {observeTargets,writingTarget} from './agent-edits'
import {intent,modelChoices,writerContext,writerPayload} from './agent-prompt'

const p=(...content:Node[]):Node=>({type:'paragraph',content})
const text=(value:string):Node=>({type:'text',text:value})
const create=(...content:Node[])=>createRichEditor({extensions:extensions(),doc:{type:'doc',content}})
function rejects(run:()=>unknown) {
  let rejected=false
  try {run()} catch {rejected=true}
  expect(rejected).toBe(true)
}

test('Writer restricts selected material, refuses truncated rewrites and never adds private history',()=>{
  const choice={connection:{id:'local',settingsVersion:'4'},model:'test'}
  const context=writerContext({mode:intent('更自然'),title:'标题不能发',text:'正文不能发',selected:'一句话'})
  const request=writerPayload(context,'改写',undefined,choice)
  expect(request.message.includes('一句话')).toBe(true)
  expect(request.message.includes('不能发')).toBe(false)
  expect(request.temporary).toBe(true)
  expect(request.useExperiences).toBe(false)
  expect(request.history).toEqual([])
  expect(request.settingsVersion).toBe('4')
  expect(writerPayload(context,'再修改','建议二',choice).message.includes('一句话')).toBe(false)
  const long='甲'.repeat(4000)+'😀'+'乙'.repeat(2199)
  rejects(()=>writerPayload(writerContext({mode:'polish',text:long}),'改写',undefined,choice))
  expect(writerContext({mode:'write',text:long}).text).toBe('乙'.repeat(2199))
})

test('Writing model selection never silently substitutes demo for a missing interactive grant',()=>{
  const demo={id:'demo',ready:true,models:['demo']},other={id:'personal',ready:true,models:['self']}
  const state={demo:true,connections:[demo,other]}
  expect(modelChoices(state).map(c=>c.model)).toEqual(['demo'])
  expect(modelChoices({...state,interactiveConnection:other})).toEqual([])
  expect(modelChoices({...state,interactiveConnection:{...other,settingsVersion:'4'}}).map(c=>c.model)).toEqual(['self'])
})

test('Writer keeps the explicit text style selected before a request',()=>{
  const editor=create(p())
  try{
    editor.run(toggleMark('bold'))
    writingTarget(editor,'write').apply('强调')
    expect(editor.doc.content?.[0].content?.[0].marks?.[0].type).toBe('bold')
  }finally{editor.dispose()}
})

test('Agent tracks the selected occurrence while unrelated content changes, and undo restores one suggestion',()=>{
  const e=create(p(text('甲乙甲乙')))
  e.run(setTextSelection(3,5))
  const tracker=observeTargets(e),target=writingTarget(e,'polish')
  tracker.add(target)
  e.run(setTextSelection(1))
  e.run(insertText('前'))
  e.run(setTextSelection(1))
  target.apply('新')
  tracker.dispose()
  expect(plainText(e.doc)).toBe('前甲乙新')
  e.run(undo())
  expect(plainText(e.doc)).toBe('前甲乙甲乙')
  e.dispose()
})

test('Writer rejects an outdated target or failed validation before touching the draft',()=>{
  const e=create(p(text('原来文字')))
  e.run(setTextSelection(1,4))
  const tracker=observeTargets(e),target=writingTarget(e,'polish')
  tracker.add(target)
  e.run(setTextSelection(2,3))
  e.run(insertText('有'))
  rejects(()=>target.apply('新'))
  tracker.dispose()
  const current=writingTarget(e,'polish')
  rejects(()=>current.apply('新',()=>{throw new Error('字数限制')}))
  expect(plainText(e.doc)).toBe('原有文字')
  e.dispose()
})

test('Agent keeps photos, protected links, citations, marks and undo across several edited runs',()=>{
  const e=create(p({...text('保留😀'),marks:[{type:'bold'}]},
    {type:'reference',attrs:{id:'test',title:'引用',version:7}},text('第二段')),
    {type:'photo',attrs:{url:'attachment:1',id:'photo',caption:'私密'}},
    p({...text('网页'),marks:[{type:'link',attrs:{href:'https://example.org'}}]},text('第三段')))
  const old=e.doc,target=writingTarget(e,'polish')
  expect(target.text).toBe('保留😀\n第二段\n第三段')
  rejects(()=>target.apply('全部合成一行'))
  target.apply('保留😁\n第二\n第三段。')
  const doc=e.doc.content!
  expect(plainText(e.doc)).toBe('保留😁引用第二\n\n网页第三段。')
  expect(doc[0].content![0].marks?.[0].type).toBe('bold')
  expect(doc[0].content!.find(n=>n.type==='reference')?.attrs?.version).toBe(7)
  expect(doc[1]).toEqual(old.content![1])
  expect(doc[2].content![0]).toEqual(old.content![2].content![0])
  e.run(undo())
  expect(e.doc).toEqual(old)
  e.dispose()
})

test('Multi-line writing inserts at the captured caret and leaves unrelated words intact',()=>{
  const e=create(p(text('前后')))
  e.run(setTextSelection(2))
  writingTarget(e,'write').apply('新一\n新二')
  expect(plainText(e.doc)).toBe('前\n新一\n新二\n后')
  e.dispose()
})
