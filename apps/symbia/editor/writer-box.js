import {asPost,authorHref} from './client.js'

const CAPACITY = 100

// Search only public posts. Author names need not be unique, so the personal
// filter is always applied to IDs, including results outside the recent feed.
function candidates(posts,query,owner) {
  const words = query.toLowerCase().split(/\s+/)
  return posts.filter(post => {
    if (owner != null && post.authorId !== owner) return false
    const text = [post.title,post.author,post.summary].join(' ').toLowerCase()
    return words.every(word => text.includes(word))
  })
}

export function createWriterBox(ctx,{items,insert,exclude,changed = () => {}}) {
  const {el,icon,posts = [],user,people = new Map(),signal} = ctx
  const box = el('section',null,'writer-box')
  box.setAttribute('aria-label','帖子收集箱')
  const heading = el('h2')
  const count = el('small')
  count.setAttribute('aria-live','polite')
  heading.append(icon('book'),'帖子收集箱',count)
  const scopes = el('div',null,'box-scopes')
  scopes.setAttribute('role','group')
  scopes.setAttribute('aria-label','帖子搜索范围')
  const form = el('form',null,'box-search')
  const input = el('input')
  input.type = 'search'
  input.autocomplete = 'off'
  input.maxLength = 240
  input.placeholder = '搜索标题、作者或关键词'
  input.setAttribute('aria-label','搜索收集箱帖子')
  const submit = el('button')
  submit.type = 'submit'
  submit.title = '搜索帖子'
  submit.setAttribute('aria-label',submit.title)
  submit.append(icon('arrow'))
  form.append(icon('search'),input,submit)

  const panel = el('div',null,'box-results')
  panel.hidden = true
  const tools = el('div',null,'box-results-head')
  const status = el('small')
  status.setAttribute('role','status')
  const results = el('div',null,'box-list')
  const more = button('加载更多',() => search(next),'box-more')
  more.hidden = true
  const collected = el('div',null,'box-list box-collected')
  const limit = el('p','收集箱最多保留 ' + CAPACITY + ' 篇帖子，移除一篇后可继续加入。','box-limit')
  limit.setAttribute('role','status')
  const empty = el('p','收集想引用的帖子，随时插入正文。','box-empty')
  tools.append(status,button('收起',close))
  panel.append(tools,results,more)
  box.append(heading,scopes,form,limit,panel,collected,empty)

  const buttons = new Map()
  let mine = false, request, next, submitted
  const community = button('社区帖子',() => scope(false))
  const personal = button('我的帖子',() => scope(true))
  scopes.append(community,personal)
  scope(false,false)
  drawCollection()

  function button(text,click,cls) {
    const node = el('button',text,cls)
    node.type = 'button'
    node.onclick = click
    return node
  }
  function scope(own,open = true) {
    mine = own
    community.setAttribute('aria-pressed',String(!mine))
    personal.setAttribute('aria-pressed',String(mine))
    if (open) return browse()
  }
  function close() {
    request?.abort()
    panel.hidden = true
    results.replaceChildren()
    buttons.clear()
    input.value = ''
    submitted = null
    submit.hidden = true
    empty.hidden = !!items.length
  }
  function postText(post) {
    const text = el('span',null,'box-text')
    const name = el('small',post.author)
    const href = authorHref(post.authorId)
    if (href) {
      const link = el('a',post.author)
      link.href = href
      link.setAttribute('aria-label',post.author + '的主页')
      name.replaceChildren(link)
    }
    text.append(el('strong',post.title),name)
    text.title = [post.title,post.summary].filter(Boolean).join('\n')
    return text
  }
  function drawCollection() {
    count.textContent = items.length ? items.length + ' / ' + CAPACITY + ' 篇' : ''
    limit.hidden = items.length < CAPACITY
    empty.hidden = !!items.length || !panel.hidden
    collected.replaceChildren()
    for (const post of items) {
      const row = el('div',null,'box-row')
      if (post.cover) {
        const image = el('img')
        image.alt = ''
        image.loading = 'lazy'
        image.onerror = () => image.remove()
        image.src = post.cover
        row.append(image)
      }
      const add = button(post.updated ? '更新' : '插入',() => {
        if (post.id === exclude) return ctx.toast('不能引用当前正在编辑的帖子。')
        if (post.updated) {
          delete post.updated
          delete post.collectedVersion
          changed()
          drawCollection()
          ctx.toast?.('收集箱已更新，正文中已有引用保持不变。')
          return
        }
        close()
        insert(post)
      },'box-insert')
      add.setAttribute('aria-label',(post.updated ? '更新版本 · ' : '插入正文 · ') + post.title)
      if (post.updated) add.title = '原帖已更新，点击后使用最新版本'
      add.onmousedown = event => event.preventDefault()
      const remove = button(null,() => {
        const index = items.indexOf(post)
        if (index === -1) return
        items.splice(index,1)
        changed()
        drawCollection()
        if (!panel.hidden) refreshButtons()
      },'box-remove')
      remove.append(icon('close'))
      remove.title = '从收集箱移除'
      remove.setAttribute('aria-label','从收集箱移除 · ' + post.title)
      row.append(postText(post),add,remove)
      collected.append(row)
    }
  }

  function refreshButtons() {
    const added = new Map(items.map(post => [post.id,post]))
    for (const {post,control,mark} of buttons.values()) {
      const previous = added.get(post.id)
      const newer = previous && post.version > (previous.collectedVersion || previous.version || 0)
      control.disabled = previous ? !newer : items.length >= CAPACITY
      control.setAttribute('data-added',String(!!previous && !newer))
      const label = newer ? '更新收集箱' : previous ? '已加入' : control.disabled ? '收集箱已满' : '加入收集箱'
      control.title = label
      control.setAttribute('aria-label',label + ' · ' + post.title)
      mark.replaceChildren(newer ? '更新' : icon(previous ? 'check' : 'plus'))
    }
  }
  function show(posts,append = false) {
    panel.hidden = false
    empty.hidden = true
    if (!append) {
      buttons.clear()
      results.replaceChildren()
      results.scrollTop = 0
    }
    for (const post of posts) {
      if (!post.id || post.id === exclude || post.human === false || buttons.has(post.id)) continue
      if (!Number.isSafeInteger(post.version) || post.version < 1) continue
      const control = button(null,() => {
        const {id,title,author,authorId,summary,cover,version} = post
        if (control.disabled || buttons.get(id)?.control !== control) return
        const index = items.findIndex(item => item.id === id)
        const saved = {id,title,author,authorId,summary,cover,version}
        if (index !== -1) {
          items[index] = saved
          ctx.toast?.('已更新收集箱，正文中的已有引用保持不变。')
        } else {
          if (items.length >= CAPACITY) return
          items.push(saved)
        }
        changed()
        drawCollection()
        refreshButtons()
        if (index === -1) collected.scrollTop = collected.scrollHeight
      },'box-pick')
      const mark = el('span')
      buttons.set(post.id,{post,control,mark})
      const row = el('div',null,'box-result')
      control.append(mark)
      row.append(postText(post),control)
      results.append(row)
    }
    refreshButtons()
  }
  function local() {
    request?.abort()
    next = null
    more.hidden = true
    const query = input.value.trim()
    submit.hidden = !query
    const matches = mine && !user ? [] : candidates(posts,query,mine ? user.id : null)
    show(matches)
    status.textContent = query ? '按回车搜索更多帖子' : resultText(query)
  }
  function resultText(query) {
    if (!buttons.size) return query ? '没有找到相关帖子' : '暂无可收集的帖子'
    return query ? '搜索结果' : '最近的帖子'
  }
  function browse() {
    local()
    const q = input.value.trim()
    if (!q || q === submitted) return search()
  }
  input.onfocus = () => { if (panel.hidden) return browse() }
  input.oninput = () => {
    submitted = null
    return browse()
  }
  submit.hidden = true
  box.onkeydown = e => {
    if (e.key === 'Escape' && !e.isComposing && !panel.hidden) {
      e.preventDefault()
      e.stopPropagation()
      input.focus()
      close()
    }
  }
  box.addEventListener('focusout', e => {
    if (!panel.hidden && e.relatedTarget && !box.contains(e.relatedTarget)) close()
  })
  // Only submit typed words explicitly. Empty searches browse the scoped
  // timeline, including an author's older posts absent from the recent feed.
  form.onsubmit = event => {
    event.preventDefault()
    submitted = input.value.trim()
    local()
    return search()
  }
  async function search(before) {
    if (mine && !user) return
    const q = input.value.trim()
    const query = new URLSearchParams({q})
    if (mine) query.set('author',user.id)
    if (before) query.set('before',before)
    request?.abort()
    request = new AbortController()
    const scoped = AbortSignal.any([signal,request.signal])
    more.disabled = true
    status.textContent = before ? '正在加载…' : '正在搜索…'
    try {
      const reply = await fetch('/home/collection?' + query,{
        credentials:'omit',cache:'no-store',signal:scoped,
      })
      if (!reply.ok) throw new Error()
      const data = await reply.json()
      if (scoped.aborted) return
      const found = []
      for (const item of data.items) {
        if (mine && item.author !== user.id) continue
        const post = asPost(item,people)
        post.author = item.authorName || post.author
        found.push(post)
      }
      // Server results are authoritative. Do not put withdrawn or superseded
      // snapshot matches back into the list after a successful search.
      const start = results.scrollHeight
      show(found,!!before)
      if (before) results.scrollTop = start
      status.textContent = resultText(q)
      next = data.next
      more.hidden = !next
    } catch {
      if (!scoped.aborted) status.textContent = before ? '加载失败，请重试' : '搜索失败，暂时只显示本页结果'
    } finally {
      if (!scoped.aborted) more.disabled = false
    }
  }
  return box
}
