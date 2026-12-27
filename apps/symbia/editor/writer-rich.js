import {
  Schema, schema as markdown, MarkdownSerializer, defaultMarkdownSerializer,
  EditorState, EditorView, TextSelection, Selection, Fragment, Slice, keymap, history,
  undo, redo, closeHistory, baseKeymap, toggleMark, setBlockType, lift, wrapIn, splitListItem,
  wrapInList, liftListItem, chainCommands, exitCode,
} from './pm-kit.js'
import {imageSource} from './client.js'
import {linkTarget,parseBody} from './post-body.js'

const nodes = markdown.spec.nodes.remove('image').update('heading',{
  ...markdown.spec.nodes.get('heading'), content:'inline*',
  parseDOM:[{tag:'h2',attrs:{level:2}},{tag:'h3',attrs:{level:3}}],
}).addToEnd('photo',{
  group:'block', atom:true, draggable:true,
  attrs:{url:{},caption:{default:''},id:{default:null}},
  toDOM(node) { return ['figure',['img',{src:node.attrs.url,alt:node.attrs.caption}]] },
}).addToEnd('reference',{
  inline:true, group:'inline', atom:true, selectable:true,
  attrs:{id:{},title:{},version:{default:null}},
  toDOM({attrs}) { return ['span',{class:'post-reference'},attrs.title] },
})
const marks = markdown.spec.marks.addToEnd('strike',{
  parseDOM:[{tag:'s'},{tag:'del'}],toDOM:() => ['s',0],
}).update('link',{
  ...markdown.spec.marks.get('link'),
  parseDOM:[{tag:'a[href]',getAttrs(dom) {
    const href = dom.getAttribute('href')
    return /^https?:\/\/[^\s]+$/i.test(href) ? {href} : false
  }}],
})
export const schema = new Schema({nodes,marks})
const n = schema.nodes, m = schema.marks
export const photoCount = doc => {
  let count = 0
  doc.descendants(node => { if (node.type === n.photo) count++ })
  return count
}

export function insertPhotos(state,images) {
  // Insert the whole batch at once. At the end of a post ProseMirror can
  // select a new atom, so a second replaceSelection could remove the first.
  const blocks = images.map(image => n.photo.create(image))
  const tr = closeHistory(state.tr).replaceSelection(new Slice(Fragment.from(blocks),0,0))
  if (tr.doc.lastChild.type === n.photo) {
    tr.insert(tr.doc.content.size,n.paragraph.create())
    tr.setSelection(TextSelection.atEnd(tr.doc))
  }
  return tr
}

// Restore only the same link targets and inline formatting the reader allows.
// A collected post remains an atomic reference, including during Agent edits.
function readInline(tokens,versions) {
  const result = [], stack = []
  let marks = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.nesting === 1) {
      const target = token.type === 'link_open' && linkTarget(token.attrGet('href'))
      if (target?.id) {
        let title = ''
        while (++i < tokens.length && tokens[i].type !== 'link_close') title += tokens[i].content
        result.push(n.reference.create({id:target.id,title,version:versions.get(target.id)},null,marks))
        continue
      }
      stack.push(marks)
      const mark = target?.href ? m.link.create({href:target.href,title:token.attrGet('title')})
        : ({strong:m.strong,em:m.em,s:m.strike})[token.tag]?.create()
      if (mark) marks = mark.addToSet(marks)
    } else if (token.nesting === -1) {
      marks = stack.pop()
    } else if (token.type === 'softbreak' || token.type === 'hardbreak') {
      result.push(n.hard_break.create(null,null,marks))
    } else if (token.content) {
      result.push(schema.text(token.content,token.type === 'code_inline' ? m.code.create().addToSet(marks) : marks))
    }
  }
  return result
}

