import assert from 'node:assert/strict'
import {test} from 'node:test'
import {EditorState,TextSelection,toggleMark,history,undo} from '../../apps/symbia/editor/pm-kit.js'
import {schema,deserializePost,serializePost,plainText,photoCount,insertPhotos,writingTarget,trackWritingTarget} from '../../apps/symbia/editor/writer-rich.js'
import {openDraft,draftPayload} from '../../apps/symbia/editor/compose.js'
import {inputBytes,inputPixels,isAnimated,readImage,validateImage} from '../../apps/symbia/editor/writer-image.js'

const n = schema.nodes
const doc = (...blocks) => n.doc.createChecked(null,blocks)
const p = (...items) => n.paragraph.createChecked(null,items.map(item =>
  typeof item === 'string' ? schema.text(item) : item))
const photo = caption => n.photo.create({url:'data:image/jpeg;base64,AQ==',caption})
const ref = n.reference.create({id:'garden',title:'[重读] 双向链接'})
const cover = {url:'data:image/webp;base64,Ag==',caption:'首页图'}
function stateAt(doc,from,to = from) {
  return EditorState.create({schema,doc,selection:TextSelection.create(doc,from,to)})
}

test('reopening Markdown restores rich text marks, links, lists, code, quotes and collected posts', () => {
  const body = [
    '## 重读笔记', '**重点** *斜体* ~~删去~~ `代码` [网址](https://example.org)',
    '> 引用\n换行', '3. 第三\n4. 第四', '* 甲\n* 乙',
    serializePost(doc(p('参见',ref))).body, '```md\n**文本**\n```',
  ].join('\n\n')
  const {doc:article} = deserializePost({body})
  article.check()
  const types = []
  article.forEach(node => types.push(node.type.name))
  assert.deepEqual(types,['heading','paragraph','blockquote','ordered_list','bullet_list','paragraph','code_block'])
  assert.equal(article.child(0).attrs.level,2)
  for (const mark of ['strong','em','strike','code','link']) {
    assert.ok(article.child(1).rangeHasMark(0,article.child(1).content.size,schema.marks[mark]))
  }
  assert.equal(article.child(2).firstChild.child(1).type,n.hard_break)
  assert.equal(article.child(3).attrs.order,3)
  assert.ok(article.child(5).lastChild.eq(ref))
  assert.equal(article.child(6).textContent,'**文本**')
  assert.ok(deserializePost(serializePost(article)).doc.eq(article))
})

test('a post edit keeps the original source and attachment IDs, then renumbers inline images after removing the cover', () => {
  const body = '开头\n![](attachment:3)\n中间\n![](attachment:2)\n结尾\n\n[symbia-cover]: attachment:1'
  const images = [{id:'cover',caption:'封面'},{id:'blue',caption:'蓝笔'},{id:'red',caption:'红笔'}]
  const edit = openDraft({kind:'post',key:'notes',title:'旧标题',body,images})
  edit.title = '新标题'
  assert.deepEqual(draftPayload(edit),{title:'新标题',body,images})
  assert.equal(edit.cover.url,'/api/v1/images/cover')
  assert.equal(photoCount(edit.doc),2)
  assert.equal(edit.doc.child(1).attrs.id,'red')
  edit.cover = null
  edit.doc = doc(...edit.doc.content.content,photo('新图'))
  assert.deepEqual(draftPayload(edit),{
    title:'新标题',body:'开头\n\n![](attachment:1)\n\n中间\n\n![](attachment:2)\n\n结尾\n\n![](attachment:3)\n\n[symbia-cover]: attachment:0',
    images:[images[2],images[1],{data:'AQ==',caption:'新图'}],
  })
})

test('legacy posts keep their shared cover and preface image without duplication when editing text', () => {
  const images = [{id:'legacy-image',caption:'首图'}]
  const edit = openDraft({kind:'post',key:'legacy',title:'标题',body:'旧内容',images})
  assert.equal(edit.cover.url,'/api/v1/images/legacy-image')
  assert.equal(edit.doc.firstChild.attrs.url,edit.cover.url)
  edit.doc = doc(edit.doc.firstChild,p('新内容'))
  assert.deepEqual(draftPayload(edit),{title:'标题',body:'新内容',images})
})

