import {expect,test} from 'nsh/test'
import {attachmentUrl,native,origin} from '../core'
import {createRichEditor, insertContent, insertText, redo, setTextSelection, undo,
  type RichNodeJSON as Node} from 'nsh/base'
import {
  cleanPasted, deserializePost, extensions, fromDraft, photoCount, plainText, referenceChanges,
  serializePost, toDraft, validHref,
} from './document'

const images=[{id:'cover',caption:'独立封面'},{id:'first',caption:'第一张'},{id:'last',caption:'尾图'}]
test('Reopened covers use root-relative web URLs and the configured native origin',()=>{
  const path='/api/v1/images/cover'
  expect(attachmentUrl(path,'')).toBe(path)
  expect(attachmentUrl(path,'https://community.example')).toBe('https://community.example'+path)
  const post=deserializePost({body:'Hello\n\n[symbia-cover]: attachment:1',images:images.slice(0,1)})
  expect(post.cover?.url).toBe((native ? origin : '')+path)
})
const links=[{target:'page',version:3,purpose:'reading'}]
const ref=(version:number|null=3):Node=>({type:'reference',attrs:{id:'page',title:'原[文]',version}})
const paragraph=(...content:Node[]):Node=>({type:'paragraph',content})
const doc=(...content:Node[]):Node=>({type:'doc',content})
const attachment=(n:Node)=>n.type==='photo' ? n.attrs?.id : plainText(n)
function fails(fn:()=>unknown) {
  let error=false
  try {fn()} catch {error=true}
  expect(error).toBe(true)
}

test('Published images stay where they were inserted, including single-newline boundaries',()=>{
  const body=['![](attachment:1)','','开头','','![](attachment:3)','','中间','![](attachment:2)',
    '结尾','','![](attachment:7)','','[symbia-cover]: attachment:1'].join('\r\n')
  const saved=deserializePost({images,body})
  expect(saved.cover?.id).toBe('cover')
  expect(saved.doc.content?.map(attachment)).toEqual(['开头','last','中间','first','结尾'])
  const result=serializePost(saved.doc,saved.cover)
  expect(result.images.map(i=>i.id)).toEqual(['cover','last','first'])
  expect(result.body).toBe('开头\n\n![](attachment:2)\n\n中间\n\n![](attachment:3)\n\n结尾\n\n[symbia-cover]: attachment:1')
  expect(deserializePost(result).doc.content?.map(attachment)).toEqual(saved.doc.content?.map(attachment))
})

test('A coverless post preserves code fences and never duplicates legacy photos',()=>{
  const body=['正文','![](attachment:1)','![](attachment:2)','','~~~md','![](attachment:1)','~~~',
    '','[symbia-cover]: attachment:0'].join('\n')
  const saved=deserializePost({body,images:images.slice(0,2)})
  expect(saved.cover).toBe(null)
  fails(()=>deserializePost({body,images}))
  expect(photoCount(saved.doc)).toBe(2)
  expect(saved.doc.content?.map(attachment)).toEqual(['正文','cover','first','![](attachment:1)'])
  const result=serializePost(saved.doc,null)
  expect(result.body.endsWith('[symbia-cover]: attachment:0')).toBe(true)
  expect(photoCount(deserializePost(result).doc)).toBe(2)
  const legacy=deserializePost({body:'旧文章\n\n![](attachment:1)',images})
  expect(legacy.legacy).toBe(true)
  const old=serializePost(legacy.doc,legacy.cover,legacy.legacy)
  expect(old.body).toBe('旧文章')
  expect(old.images.map(i=>i.id)).toEqual(['cover','first','last'])
})

test('Restore prior working copies, retain headings, lists, inline marks and links',()=>{
  const previous=doc(
    {type:'heading',attrs:{level:2},content:[{type:'text',text:'标题'}]},
    {type:'ordered_list',attrs:{order:3,tight:true},content:[
      {type:'list_item',content:[paragraph({type:'text',text:'强调',marks:[{type:'strong'}]},
        {type:'hard_break'}, {type:'text',text:'下一行',marks:[{type:'em'}]})]}]},
    {type:'code_block',attrs:{params:'rust'},content:[{type:'text',text:'let a = 1;'}]},
    {type:'horizontal_rule'},
    paragraph(ref(),{type:'text',text:'更多',marks:[{type:'link',attrs:{href:'https://example.org',title:null}}]}))
  const restored=fromDraft(previous)
  expect(toDraft(restored)).toEqual(previous)
  const e=createRichEditor({doc:restored,extensions:extensions()})
  const body=serializePost(e.doc,null).body
  for (const marker of ['## 标题','3. ','**强调**','*下一行*','rust','(/i/page)','(https://example.org)'])
    expect(body.includes(marker)).toBe(true)
  expect(referenceChanges(deserializePost({body,links}).doc)).toEqual(links)
})