export function deserializePost({id,body = '',images = [],links = []}) {
  const versions = new Map(links.filter(l => l.purpose === 'reading').map(l => [l.target,l.version]))
  images = images.map(image => ({
    url:imageSource(image),id:image.id || null,caption:image.caption || '',
  }))
  const {tokens,cover,legacy} = parseBody(body,images)
  const blocks = []
  const stack = [{children:blocks}]
  for (const token of tokens) {
    const parent = stack.at(-1)
    if (token.nesting === 1) {
      const type = n[token.type.slice(0,-5)] // paragraph_open, list_item_open, etc.
      const attrs = type === n.heading ? {level:Number(token.tag[1])}
        : type === n.ordered_list ? {order:Number(token.attrGet('start') || 1)} : null
      stack.push({type,attrs,children:[]})
    } else if (token.nesting === -1) {
      const {type,attrs,children} = stack.pop()
      stack.at(-1).children.push(type.createAndFill(attrs,children))
    } else if (token.type === 'inline') {
      parent.children.push(...readInline(token.children,versions))
    } else if (token.type === 'attachment') {
      parent.children.push(n.photo.create(token.image))
    } else if (token.type === 'hr') {
      parent.children.push(n.horizontal_rule.create())
    } else if (token.type === 'code_block' || token.type === 'fence') {
      const text = token.content.replace(/\n$/,'')
      parent.children.push(n.code_block.create({params:token.info || ''},text ? schema.text(text) : null))
    }
  }
  if (blocks.at(-1)?.type === n.photo) blocks.push(n.paragraph.create())
  return {id,body,images,links,doc:n.doc.createAndFill(null,blocks),cover,legacy}
}

// A reference preserves the exact version the author selected, even after
// removing it from the collection. Markdown alone does not establish evidence.
function references(doc) {
  const found = new Map()
  doc?.descendants(node => {
    if (node.type !== n.reference) return
    const {id,version} = node.attrs
    if (version == null) return // Older clients saved plain Markdown links.
    if (!Number.isSafeInteger(version) || version < 1 || (found.has(id) && version !== found.get(id))) {
      throw new Error('同一篇帖子引用的版本不一致，请重新插入最新版本。')
    }
    found.set(id,version)
  })
  return found
}

export function referenceChanges(doc,original) {
  const next = references(doc)
  const before = references(original?.doc)
  if (next.has(original?.id)) throw new Error('不能引用当前正在编辑的帖子，请移除这条引用。')
  if (next.size === before.size && [...next].every(([id,version]) => before.get(id) === version)) return
  const links = []
  // Preserve independent evidence, notes and non-inline reading links created
  // elsewhere. Only remove a reading link when its last inline reference goes.
  for (const {target,version,purpose,note} of original?.links || []) {
    const link = {target,version,purpose}
    if (note) link.note = note
    if (purpose === 'reading') {
      if (before.has(target) && !next.has(target)) continue
      if (next.has(target)) link.version = next.get(target)
      next.delete(target)
    }
    links.push(link)
  }
  for (const [target,version] of next) links.push({target,version,purpose:'reading'})
  if (links.length > 32) throw new Error('每篇帖子最多保留 32 条引用，请减少引用后再试。')
  return links
}

// Keep Markdown readable for other clients. Attachment numbers refer to this
// item's image array only. An unused CommonMark reference records the cover,
// so even a post with just an independent cover has an unambiguous layout.
export function serializePost(doc,cover,legacy = false) {
  // Older posts shared their first image with the feed. Preserve that format
  // while the images stay together at the start, without duplicating uploads.
  if (legacy && cover && doc.firstChild?.type === n.photo && doc.firstChild.attrs.url === cover.url) {
    const leading = []
    while (doc.maybeChild(leading.length)?.type === n.photo) leading.push(doc.child(leading.length).attrs)
    if (leading.length === photoCount(doc)) {
      const rest = serializePost(doc.cut(leading.length))
      if (rest.body) return {body:rest.body,images:leading}
    }
  }
  const images = cover ? [cover] : []
  const serializer = new MarkdownSerializer({
    ...defaultMarkdownSerializer.nodes,
    photo(state,node) {
      images.push(node.attrs)
      state.write('![](attachment:' + images.length + ')')
      state.closeBlock(node)
    },
    reference(state,node) {
      state.write('[' + state.esc(node.attrs.title) + '](/i/' + encodeURIComponent(node.attrs.id) + ')')
    },
  },{
    ...defaultMarkdownSerializer.marks,
    strike:{open:'~~',close:'~~',mixable:true,expelEnclosingWhitespace:true},
  },{escapeExtraCharacters:/~/g})
  let body = serializer.serialize(doc,{tightLists:true}).trim()
  if (images.length) body += '\n\n[symbia-cover]: attachment:' + (cover ? 1 : 0)
  return {body:body.trim(),images}
}

