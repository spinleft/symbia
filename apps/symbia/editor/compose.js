import {renderBody} from './post-body.js'
import {mimeTypes, readImage} from './writer-image.js'
import {createWriterAgent} from './writer-agent.js'
import {createWriterBox} from './writer-box.js'
import {restoreDraft,autosave} from './drafts.js'
import {startEditor, trackWritingTarget, deserializePost, serializePost, plainText, photoCount, referenceChanges} from './writer-rich.js'

function headline(el, title) {
  el.textContent = title
  const phrases = title.match(/^(.{5,12}[，：])(.{5,14})$/u)
  if (!phrases) return
  el.replaceChildren(...phrases.slice(1).map(text => {
    const span = document.createElement('span')
    span.textContent = text
    return span
  }))
}

// Each WebView edits a single server slot for the signed-in account.
export function openDraft(editing) {
  const key = editing ? editing.kind + ':' + editing.key : 'new'
  const original = editing && deserializePost(editing)
  return {
    key,items:[],title:editing?.title || '',original,revision:null,images:[],
    doc:original?.doc || null,cover:original?.cover || null,
  }
}

// Keep the exact source for title-only edits, including older Markdown forms.
function content({doc,cover,original}) {
  if (original && cover === original.cover && doc.eq(original.doc)) return original
  return serializePost(doc,cover,original?.legacy)
}

export function draftPayload(draft) {
  const {body,images} = content(draft)
  const links = referenceChanges(draft.doc,draft.original)
  return {
    title:draft.title.trim(),body,
    ...(links && {links}),
    images:images.map(({id,url,caption}) => {
      if (id) return {id,caption}
      return {data:url.split(',')[1],caption:caption.trim()}
    }),
  }
}
const titleLimit = 180
const bodyLimit = 12000

function cardPreview({el,icon,user},makeAvatar,choose,remove,post) {
  const panel = el('section',null,'compose-feed')
  const label = el('h2')
  label.append(icon('grid'),'首页卡片预览')
  const card = el('article',null,'compose-card')
  const cover = el('div',null,'cover')
  const empty = el('button',null,'writer-cover-empty')
  empty.append(icon('pictures'),el('strong','添加封面'),el('small','可选，仅在首页卡片展示'))
  empty.onclick = choose
  empty.setAttribute('aria-label','添加封面')
  const tools = el('div',null,'cover-actions')
  const replace = el('button','更换封面')
  replace.onclick = choose
  const clear = el('button')
  clear.setAttribute('aria-label','移除封面')
  clear.title = '移除封面'
  clear.append(icon('close'))
  clear.onclick = remove
  tools.append(replace,clear)
  const byline = el('div',null,'byline')
  const time = el('time','刚刚')
  const date = new Date(post?.createdAt)
  if (Number.isFinite(date.getTime())) {
    time.dateTime = date.toISOString()
    time.title = date.toLocaleString('zh-CN')
    time.textContent = date.toLocaleDateString('zh-CN',{
      year:date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
      month:'long',day:'numeric',
    })
  }
  byline.append(makeAvatar(),user?.name || '我',time)
  const text = el('div',null,'story')
  const title = el('h2')
  const excerpt = el('p')
  text.append(title,excerpt)
  const metrics = el('div',null,'details')
  for (const [glyph,key] of [['heart','likes'],['comment','comments'],['bookmark','bookmarks']]) {
    const metric = el('span',null,'metric')
    metric.append(icon(glyph),String(post?.[key] ?? 0))
    metrics.append(metric)
  }
  card.append(byline,text,cover,empty,tools,metrics)
  panel.append(label,card)
  let previous
  function update(current,words,busy,reviewing) {
    const heading = current.title.trim()
    headline(title,heading || '帖子标题')
    title.className = heading ? '' : 'placeholder'
    excerpt.textContent = current.cover ? '' : words.replace(/\s+/g,' ').trim().slice(0,150)
    empty.disabled = replace.disabled = clear.disabled = busy
    empty.hidden = !!current.cover || reviewing
    cover.hidden = !current.cover
    tools.hidden = !current.cover || reviewing
    if (previous === current.cover) return
    previous = current.cover
    cover.replaceChildren()
    if (previous) {
      const img = el('img')
      img.src = previous.url
      img.alt = '首页封面'
      cover.append(img)
    }
  }
  return {panel,update}
}