test('pending edits, published edits and new posts have isolated server slots and fresh working copies', () => {
  const source = {key:'1',kind:'pending',title:'待确认',body:'私密草稿'}
  const pending = openDraft(source)
  pending.title = '改过的标题'
  pending.items.push('only in this collection')
  const published = openDraft({...source,kind:'post',title:'已发布',body:'公开正文'})
  assert.equal(plainText(published.doc),'公开正文')
  assert.deepEqual(published.items,[])
  const fresh = openDraft()
  assert.equal(fresh.title,'')
  assert.equal(fresh.doc,null)
  fresh.title = '新帖'
  assert.equal(pending.key,'pending:1')
  assert.equal(published.key,'post:1')
  assert.equal(fresh.key,'new')
  assert.equal(openDraft().title,'')
  assert.equal(openDraft(source).title,'待确认')
})

test('inserting a photo splits the paragraph at the caret and needs no feed cover', () => {
  const state = stateAt(doc(p('前言后记')),3)
  const image = photo('书页')
  const result = insertPhotos(state,[image.attrs]).doc
  assert.ok(result.eq(doc(p('前言'),image,p('后记'))))
  assert.equal(photoCount(result),1)
  assert.equal(plainText(result),'前言\n后记')
  assert.deepEqual(serializePost(result),{
    body:'前言\n\n![](attachment:1)\n\n后记\n\n[symbia-cover]: attachment:0',
    images:[image.attrs],
  })
})

test('multi-image picks keep their order at the beginning, middle, end and in an empty post', () => {
  const one = photo('蓝色'), two = photo('黄色')
  for (const [source,caret,expected] of [
    [doc(p()),1,doc(one,two,p())],
    [doc(p('甲乙')),1,doc(one,two,p('甲乙'))],
    [doc(p('甲乙')),2,doc(p('甲'),one,two,p('乙'))],
    [doc(p('甲乙')),3,doc(p('甲乙'),one,two,p())],
  ]) {
    const tr = insertPhotos(stateAt(source,caret),[one.attrs,two.attrs])
    assert.ok(tr.doc.eq(expected))
    assert.ok(tr.selection instanceof TextSelection)
  }
})

test('an independent cover offsets body attachments without reordering photos or captions', () => {
  const first = photo('蓝笔'), second = photo('铅笔')
  const body = doc(p('开头'),first,p('中间'),second,p('结尾'))
  assert.equal(photoCount(body),2)
  assert.deepEqual(serializePost(body,cover),{
    body:'开头\n\n![](attachment:2)\n\n中间\n\n![](attachment:3)\n\n结尾\n\n[symbia-cover]: attachment:1',
    images:[cover,first.attrs,second.attrs],
  })
  assert.deepEqual(serializePost(body),{
    body:'开头\n\n![](attachment:1)\n\n中间\n\n![](attachment:2)\n\n结尾\n\n[symbia-cover]: attachment:0',
    images:[first.attrs,second.attrs],
  })
  assert.deepEqual(serializePost(doc(p('只有封面')),cover),{
    body:'只有封面\n\n[symbia-cover]: attachment:1',images:[cover],
  })
})

test('a collected post is an inline reference with a readable title and an escaped internal link', () => {
  const state = stateAt(doc(p('见。')),2)
  const result = state.tr.replaceSelectionWith(ref,false).doc
  assert.ok(result.eq(doc(p('见',ref,'。'))))
  assert.equal(plainText(result),'见[重读] 双向链接。')
  assert.equal(serializePost(result).body,'见[\\[重读\\] 双向链接](/i/garden)。')
})

test('published references come from the document, once per target, at the selected version', () => {
  const first = n.reference.create({id:'first',title:'读书笔记',version:4})
  const next = n.reference.create({id:'other',title:'重读',version:1})
  const draft = {title:'笔记',doc:doc(p(first),p(first,next)),items:[]}
  assert.deepEqual(draftPayload(draft).links,[
    {target:'first',version:4,purpose:'reading'}, {target:'other',version:1,purpose:'reading'},
  ])
  draft.doc = schema.nodeFromJSON(draft.doc.toJSON())
  assert.equal(draftPayload(draft).links[0].version,4)
  draft.doc = doc(p('正文'))
  draft.items = [{id:'first',version:4}]
  assert.ok(!('links' in draftPayload(draft)))
})