export function plainText(doc) {
  return doc.textBetween(0,doc.content.size,'\n',node => node.attrs.title || '')
}

// Treat embedded images, links and references as anchors. AI sees text only.
// Update ranges back-to-front in one undoable transaction. The structure and
// the parts outside the selection remain untouched.
function runsOfText(doc,from,to) {
  const runs = []
  doc.nodesBetween(from,to,(node,pos) => {
    if (!node.isText || m.link.isInSet(node.marks)) return
    const start = Math.max(from,pos), end = Math.min(to,pos+node.nodeSize)
    if (start === end) return
    const text = node.text.slice(start-pos,end-pos)
    const last = runs.at(-1)
    if (last && last.to === start) { last.to = end; last.text += text }
    else runs.push({from:start,to:end,text})
  })
  return runs.filter(run => run.text.trim())
}

function paragraphs(lines,open) {
  const blocks = lines.map(line => n.paragraph.create(null,schema.text(line)))
  return new Slice(Fragment.from(blocks),open,open)
}

export function writingTarget(state,mode,range = state.selection) {
  const {doc} = state
  const selected = range.from !== range.to
  const from = selected ? range.from : 0
  const to = selected ? range.to : doc.content.size
  const runs = runsOfText(doc,from,to)
  const words = runs.map(run => run.text).join('\n')
  if (selected && !words.trim()) throw new Error('请选中文字，或将光标放在要写入的位置')
  return {
    selected:selected ? words : '', text:selected ? '' : words,
    apply(result) {
      if (!result.trim()) throw new Error('没有可以采用的文字')
      const lines = result.trim().split(/[\r\n]+/).filter(line => line.trim())
      const tr = closeHistory(state.tr)
      // A pending suggestion must not inherit marks from an unrelated caret.
      if (range !== state.selection) tr.setStoredMarks(null)
      if (!selected && mode === 'write') {
        if (range !== state.selection) tr.setSelection(TextSelection.create(doc,range.from)).setStoredMarks(range.marks)
        if (lines.length === 1) return tr.insertText(lines[0])
        // A multi-paragraph suggestion stands on its own, even at the start
        // of an existing paragraph. Do not join the last line to the draft.
        return tr.replaceSelection(paragraphs(lines,0))
      }
      if (!runs.length) throw new Error('请先写一点正文')
      if (lines.length !== runs.length) {
        const start = runs[0].from, end = runs.at(-1).to
        // A rewritten paragraph count has no unambiguous mapping across a
        // photo, reference or structured block. Never delete those anchors.
        if (runs.length > 1) {
          let structured = false
          doc.nodesBetween(start,end,node => {
            if (node.isText ? m.link.isInSet(node.marks) : node.type !== n.paragraph) structured = true
          })
          if (structured) throw new Error('建议改变了段落数量。为保留图片、链接和排版，请让 Agent 保持原分段，或选中一段再改。')
        }
        return tr.replaceRange(start,end,paragraphs(lines,1))
      }
      for (let i=runs.length-1;i>=0;i--) {
        const run = runs[i]
        const next = lines[i]
        if (run.text === next) continue
        // Preserve matching prefix and suffix along with their inline marks.
        let left = 0, right = 0
        const overlap = Math.min(run.text.length,next.length)
        while (left < overlap && run.text[left] === next[left]) left++
        while (right < overlap-left && run.text.at(-1-right) === next.at(-1-right)) right++
        tr.insertText(next.slice(left,next.length-right),run.from+left,run.to-right)
      }
      return tr
    },
  }
}