export async function renderCompose(root,ctx,editing) {
  const {el,icon,user,signal,toast} = ctx
  const owner = user.id
  const current = openDraft(editing)
  await restoreDraft(ctx,current)
  if (signal.aborted) return
  const pending = editing?.kind === 'pending'
  const textOnly = pending && !editing.article
  const mode = pending ? '编辑待确认草稿' : editing ? '编辑帖子' : '发布帖子'
  const action = pending ? '保存草稿' : editing ? '保存修改' : '发布'
  const submitIcon = editing ? 'check' : 'send'
  let reviewing = false, reading = false, submitting = false, editScroll = 0

  function button(label,cls,click,glyph,show = false) {
    const node = el('button',null,cls)
    node.type = 'button'
    node.title = label
    node.setAttribute('aria-label',label)
    if (glyph) node.append(icon(glyph))
    if (show) node.append(label)
    node.onclick = click
    return node
  }
  function avatar() {
    const badge = el('span',Array.from(user?.name || '我')[0],'initial')
    badge.setAttribute('aria-hidden','true')
    badge.style.setProperty('--hue',owner.codePointAt(0)*137 % 360)
    return badge
  }
  const page = el('section',null,'compose')
  page.classList.toggle('text-only',textOnly)
  page.setAttribute('aria-label',mode)
  const sheet = el('div',null,'compose-sheet')
  const header = el('div',null,'compose-head')
  const back = button('返回','page-back',ctx.back,'back')
  const status = el('span','','compose-status')
  status.setAttribute('role','status')
  const retry = button('重试保存','compose-retry',() => saveNow(),null,true)
  retry.hidden = true
  let saveState = current.revision ? '已恢复草稿' : ''
  const storage = autosave(current,owner,(label,error) => {
    if (signal.aborted) return
    saveState = label
    discard.hidden = false
    retry.hidden = !error
    status.textContent = label
    status.title = label
    status.classList.toggle('unsaved',!!error)
    if (error) toast(label)
  })
  const saveNow = () => storage.flush().catch(() => {})
  ctx.beforeLeave = async () => {
    if (submitting || reading) return false
    try { await storage.flush() }
    catch { return false }
    return true
  }
  document.addEventListener('visibilitychange',() => {
    if (document.hidden) saveNow()
  },{signal})
  window.addEventListener('pagehide',saveNow,{signal})
  window.addEventListener('beforeunload',event => {
    if (current.saving || current.dirty) {
      saveNow()
      event.preventDefault()
      event.returnValue = true
    }
  },{signal})
  const review = button('预览','compose-review',toggleReview,'eye',true)
  const submit = button(editing ? action : mode,'publish',publish,submitIcon)
  submit.append(action)
  header.append(back,avatar(),el('strong',user?.name || '我'),status,retry,review,submit)
  const editor = el('div',null,'compose-editor')
  const heading = el('div',null,'compose-heading')
  const title = el('textarea',null,'compose-title')
  title.rows = 1
  title.maxLength = titleLimit
  title.value = current.title
  title.readOnly = !!editing?.fixedTitle
  title.placeholder = '写个标题'
  title.setAttribute('aria-label','标题')
  title.onkeydown = e => {
    if (e.key !== 'Enter' || e.isComposing) return
    e.preventDefault()
    rich.focus()
  }
  const titleCount = el('small')
  heading.append(title,titleCount)

  const toolbar = el('div',null,'compose-tools')
  toolbar.setAttribute('role','group')
  toolbar.setAttribute('aria-label','正文排版')
  const body = el('div',null,'compose-body')
  const controls = new Map()
  const glyphs = {list:'bullet-list',quote:'quotation',code:'brackets',link:'link'}
  const symbols = {heading:'H₂',bold:'B',italic:'I',strike:'S'}
  const formats = {heading:'小标题',bold:'加粗',italic:'斜体',strike:'删除线',list:'无序列表',quote:'引用',code:'行内代码',link:'插入链接'}
  for (const [kind,label] of Object.entries(formats)) {
    if (kind === 'list' || kind === 'link') toolbar.append(el('i',null,'compose-separator'))
    const tool = button(label,'compose-tool',() => kind === 'link' ? link() : rich.format(kind),glyphs[kind])
    if (symbols[kind]) tool.append(el('span',symbols[kind],'tool-' + kind))
    tool.onmousedown = e => e.preventDefault()
    tool.setAttribute('aria-pressed','false')
    toolbar.append(tool)
    controls.set(kind,tool)
  }
  function chooser(forCover) {
    const file = el('input')
    file.type = 'file'
    file.multiple = !forCover
    file.accept = mimeTypes.join(',')
    file.hidden = true
    file.onchange = () => { attach([...file.files],forCover); file.value = '' }
    toolbar.append(file)
    return () => file.click()
  }
  const chooseCover = chooser(true)
  const add = button('插入图片','compose-tool',chooser(false),'image')
  add.hidden = textOnly
  add.title = '在光标处插入图片，可粘贴或拖放。最多 4 张，单张最高 8K、144 MiB'
  add.onmousedown = e=>e.preventDefault()
  const boxJump = button('打开帖子收集箱','compose-tool box-jump',() => {
    if (agentOpen) toggleAgent(false)
    box.querySelector('input').focus({preventScroll:true})
    box.scrollIntoView({block:'start'})
  },'book')
  boxJump.hidden = textOnly
  let agentOpen = false, agent
  const toggle = button('Agent','write-action',() => toggleAgent(!agentOpen),'agent',true)
  toggle.setAttribute('aria-controls','writer-agent')
  toggle.setAttribute('aria-expanded','false')
  toggle.onmousedown = e => e.preventDefault()
  toolbar.append(add,boxJump,toggle)
  editor.append(heading,toolbar,body)

  const info = el('div',null,'compose-info')
  const note = el('small')
  const notice = pending ? '自动保存仅保留编辑进度。点击「保存草稿」后再审核新版本。'
    : ctx.localPostAnalysis ? (editing ? '更新后' : '发布后') + '公开可见，自部署模型将自动分析帖子文本'
    : editing ? '保存后会更新原帖，保留已有评论和互动'
    : '公开可见，社区 AI 可引用帖子内容'
  note.append(icon(pending ? 'lock' : 'info'),notice)
  const bodyCount = el('small')
  const discard = button(editing ? '放弃本次修改' : '放弃草稿','compose-retry',async () => {
    if (submitting || reading) return
    if (!window.confirm(editing ? '放弃尚未提交的修改，恢复到上次提交的版本？' : '删除这份草稿和收集箱中的记录？')) return
    submitting = true
    editor.inert = side.inert = true
    sync()
    try {
      await storage.discard()
      if (signal.aborted) return
      location.reload()
    } catch (err) {
      if (signal.aborted) return
      submitting = false
      editor.inert = side.inert = false
      sync()
      toast(err.message || '无法放弃草稿，请重试')
    }
  },null,true)
  info.append(note,discard,bodyCount)
  const sample = el('div',null,'compose-sample')
  sample.hidden = true
  sheet.append(header,editor,sample,info)
  const side = el('aside',null,'compose-side')
  const card = cardPreview(ctx,avatar,chooseCover,() => { current.cover = null; sync() },pending ? null : editing)
  card.panel.hidden = textOnly
  const box = createWriterBox(ctx,{items:current.items,exclude:current.original?.id,insert:post => rich.insertPost(post),
    changed:() => storage.schedule(true)})
  side.append(card.panel,box)
  page.append(sheet,side)
  root.append(page)

  let watching = false, previous
  const rich = startEditor(body,ctx,{
    doc:current.doc, attach, link, caption,
    changed(doc) { current.doc = doc; sync() },
    onTransaction(tr) { agent?.map(tr) },
    selectionChanged(active) {
      for (const [kind,tool] of controls) tool.setAttribute('aria-pressed',String(active(kind)))
      if (agentOpen) updateAgent()
    },
  })
  current.doc = rich.state.doc
  agent = createWriterAgent(ctx,{
    close:() => toggleAgent(false),
    capture:mode => ({title:current.title,target:trackWritingTarget(rich.state,mode)}),
    apply(target,result) {
      if (reading || submitting || reviewing) throw new Error('请回到编辑状态后再采用建议。')
      const tr = target.apply(result,rich.state)
      if (content({...current,doc:tr.doc}).body.length > bodyLimit) throw new Error('采用后正文会超长，请先让 Agent 精简内容')
      rich.apply(tr)
    },
  })
  agent.panel.hidden = true
  page.append(agent.panel)
  page.addEventListener('keydown',e => {
    if (e.key !== 'Escape' || e.isComposing || !agentOpen || reviewing || e.target.closest('dialog')) return
    e.preventDefault()
    e.stopPropagation()
    toggleAgent(false)
  })
  title.oninput = () => { sync(); if (agentOpen) updateAgent() }
  sync()
  watching = true

  function sync() {
    current.title = title.value.replace(/[\r\n]+/g,' ')
    if (title.value !== current.title) title.value = current.title
    const words = plainText(current.doc)
    const count = photoCount(current.doc)
    const hasBody = !!words.trim() || !!count
    const empty = !current.title.trim() && !hasBody && !current.cover
    titleCount.textContent = title.value.length + ' / ' + titleLimit
    const length = content(current).body.length
    bodyCount.textContent = length + ' / ' + bodyLimit
    bodyCount.className = length > bodyLimit ? 'over-limit' : ''
    if (watching && (current.doc !== previous.doc || current.title !== previous.title || current.cover !== previous.cover))
      storage.schedule(current.cover !== previous.cover || count !== previous.count)
    previous = {doc:current.doc,title:current.title,cover:current.cover,count}
    const state = reading ? '正在处理图片…' : length > bodyLimit ? '正文超出长度限制'
      : saveState
    if (state !== status.textContent) status.textContent = state
    add.disabled = reading || count >= 4
    box.inert = submitting || reading
    box.hidden = textOnly || reviewing
    toggle.disabled = reading || submitting
    const chatting = agentOpen && !reviewing
    toggle.setAttribute('aria-expanded',String(chatting))
    side.hidden = textOnly || chatting
    agent.panel.hidden = !chatting
    agent.panel.inert = reading || submitting
    page.classList.toggle('with-agent',chatting)
    review.disabled = reading || submitting || empty
    discard.hidden = !(current.dirty || current.revision || current.saving || saveState)
    discard.disabled = reading || submitting
    submit.disabled = reading || submitting || !current.title.trim() || !hasBody || length > bodyLimit
    back.disabled = submitting
    card.update(current,words,reading || submitting,reviewing)
  }

  function updateAgent() {
    const {doc,selection} = rich.state
    const selectionSize = selection.empty ? 0 : doc.textBetween(selection.from,selection.to).length
    agent.update({title:current.title,hasText:!!doc.textContent.trim(),selectionSize})
  }
  function toggleAgent(open) {
    agentOpen = open
    sync()
    if (open) {
      updateAgent()
      if (!matchMedia('(max-width: 900px)').matches) agent.focus()
    } else toggle.focus({preventScroll:true})
  }

  function editFields(name,fields,apply) {
    const dialog = el('dialog',null,'compose-guide')
    dialog.setAttribute('aria-label',name)
    const form = el('form')
    const head = el('h2',name)
    head.append(button('关闭','compose-tool',() => dialog.close(),'close'))
    form.append(head)
    const inputs = fields.map(([label,value,hint,max]) => {
      const field = el('label',label)
      const input = el('input')
      input.placeholder = hint
      input.value = value
      input.maxLength = max
      field.append(input)
      form.append(field)
      return input
    })
    const error = el('p')
    error.setAttribute('role','alert')
    const ok = el('button','确定','primary')
    ok.type = 'submit'
    form.append(error,ok)
    form.onsubmit = e => {
      e.preventDefault()
      const msg = apply(...inputs.map(input=>input.value.trim()))
      if (msg) { error.textContent = msg; return }
      dialog.close()
    }
    dialog.append(form)
    dialog.onclose = () => {dialog.remove(); if (!signal.aborted) rich.focus()}
    sheet.append(dialog)
    dialog.showModal()
    inputs[0].focus()
  }
  function caption(value,apply) {
    editFields('图片说明',[['图注',value,'写一句图片说明（可选）',180]],text=>{ apply(text) })
  }
  function link() {
    const {doc,selection} = rich.state
    const {from,to,$from,$to} = selection
    if (!$from.sameParent($to)) return toast('请选择同一段中的文字')
    const selected = doc.textBetween(from,to)
    const url = /^https?:\/\/\S+$/i.test(selected) ? selected : ''
    editFields('插入链接',[['链接地址',url,'https://',2000],['显示文字',url ? '' : selected,'默认使用链接地址',500]],(href,label) => {
      if (!/^https?:\/\/\S+$/i.test(href) || !URL.canParse(href)) return '请输入有效的网页地址'
      rich.setLink(label || href,href)
    })
  }

  async function attach(files,forCover = false) {
    if (reading || reviewing || submitting || !files.length) return
    if (textOnly) return toast('此类草稿目前只支持文字。')
    if (!forCover && files.length + photoCount(current.doc)>4) return toast('正文最多插入 4 张图片')
    reading = true
    if (!forCover) body.inert = true
    sync()
    try {
      // Decode one 8K file at a time to bound peak memory on mobile.
      const images = []
      for (const file of files) {
        images.push(await readImage(file))
        if (signal.aborted) return
      }
      if (forCover) current.cover = images[0]
      else {
        body.inert = false
        rich.insertPhotos(images)
      }
    } catch (err) {
      if (!signal.aborted) toast(err.message)
    } finally {
      reading = false
      body.inert = false
      if (!signal.aborted) sync()
    }
  }
  for (const zone of [card.panel,editor]) {
    zone.ondragover = e => {
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      zone.classList.add('with-drop')
    }
    zone.ondragleave = e => {
      if (!zone.contains(e.relatedTarget)) zone.classList.remove('with-drop')
    }
    zone.ondrop = e => {
      zone.classList.remove('with-drop')
      if (!e.defaultPrevented && e.dataTransfer.files.length) {
        e.preventDefault()
        attach([...e.dataTransfer.files],zone === card.panel)
      }
    }
  }
  function toggleReview() {
    const view = root
    if (!reviewing) editScroll = view.scrollTop
    reviewing = !reviewing
    editor.hidden = reviewing
    sample.hidden = !reviewing
    const label = reviewing ? '继续编辑' : '预览'
    review.title = label
    review.setAttribute('aria-label',label)
    review.replaceChildren(icon(reviewing ? 'edit' : 'eye'),label)
    sync()
    if (!reviewing) {
      sample.replaceChildren()
      view.scrollTop = editScroll
      return
    }
    page.scrollIntoView({block:'start'})
    const prose = el('div')
    const {body,images} = content(current)
    renderBody(prose,body || '还没有正文',{images,photo(image) {
      const figure = el('figure')
      const photo = el('img')
      photo.src = image.url
      photo.alt = image.caption
      figure.append(photo)
      if (image.caption) figure.append(el('figcaption',image.caption))
      return figure
    }})
    sample.replaceChildren(el('h1',current.title.trim() || '未填写标题','compose-sample-title'),prose)
  }
  async function publish() {
    if (submitting || submit.disabled) return
    submitting = true
    editor.inert = side.inert = true
    submit.textContent = editing ? '保存中…' : '发布中…'
    sync()
    try {
      const payload = draftPayload(current)
      await storage.flush()
      if (signal.aborted) return
      if (editing) await ctx.saveEdit(payload)
      else await ctx.publish(payload)
      try { await storage.discard() }
      catch { toast('内容已提交，但草稿有更新，已为你保留') }
      ctx.afterSubmit?.()
    } catch (err) {
      if (signal.aborted) return
      submitting = false
      editor.inert = side.inert = false
      submit.replaceChildren(icon(submitIcon),action)
      sync()
      toast(err.message || (editing ? '保存失败，修改已保留' : '发布失败，草稿已保留'))
    }
  }
}
