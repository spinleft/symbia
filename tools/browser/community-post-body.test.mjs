import assert from 'node:assert/strict'
import {test} from 'node:test'
import {renderBody} from '../../apps/symbia/editor/post-body.js'

function element(tag) {
  return {
    tag,children:[],classList:{add() {}},
    append(...children) { this.children.push(...children) },
    replaceChildren(...children) { this.children = children },
  }
}
function render(t,source,images = []) {
  globalThis.document = {createElement:element}
  t.after(() => { delete globalThis.document })
  const root = element('div')
  renderBody(root,source,{images,photo:image => ({...element('figure'),image})})
  return root.children
}
const tags = blocks => blocks.map(block => block.tag)
const text = node => typeof node === 'string' ? node : node.textContent ?? node.children.map(text).join('')

test('modern posts place only their body attachments at paragraph boundaries, never their cover', t => {
  const images = [{caption:'首页封面'},{caption:'图一'},{caption:'图二'}]
  const blocks = render(t,[
    '![](attachment:1)', '', '开头', '', '![](attachment:3)', '',
    '中间', '![](attachment:2)', '结尾', '', '![](attachment:7)', '', '[symbia-cover]: attachment:1',
  ].join('\r\n'),images)
  assert.deepEqual(tags(blocks),['p','figure','p','figure','p'])
  assert.deepEqual(blocks.map(text),['开头','','中间','','结尾'])
  assert.equal(blocks[1].image,images[2])
  assert.equal(blocks[3].image,images[1])
})

test('an explicit no-cover layout renders the first attachment inline and leaves code untouched', t => {
  const images = [{caption:'第一幅'},{caption:'第二幅'}]
  const blocks = render(t,[
    '记录', '![](attachment:1)', '![](attachment:2)', '', '```md', '![](attachment:1)', '```',
    '', '[symbia-cover]: attachment:0',
  ].join('\n'),images)
  assert.deepEqual(tags(blocks),['p','figure','figure','pre'])
  assert.equal(blocks[1].image,images[0])
  assert.equal(blocks[2].image,images[1])
  assert.equal(blocks[3].children[0].tag,'code')
  assert.equal(text(blocks[3]),'![](attachment:1)\n')
})

test('legacy posts keep their images before the text without duplicating attachments', t => {
  const blocks = render(t,'老文章\n\n![](attachment:1)',[{id:'a'},{id:'b'}])
  assert.deepEqual(tags(blocks),['figure','figure','p'])
  assert.deepEqual(blocks.slice(0,2).map(node => node.image.id),['a','b'])
})

test('links use the SPA route or a separate safe web tab, never untrusted HTML or image sources', t => {
  const blocks = render(t,[
    '[关联帖](/i/read-1_A) [网页](https://example.org) [邮件](mailto:abc@example.org)',
    '[错误路径](/i/../bad) [伪站内](//example.org/i/other) [脚本](javascript:test)',
    '![站外图](https://example.org/private.png) <img src=x onerror=alert(1)>',
  ].join(' '))
  const nodes = blocks[0].children.filter(n => n.tag)
  assert.deepEqual(tags(nodes),['a','a'])
  const [post,external] = nodes
  assert.equal(post.href,'#/read/read-1_A')
  assert.equal(post.className,'post-reference')
  assert.equal(post.target,undefined)
  assert.equal(external.href,'https://example.org')
  assert.equal(external.target,'_blank')
  assert.equal(external.rel,'noopener noreferrer')
  assert.match(text(blocks[0]),/站外图 <img src=x onerror=alert\(1\)>/)
})

test('CommonMark preserves inline marks, line breaks, nesting and ordered list numbering', t => {
  const blocks = render(t,'## 发现\n\n**加粗** *斜体* ~~删除~~ `代码`\n续行  \n换行\n\n> 引用\n\n3. 记录\n4. 检查')
  assert.deepEqual(tags(blocks),['h2','p','blockquote','ol'])
  assert.deepEqual(tags(blocks[1].children.filter(node => node.tag)),['strong','em','s','code','br','br'])
  assert.equal(text(blocks[2]),'引用')
  assert.equal(blocks[3].start,3)
  assert.deepEqual(blocks[3].children.map(text),['记录','检查'])
})