test('Native session keeps custom atoms through selection edits, undo, redo, and draft reload',()=>{
  const source=doc(paragraph({type:'text',text:'甲乙'}),paragraph({type:'text',text:'下一段'}))
  const e=createRichEditor({extensions:extensions(),doc:source})
  e.run(setTextSelection(4))
  e.run(insertContent({type:'photo',attrs:{id:'one',url:'attachment:1',caption:'图注'}}))
  e.run(setTextSelection(2))
  e.run(insertContent(ref()))
  const reloaded=createRichEditor({extensions:extensions(),doc:fromDraft(toDraft(e.doc))})
  reloaded.run(setTextSelection(1,2))
  reloaded.run(insertText('改写'))
  expect(reloaded.run(undo())).toBe(true)
  expect(plainText(reloaded.doc).startsWith('甲原[文]乙')).toBe(true)
  expect(reloaded.run(redo())).toBe(true)
  expect(reloaded.doc.content?.[1].attrs?.caption).toBe('图注')
  expect(referenceChanges(reloaded.doc)).toEqual(links)
  const out=serializePost(reloaded.doc,null)
  expect(out.images[0].id).toBe('one')
  const published=deserializePost({...out,links})
  expect(published.doc.content?.map(attachment)).toEqual(['改写原[文]乙','one','下一段'])
  expect(referenceChanges(published.doc)).toEqual(links)
})

test('Keep evidence and independent links when a reading reference changes',()=>{
  const source=deserializePost({id:'source',body:'[原文](/i/page)',links:[
    ...links,{target:'notes',purpose:'reading',version:5},{target:'other',purpose:'support',version:4,note:'依据'}]})
  expect(referenceChanges(source.doc,source)).toBe(undefined)
  expect(referenceChanges(doc({type:'paragraph'}),source)).toEqual(source.links.slice(1))
  expect(referenceChanges(doc(paragraph(ref(7))),source)).toEqual([{...links[0],version:7},...source.links.slice(1)])
  fails(()=>referenceChanges(doc(paragraph(ref(),ref(7)))))
  fails(()=>referenceChanges(source.doc,{...source,id:'page'}))
  expect(referenceChanges(doc(paragraph(ref(null))))).toBe(undefined)
})

test('Do not import remote images or unsafe links from Markdown or working copies',()=>{
  const body='[原帖](/i/page) [链接](https://example.org) [危险](javascript:x) ![站外图片](https://example.org/track)'
  const post=deserializePost({body,links})
  expect(photoCount(post.doc)).toBe(0)
  const result=serializePost(post.doc,null).body
  expect(result.includes('(/i/page)')).toBe(true)
  expect(result.includes('(https://example.org)')).toBe(true)
  expect(result.includes('javascript:')).toBe(false)
  expect(result.includes('example.org/track')).toBe(false)
  expect(result.includes('站外图片')).toBe(true)
  for (const href of ['javascript:test','//example.org','/i/evil/../path','https://','mailto:x@y']) {
    expect(validHref(href)).toBe(false)
    fails(()=>fromDraft(doc(paragraph({type:'text',text:'link',marks:[{type:'link',attrs:{href}}]}))))
  }
  expect(validHref('https://example.com/资料')).toBe(true)
})

test('Photos nested in quotes and numbered or bulleted lists survive edits without losing their place',()=>{
  const cases=[
    '> 前文\n> ![](attachment:3)\n> 后文\n\n3. 甲\n\n   ![](attachment:2)\n\n   乙',
    '- ![](attachment:3)\n- 文字\n  > ![](attachment:2)',
    '1. 第一项\n\n   > 引用\n   >\n   > ![](attachment:3)\n\n   ![](attachment:2)\n2. 第二项',
    '> ![](attachment:3)\n>\n> ![](attachment:2)',
  ]
  for(const source of cases){
    const body=source+'\n\n[symbia-cover]: attachment:1'
    const saved=deserializePost({body,images})
    expect(photoCount(saved.doc)).toBe(2)
    const e=createRichEditor({doc:fromDraft(toDraft(saved.doc)),extensions:extensions()})
    expect(photoCount(e.doc)).toBe(2)
    const changed={...e.doc,content:[...(e.doc.content || []),paragraph({type:'text',text:'补充'})]}
    const output=serializePost(changed,saved.cover)
    expect(output.images.map(i=>i.id)).toEqual(['cover','last','first'])
    const reopened=deserializePost(output)
    expect(reopened.doc).toEqual(changed)
    e.dispose()
  }
})

test('Malformed inline attachment placement cannot silently delete a managed image',()=>{
  for (const source of ['文字 ![](attachment:2)', '### ![](attachment:2)', '> 文字 ![](attachment:2)']){
    fails(()=>deserializePost({body:source+'\n\n[symbia-cover]: attachment:1',images:images.slice(0,2)}))
  }
})

test('Clipboard filtering preserves text, formatting, internal links, photos and revisioned references',()=>{
  const link=(text:string,href:string):Node=>({type:'text',text,marks:[{type:'link',attrs:{href}},{type:'bold'}]})
  const pasted=cleanPasted(doc(
    paragraph(link('原文','/i/page'),link('评论','/i/page#c-one'),link('网页','https://example.org'),
      link('危险','javascript:test'),ref()),
    {type:'photo',attrs:{id:'saved',url:'blob:image',caption:'图片'}}))
  const editor=createRichEditor({extensions:extensions(),doc:pasted})
  expect(referenceChanges(editor.doc)).toEqual(links)
  expect(photoCount(editor.doc)).toBe(1)
  expect(plainText(editor.doc).trim()).toBe('原文评论网页危险原[文]')
  const published=serializePost(editor.doc,null)
  for(const url of ['/i/page','/i/page#c-one','https://example.org'])
    expect(published.body.includes('('+url+')')).toBe(true)
  expect(published.body.includes('javascript:')).toBe(false)
  expect(published.body.includes('**')).toBe(true)
  editor.dispose()
})