// Keep the request's original scope while the author continues editing. A
// transaction from a different document (or a missed update) breaks the chain.
export function trackWritingTarget(state,mode) {
  const {selected,text} = writingTarget(state,mode)
  let doc = state.doc
  const {from,to} = state.selection
  const range = {from,to,marks:state.storedMarks}
  const whole = !selected && mode !== 'write'
  const original = whole ? doc : selected ? doc.slice(from,to) : null
  const stale = '原文已修改，请重新选中文字或根据当前正文生成建议。'
  return {
    selected,text,
    map(tr) {
      if (!doc || tr.before !== doc) { doc = null; return }
      doc = tr.doc
      if (!tr.docChanged || whole) return
      // Exclude text inserted just outside the two selection boundaries.
      const start = tr.mapping.mapResult(range.from,1)
      const end = selected ? tr.mapping.mapResult(range.to,-1) : start
      if (start.deletedAcross || end.deletedAcross || (selected && start.pos >= end.pos)) {
        doc = null
        return
      }
      range.from = start.pos
      range.to = end.pos
    },
    apply(result,currentState) {
      if (!doc || doc !== currentState.doc) throw new Error(stale)
      if (whole && !doc.eq(original)) throw new Error(stale)
      if (selected && !doc.slice(range.from,range.to).eq(original)) throw new Error(stale)
      if (!original && !doc.resolve(range.from).parent.inlineContent) throw new Error(stale)
      return writingTarget(currentState,mode,range).apply(result)
    },
  }
}

function inside(state,type) {
  const pos = state.selection.$from
  for (let i=pos.depth;i>0;i--) if (pos.node(i).type === type) return true
  return false
}
const kinds = {heading:n.heading,list:n.bullet_list,quote:n.blockquote}
const mark = {bold:m.strong,italic:m.em,code:m.code,strike:m.strike,link:m.link}
function active(state,kind) {
  if (kinds[kind]) return inside(state,kinds[kind])
  const {empty,from,to,$from} = state.selection
  return empty ? !!mark[kind].isInSet(state.storedMarks || $from.marks())
    : state.doc.rangeHasMark(from,to,mark[kind])
}