test('edits keep evidence, notes and non-inline links and remove the last inline reading link', () => {
  const reading = {target:'first',version:4,purpose:'reading',note:'原页码'}
  const evidence = {target:'first',version:3,purpose:'evidence',note:'核对原文'}
  const extra = {target:'extra',version:2,purpose:'reading'}
  const original = deserializePost({id:'post',body:'[读书笔记](/i/first)',links:[
    {...reading,status:'changed',currentVersion:6,title:'修改后'},evidence,extra,
  ]})
  const first = original.doc.firstChild.firstChild
  assert.equal(first.attrs.version,4)
  const draft = {original,title:'标题',doc:doc(p(first,'新正文'))}
  assert.ok(!('links' in draftPayload(draft)))
  draft.doc = doc(p(first,n.reference.create({id:'added',title:'关联',version:1})))
  assert.deepEqual(draftPayload(draft).links,[reading,evidence,extra,{target:'added',version:1,purpose:'reading'}])
  draft.doc = doc(p('新正文'))
  assert.deepEqual(draftPayload(draft).links,[evidence,extra])
  assert.deepEqual(draftPayload({...draft,original:{...original,links:[reading]}}).links,[])
})

test('invalid reference sets cannot be published or silently overwrite an existing post', () => {
  const make = (id,version) => n.reference.create({id,title:id,version})
  const draft = {title:'笔记',doc:doc(p(make('a',1),make('a',2)))}
  assert.throws(() => draftPayload(draft),/版本不一致/)
  draft.doc = doc(p(...Array.from({length:33},(_,i)=>make('id'+i,1))))
  assert.throws(() => draftPayload(draft),/32/)
  draft.original = deserializePost({id:'self',body:'文章'})
  draft.doc = doc(p(make('self',1)))
  assert.throws(() => draftPayload(draft),/当前正在编辑/)
})

test('bold toggles only the selected text and stays out of plain feed text', () => {
  const original = doc(p('读过📚这本书'))
  let state = stateAt(original,3,5)
  const toggle = () => toggleMark(schema.marks.strong)(state,tr => { state = state.apply(tr) })
  assert.ok(toggle())
  assert.equal(serializePost(state.doc).body,'读过**📚**这本书')
  assert.equal(plainText(state.doc),'读过📚这本书')
  assert.ok(toggle())
  assert.ok(state.doc.eq(original))
})

test('Agent rewrites just the selection, with no surrounding text in the selected request', () => {
  const state = stateAt(doc(p('保留原文结尾'),p('下一段')),3,5)
  for (const mode of ['write','polish']) {
    const target = writingTarget(state,mode)
    assert.equal(target.selected,'原文')
    assert.equal(target.text,'')
    assert.ok(target.apply('改写').doc.eq(doc(p('保留改写结尾'),p('下一段'))))
    assert.throws(() => target.apply('  \n '),/没有可以采用/)
  }
  assert.equal(plainText(state.doc),'保留原文结尾\n下一段')
})

test('a partial selection across a collected reference leaves both its title and neighbors intact', () => {
  const source = doc(p('甲见',ref,'中乙'))
  const target = writingTarget(stateAt(source,2,5),'polish')
  assert.equal(target.selected,'见\n中')
  assert.ok(target.apply('参阅\n一文').doc.eq(doc(p('甲参阅',ref,'一文乙'))))
})

test('Agent writing at a caret inserts one or more paragraphs between the adjacent words', () => {
  const target = writingTarget(stateAt(doc(p('甲乙')),2),'write')
  assert.equal(target.selected,'')
  assert.equal(target.text,'甲乙')
  assert.ok(target.apply('新内容').doc.eq(doc(p('甲新内容乙'))))
  assert.ok(target.apply('上文\r\n\r\n下文').doc.eq(doc(p('甲'),p('上文'),p('下文'),p('乙'))))
  const blank = writingTarget(stateAt(doc(p()),1),'write')
  assert.ok(blank.apply('第一句').doc.eq(doc(p('第一句'))))
})

