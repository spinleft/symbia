import MarkdownIt from './md-kit.js'

// The editor serializes Markdown. Build the preview DOM from a small allowlist
// of parsed tokens, never HTML or attributes supplied by the post.
const markdown = new MarkdownIt('commonmark',{html:false}).enable('strikethrough')
const tags = new Set(['p','strong','em','s','ol','ul','li','blockquote'])
const br = token => token?.type === 'softbreak' || token?.type === 'hardbreak'

export function linkTarget(href) {
  if (typeof href !== 'string') return null
  const internal = href.match(/^\/i\/([a-zA-Z0-9_-]{1,160})(?:#([qce])-([a-zA-Z0-9_-]{1,160}))?$/)
  if (internal) {
    const key = {q:'questionId',c:'commentId',e:'practiceId'}[internal[2]]
    if (key) return {href,route:'#/read/' + internal[1] + '?' + key + '=' + internal[3]}
    return {id:internal[1]}
  }
  if (/^\/(p|answers)\/[a-zA-Z0-9_-]{1,160}$/.test(href)) return {href}
  return /^https?:\/\/\S+$/i.test(href) ? {href} : null
}

function open(token) {
  if (token.type === 'link_open') {
    const target = linkTarget(token.attrGet('href'))
    if (!target) return null
    const link = document.createElement('a')
    if (target.id || target.route) {
      link.href = target.route || '#/read/' + target.id
      link.className = 'post-reference'
    } else {
      link.href = target.href
      link.rel = 'noopener noreferrer'
      link.target = '_blank'
    }
    return link
  }
  if (token.type === 'heading_open') {
    return document.createElement(['h1','h2'].includes(token.tag) ? 'h2' : 'h3')
  }
  if (token.hidden || !tags.has(token.tag)) return null
  const node = document.createElement(token.tag)
  if (token.tag === 'ol') node.start = Number(token.attrGet('start') || 1)
  return node
}

// A single newline can put a photo and adjacent prose in one Markdown
// paragraph. Split at each standalone attachment so figures remain blocks.
function paragraph(tokens,open,inline,close,attach) {
  const children = inline.children
  let first = 0
  function flush(end) {
    if (first >= end) return
    tokens.push(open,{...inline,children:children.slice(first,end)},close)
  }
  for (const [i,token] of children.entries()) {
    if (token.type !== 'image' || token.level !== 0) continue
    const match = /^attachment:([1-9]\d*)$/.exec(token.attrGet('src') || '')
    if (!match || (i && !br(children[i-1])) || (children[i+1] && !br(children[i+1]))) continue
    flush(i-1)
    attach(Number(match[1]))
    first = i+2
  }
  flush(children.length)
}

// Keep the editor and reader in agreement about attachment placement. The
// cover is never a body block, except on old posts that shared the first image.
export function parseBody(text,images = []) {
  const source = (text || '').replace(/\r\n?/g,'\n')
  const layout = /(?:^|\n\n)\[symbia-cover\]: attachment:([01])[ \t]*\n?$/.exec(source)
  const tokens = []
  const attach = image => tokens.push({type:'attachment',image})
  if (!layout) images.forEach(attach)
  const parsed = markdown.parse(layout ? source.slice(0,layout.index) : source,{})
  for (let i = 0; i < parsed.length; i++) {
    if (parsed[i].type === 'paragraph_open' && parsed[i+1]?.type === 'inline') {
      paragraph(tokens,parsed[i],parsed[i+1],parsed[i+2],index => {
        if (layout && index !== Number(layout[1]) && images[index-1]) attach(images[index-1])
      })
      i += 2
    } else tokens.push(parsed[i])
  }
  return {tokens,cover:layout?.[1] === '0' ? null : images[0] || null,legacy:!layout}
}

function render(container,tokens,photo) {
  const stack = [container]
  for (const token of tokens) {
    const parent = stack.at(-1)
    if (token.type === 'attachment') {
      if (photo) parent.append(photo(token.image))
    } else if (token.nesting === 1) {
      const child = open(token)
      if (child) parent.append(child)
      stack.push(child || parent)
    } else if (token.nesting === -1) {
      stack.pop()
    } else if (token.type === 'inline') {
      render(parent,token.children,null)
    } else if (br(token) || token.type === 'hr') {
      parent.append(document.createElement(br(token) ? 'br' : 'hr'))
    } else if (['code_inline','code_block','fence'].includes(token.type)) {
      const code = document.createElement('code')
      code.textContent = token.content
      if (token.type === 'code_inline') parent.append(code)
      else {
        const pre = document.createElement('pre')
        pre.append(code)
        parent.append(pre)
      }
    } else if (token.content) {
      // Text, including alternative text from non-attachment images.
      parent.append(token.content)
    }
  }
}

export function renderBody(container,text,{images = [],photo} = {}) {
  container.replaceChildren()
  container.classList.add('post-body')
  render(container,parseBody(text,images).tokens,photo)
}
