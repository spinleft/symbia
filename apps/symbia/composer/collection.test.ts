import {expect,test} from 'nsh/test'
import {createRichEditor,setTextSelection,undo} from 'nsh/base'
import {extensions,plainText,referenceChanges} from './document'
import {candidates,collectionAction,insertReference} from './collection'

const post={id:'one',title:'笔记',version:1,author:'同名作者',authorId:'a',summary:'片段'}

test('Collection filters authors by account, excludes self, rejects invalid versions and duplicates',()=>{
  const other={...post,id:'two',authorId:'b'}
  const items=[post,other,{...post,id:'three',version:0},post]
  expect(candidates(items,undefined,'a','笔记 片段')).toEqual([post])
  expect(candidates(items,'one')).toEqual([other])
  expect(candidates(items,undefined,'a','不相关')).toEqual([])
})

test('Collection updates are explicit, version-monotone and still allowed at capacity',()=>{
  const updated={...post,version:3,updated:true,collectedVersion:1}
  expect(collectionAction([updated],{...post,version:2})).toBe('已加入')
  expect(collectionAction([updated],updated)).toBe('更新收集箱')
  const full=Array.from({length:100},(_,i)=>({...post,id:String(i)}))
  expect(collectionAction(full,post)).toBe('收集箱已满')
  expect(collectionAction(full,{...post,id:'4',version:2})).toBe('更新收集箱')
})

test('Citation insertions reject self, unconfirmed updates and mixed versions without mutating text',()=>{
  const e=createRichEditor({extensions:extensions(),doc:{type:'doc',content:[
    {type:'paragraph',content:[{type:'text',text:'甲乙'}]},
  ]}})
  e.run(setTextSelection(2))
  insertReference(e,post)
  expect(plainText(e.doc)).toBe('甲笔记乙')
  expect(referenceChanges(e.doc)).toEqual([{target:'one',version:1,purpose:'reading'}])
  const before=e.doc
  let failures=0
  for(const [candidate,exclude] of [[post,post.id],[{...post,updated:true},''],[{...post,version:2},'']] as const) {
    try {insertReference(e,candidate,exclude)} catch {failures++}
  }
  expect(failures).toBe(3)
  expect(e.doc).toEqual(before)
  e.run(undo())
  expect(plainText(e.doc)).toBe('甲乙')
  e.dispose()
})