test('a pending insertion follows document edits but ignores the new selection and formatting', () => {
  const source = doc(p('甲乙'),p('后文'))
  let state = stateAt(source,2)
  const target = trackWritingTarget(state,'write')
  function edit(tr) {
    target.map(tr)
    state = state.apply(tr)
  }
  edit(state.tr.insertText('序',1))
  edit(state.tr.setSelection(TextSelection.create(state.doc,6,8)))
  assert.equal(target.text,'甲乙\n后文')
  assert.ok(target.apply('新',state).doc.eq(doc(p('序甲新乙'),p('后文'))))
  edit(state.tr.setSelection(TextSelection.create(state.doc,8)).addStoredMark(schema.marks.strong.create()))
  assert.ok(target.apply('一\n二',state).doc.eq(doc(p('序甲'),p('一'),p('二'),p('乙'),p('后文'))))
  assert.ok(target.apply('新',state).doc.eq(doc(p('序甲新乙'),p('后文'))))
})

test('a pending rewrite maps both boundaries, preserving unrelated edits and their undo history', () => {
  const source = doc(p('甲原文乙'))
  let state = EditorState.create({doc:source,selection:TextSelection.create(source,2,4),plugins:[history()]})
  const target = trackWritingTarget(state,'polish')
  const change = state.tr.insertText('前',2).insertText('后',5)
  target.map(change)
  state = state.apply(change)
  assert.equal(target.selected,'原文')
  assert.equal(target.text,'')
  const tr = target.apply('建议',state)
  assert.equal(tr.before,state.doc)
  assert.ok(state.doc.eq(doc(p('甲前原文后乙'))))
  const accepted = state.apply(tr)
  assert.ok(accepted.doc.eq(doc(p('甲前建议后乙'))))
  assert.ok(undo(accepted,back => assert.ok(accepted.apply(back).doc.eq(state.doc))))
})

test('pending whole-post polish cannot switch scope or overwrite later changes', () => {
  const source = doc(p('正文'),p('下文'))
  let state = stateAt(source,1)
  const target = trackWritingTarget(state,'polish')
  const move = state.tr.setSelection(TextSelection.create(source,1,3))
  target.map(move)
  state = state.apply(move)
  assert.ok(target.apply('一\n二',state).doc.eq(doc(p('一'),p('二'))))
  const edit = state.tr.insertText('新增',7)
  target.map(edit)
  assert.throws(() => target.apply('替换',state.apply(edit)),/原文已修改/)
})

test('pending edits fail closed on changed selections, lost anchors and stale document identities', () => {
  const state = stateAt(doc(p('甲原文乙')),2,4)
  for (const change of [
    state.tr.insertText('改',2,3),
    state.tr.addMark(2,4,schema.marks.strong.create()),
    state.tr.delete(2,4),
  ]) {
    const target = trackWritingTarget(state,'write')
    target.map(change)
    assert.throws(() => target.apply('建议',state.apply(change)),/原文已修改/)
  }
  const caret = stateAt(state.doc,3)
  const target = trackWritingTarget(caret,'write')
  const deleted = caret.tr.delete(2,4)
  target.map(deleted)
  assert.throws(() => target.apply('建议',caret.apply(deleted)),/原文已修改/)
  const old = trackWritingTarget(state,'polish')
  const other = stateAt(doc(p('甲原文乙')),2,4)
  assert.throws(() => old.apply('建议',other),/原文已修改/)
  assert.throws(() => old.apply('建议',state.apply(state.tr.insertText('漏',1))),/原文已修改/)
  old.map(other.tr)
  assert.throws(() => old.apply('建议',other),/原文已修改/)
})