export function startEditor(mount,ctx,{doc,changed,selectionChanged,onTransaction,attach,link,caption}) {
  const {el,icon} = ctx
  const enter = chainCommands(splitListItem(n.list_item),liftListItem(n.list_item),baseKeymap.Enter)
  const br = (state,dispatch) => {
    dispatch(state.tr.replaceSelectionWith(n.hard_break.create()).scrollIntoView())
    return true
  }
  // A legacy first image must not become the default selection. Typing
  // immediately after focusing the editor would otherwise replace it.
  const selection = doc && Selection.findFrom(doc.resolve(0),1,true)
  const state = EditorState.create({schema,doc,selection,plugins:[
    history({depth:40}),
    keymap({'Mod-b':toggleMark(m.strong),'Mod-i':toggleMark(m.em),'Mod-k':()=>{link();return true},
      'Mod-z':undo,'Mod-y':redo,'Shift-Mod-z':redo,'Shift-Enter':chainCommands(exitCode,br),Enter:enter}),
    keymap(baseKeymap),
  ]})
  function photoView(node,view,getPos) {
    const dom = el('figure',null,'writer-photo')
    const img = el('img')
    img.src = node.attrs.url
    img.alt = node.attrs.caption
    const actions = el('div')
    const edit = el('button',node.attrs.caption ? '修改图注' : '添加图注')
    edit.type = 'button'
    edit.onclick = () => caption(node.attrs.caption,value => {
      const pos = getPos()
      if (pos != null) view.dispatch(view.state.tr.setNodeAttribute(pos,'caption',value))
    })
    const remove = el('button')
    remove.type = 'button'
    remove.setAttribute('aria-label','移除正文图片')
    remove.append(icon('close'))
    remove.onclick = () => {
      const pos = getPos()
      if (pos != null) view.dispatch(view.state.tr.delete(pos,pos+node.nodeSize))
      view.focus()
    }
    actions.append(edit,remove)
    dom.append(img,actions)
    if (node.attrs.caption) dom.append(el('figcaption',node.attrs.caption))
    return {dom,stopEvent:e=>actions.contains(e.target)}
  }

  const view = new EditorView({mount},{
    state,
    attributes:{role:'textbox','aria-label':'正文','aria-multiline':'true',class:'post-body compose-body'},
    nodeViews:{photo:photoView},
    scrollMargin:{top:150,bottom:25,left:0,right:0},
    handleDOMEvents:{
      paste(view,event) {
        const files = [...event.clipboardData.files]
        if (!files.length) return false
        event.preventDefault()
        attach(files)
        return true
      },
      drop(view,event) {
        const files = [...event.dataTransfer.files]
        if (!files.length) return false
        event.preventDefault()
        const pos = view.posAtCoords({left:event.clientX,top:event.clientY})
        if (pos) view.dispatch(view.state.tr.setSelection(
          Selection.near(view.state.doc.resolve(pos.pos))))
        attach(files)
        return true
      },
      click(view,event) {
        if (event.target.closest('a')) {event.preventDefault(); return true}
        return false
      },
    },
    dispatchTransaction(tr) {
      const next = view.state.apply(tr)
      if (tr.docChanged && photoCount(next.doc)>4) return ctx.toast('正文最多插入 4 张图片')
      view.updateState(next)
      onTransaction?.(tr)
      if (tr.docChanged) changed(next.doc)
      selectionChanged(kind => active(next,kind))
    },
  })
  ctx.signal.addEventListener('abort',() => view.destroy(),{once:true})
  function commit(tr) {
    view.dispatch(tr.scrollIntoView())
    view.focus()
  }
  return {
    get state() {return view.state},
    focus() { view.focus() },
    format(kind) {
      const {state,dispatch} = view
      const on = active(state,kind)
      const cmd = kind === 'heading' ? setBlockType(on ? n.paragraph : n.heading,on ? {} : {level:2})
        : kind === 'quote' ? on ? lift : wrapIn(n.blockquote)
        : kind === 'list' ? on ? liftListItem(n.list_item) : wrapInList(n.bullet_list)
        : toggleMark(mark[kind])
      cmd(state,dispatch)
      view.focus()
    },
    setLink(label,href) {
      const {state} = view
      const {from,to} = state.selection
      const tr = state.tr
      if (href) {
        const link = m.link.create({href})
        if (label === state.doc.textBetween(from,to)) tr.addMark(from,to,link)
        else tr.replaceSelectionWith(schema.text(label,[link]),false)
      } else tr.removeMark(from,to,m.link)
      commit(tr)
    },
    insertPost({id,title,version}) {
      if (!Number.isSafeInteger(version) || version < 1) return ctx.toast('请重新收集这篇帖子，获取最新版本。')
      const tr = view.state.tr.replaceSelectionWith(n.reference.create({id,title,version}),false)
      // Reject mixed versions before inserting. Replacing the selected old
      // reference is still allowed if no other copy remains in the article.
      try { references(tr.doc) }
      catch (error) { return ctx.toast(error.message) }
      commit(tr)
    },
    insertPhotos(images) { commit(insertPhotos(view.state,images)) },
    apply(tr) {
      if (tr.before !== view.state.doc) throw new Error('原稿已变化，请重新选择要修改的文字。')
      commit(tr)
    },
  }
}