test('Agent preserves web links and cannot reflow text across attachments', () => {
  const link = schema.text('原文',[schema.marks.link.create({href:'https://example.org'})])
  const source = doc(p('请看',link,'示例'),photo('窗台'),p('下文'))
  const rewrite = writingTarget(stateAt(source,1),'polish')
  assert.equal(rewrite.text,'请看\n示例\n下文')
  assert.throws(() => rewrite.apply('精简后的内容'),/保留图片/)
  assert.ok(rewrite.apply('请查阅\n举例\n后续').doc.eq(doc(p('请查阅',link,'举例'),photo('窗台'),p('后续'))))
  const simple = writingTarget(stateAt(doc(p('一'),p('二')),1),'polish')
  assert.ok(simple.apply('合并').doc.eq(doc(p('合并'))))
})

test('polishing preserves pictures, references and unchanged formatting without sending attachments', () => {
  const image = photo('图注')
  const bold = schema.text('重点',[schema.marks.strong.create()])
  const source = doc(p(bold,'旧句'),image,p('参见',ref,'的写法'))
  const state = EditorState.create({schema,doc:source,plugins:[history()]})
  const target = writingTarget(state,'polish')
  assert.equal(target.selected,'')
  assert.equal(target.text,'重点旧句\n参见\n的写法')
  const result = state.apply(target.apply('重点新句\n另见\n的示例'))
  assert.ok(result.doc.eq(doc(p(bold,'新句'),image,p('另见',ref,'的示例'))))
  assert.ok(undo(result,tr => assert.ok(result.apply(tr).doc.eq(source))))
  assert.throws(() => writingTarget(stateAt(doc(p(ref)),1,2),'polish'),/选中文字/)
})

test('pasted links accept only web URLs and typed Markdown cannot forge attachments or post links', () => {
  const parse = schema.marks.link.spec.parseDOM[0].getAttrs
  for (const href of ['javascript:alert(1)','data:text/html,unsafe','//bad.test','/i/garden']) {
    assert.equal(parse({getAttribute:() => href}),false)
  }
  const href = 'https://example.org/article'
  assert.deepEqual(parse({getAttribute:() => href}),{href})
  const body = doc(p('![](attachment:1)'),p('[伪造](/i/garden)'),p('[symbia-cover]: attachment:1'))
  assert.equal(serializePost(body).body,'!\\[\\](attachment:1)\n\n\\[伪造\\](/i/garden)\n\n\\[symbia-cover\\]: attachment:1')
})

test('8K RGBA input fits with container overhead and unsafe image types are rejected', () => {
  const bytes = 8192 * 4320 * 4 + 4096
  assert.ok(inputPixels >= 8192 * 4320)
  assert.ok(inputBytes >= bytes)
  for (const type of ['image/jpeg','image/png','image/webp','image/bmp']) {
    assert.doesNotThrow(() => validateImage({type,size:bytes}))
  }
  assert.throws(() => validateImage({type:'image/png',size:inputBytes+1}),/最多/)
  assert.throws(() => validateImage({type:'image/svg+xml',size:200}),/请选择/)
})

test('oversized decoded images release the bitmap before any upload or preview', async t => {
  const close = t.mock.fn()
  const original = globalThis.createImageBitmap
  globalThis.createImageBitmap = async () => ({width:8192,height:4321,close})
  t.after(() => {
    if (original) globalThis.createImageBitmap = original
    else delete globalThis.createImageBitmap
  })
  await assert.rejects(readImage({type:'image/jpeg',size:100}),/总像素/)
  assert.equal(close.mock.callCount(),1)
})

test('PNG animations are detected at chunk boundaries, not by words in the image', () => {
  const png = new ArrayBuffer(36)
  const bytes = new Uint8Array(png)
  new DataView(png).setUint32(8, 4)
  bytes.set(Buffer.from('IDATacTL'),12)
  assert.equal(isAnimated('image/png', png), false)
  bytes.set(Buffer.from('acTL'),28)
  assert.equal(isAnimated('image/png', png), true)
  const webp = new ArrayBuffer(21)
  new Uint8Array(webp).set(Buffer.from('VP8X'),12)
  assert.equal(isAnimated('image/webp', webp), false)
  new DataView(webp).setUint8(20,2)
  assert.equal(isAnimated('image/webp', webp), true)
})
