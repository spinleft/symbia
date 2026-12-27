import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createWriterAgent, writerContext, writerPayload} from '../../apps/symbia/editor/writer-agent.js'
import {EditorState,TextSelection} from '../../apps/symbia/editor/pm-kit.js'
import {schema,trackWritingTarget} from '../../apps/symbia/editor/writer-rich.js'

const connection = {id:'personal',ready:true,settingsVersion:'rev-5',models:['model']}
const choice = {connection,model:'model'}

test('selected writing uses a temporary personal request without unrelated draft material', () => {
  const selected = writerContext({mode:'write',title:'标题',text:'正文中的私人背景',selected:'待改写段落'})
  const {message,...options} = writerPayload(selected,'让语气更自然','',choice)
  assert.equal(selected.replace,true)
  assert.deepEqual(options,{
    connectionId:'personal',model:'model',settingsVersion:'rev-5',
    temporary:true,useExperiences:false,history:[],
  })
  assert.match(message,/待改写段落/)
  assert.match(message,/让语气更自然/)
  assert.doesNotMatch(message,/私人背景|【帖子标题】/)
  const next = writerPayload(selected,'再短一点','上一版结果',choice)
  assert.match(next.message,/再短一点/)
  assert.match(next.message,/上一版结果/)
  assert.doesNotMatch(next.message,/待改写段落/)
})

test('long drafts may inform new writing, but a replacement never uses a truncated input', () => {
  const text = '旧段落'.repeat(1900) + '🍞' + '新'.repeat(2199)
  const insertion = writerContext({mode:'write',text})
  assert.equal(insertion.replace,false)
  const {message} = writerPayload(insertion,'写下一段','',choice)
  assert.ok(message.length <= 4000 && message.isWellFormed())
  assert.match(message,/正文末尾节选/)
  assert.doesNotMatch(message,/旧段落/)
  const replacement = writerContext({mode:'polish',text})
  assert.equal(replacement.text,text)
  assert.throws(() => writerPayload(replacement,'精简','',choice),RangeError)
  assert.throws(() => writerPayload(insertion,'精简',text,choice),RangeError)
})

function element(tag,text,className = '') {
  return {
    tag,textContent:text,className,children:[],value:'',selectedIndex:0,
    setAttribute(name,value) { this[name] = value },
    append(...nodes) { this.children.push(...nodes) },
    replaceChildren(...nodes) { this.children = nodes },
    focus() { this.focused = true },
    remove() { this.removed = true },
  }
}

function tree(node) {
  return [node,...node.children.filter(child => child?.tag && !child.removed).flatMap(tree)]
}

// Use real editor transactions so a request which outlives an edit has to
// track the original target, even if the author has moved the selection.
function sidebar(t,{text = '',title = '重读一本书',connections = [connection],demo = false,interactiveConnection,write = t.mock.fn()} = {}) {
  const page = new AbortController()
  t.after(() => page.abort())
  const paragraph = schema.nodes.paragraph.create(null,text ? schema.text(text) : null)
  let state = EditorState.create({doc:schema.nodes.doc.create(null,paragraph)})
  const close = t.mock.fn()
  const capture = t.mock.fn(mode => {
    const target = trackWritingTarget(state,mode)
    t.mock.method(target,'map')
    return {title,target}
  })
  const apply = t.mock.fn((target,result) => dispatch(target.apply(result,state)))
  const agent = createWriterAgent({
    el:element,icon:element,user:{id:'alice'},connections,signal:page.signal,demo,interactiveConnection,write,
  },{capture,apply,close})
  function update() {
    const {from,to} = state.selection
    agent.update({title,hasText:!!state.doc.textContent.trim(),selectionSize:state.doc.textBetween(from,to).length})
  }
  function dispatch(tr) {
    state = state.apply(tr)
    agent.map(tr)
    update()
  }
  update()
  const find = name => tree(agent.panel).filter(n => n.tag === name || n.className.split(' ').includes(name))
  return {
    agent,find,close,capture,apply,page,write,
    get text() { return state.doc.textContent },
    select(from,to = from) { dispatch(state.tr.setSelection(TextSelection.create(state.doc,from,to))) },
    edit(text,from,to = from) { dispatch(state.tr.insertText(text,from,to)) },
    send(instruction,mode) {
      const [input] = find('textarea')
      input.value = instruction
      input.oninput()
      if (mode) {
        const action = find('select').find(n => n['aria-label'] === '写入位置')
        action.value = mode
        action.onchange()
      }
      return find('form')[0].onsubmit({preventDefault() {}})
    },
  }
}

test('one nonmodal conversation can draft and polish without closing', async t => {
  const write = t.mock.fn(async () => ({answer:'重读'}))
  write.mock.mockImplementationOnce(async () => ({answer:'重读一本书'}))
  const ui = sidebar(t,{write})
  assert.equal(ui.agent.panel.tag,'section')
  assert.equal(ui.find('dialog').length,0)
  assert.equal(ui.find('form').length,1)
  await ui.send('列出提纲')
  await ui.send('再精简一些')
  const [first,second] = ui.find('writer-suggestion')
  assert.match(first.textContent,/重读一本书/)
  assert.ok(second.textContent.length < first.textContent.length)
  assert.equal(ui.text,'')
  assert.equal(ui.apply.mock.callCount(),0)
  assert.equal(ui.capture.mock.callCount(),1)
  const {target} = ui.capture.mock.calls[0].result
  ui.edit('后记',1)
  assert.equal(target.map.mock.callCount(),1)
  ui.find('writer-apply')[0].onclick()
  assert.equal(ui.apply.mock.calls[0].arguments[1],first.textContent)
  assert.equal(ui.text,'后记' + first.textContent.replaceAll('\n',''))
  await ui.send('润色全文')
  assert.equal(ui.capture.mock.calls.at(-1).arguments[0],'polish')
  assert.equal(ui.write.mock.callCount(),3)
  assert.equal(ui.close.mock.callCount(),0)
})

test('manual local writing displays the model, sends only on submit and never falls back to a preview',async t=>{
  const interactiveConnection={id:'local-interactive',ready:true,settingsVersion:'rev-a',models:['writer-live']}
  const write=t.mock.fn(async()=>({answer:'春日'}))
  write.mock.mockImplementationOnce(async()=>{throw new Error('联调连接失败')})
  const ui=sidebar(t,{demo:true,interactiveConnection,write,text:'春天来了'})
  ui.select(1,3)
  ui.find('writer-prompt')[0].onclick()
  assert.equal(write.mock.callCount(),0)
  assert.match(ui.find('summary')[0].textContent,/自部署 · writer-live · 发送选中文字/)
  assert.equal(ui.find('pa-model').length,0)
  await ui.send('修改')
  assert.equal(ui.find('writer-feedback')[0].textContent,'联调连接失败')
  assert.equal(ui.find('writer-suggestion').length,0)
  assert.equal(ui.find('textarea')[0].value,'修改')
  await ui.send('修改')
  const [path,{message,...settings},key]=write.mock.calls[1].arguments
  assert.equal(key,write.mock.calls[0].arguments[2])
  assert.equal(path,'ask')
  assert.deepEqual(settings,{connectionId:'local-interactive',model:'writer-live',settingsVersion:'rev-a',
    temporary:true,useExperiences:false,history:[]})
  assert.match(message,/春天/)
  assert.doesNotMatch(message,/来了|重读一本书/)
  assert.equal(ui.find('writer-suggestion')[0].textContent,'春日')
  assert.match(ui.find('summary')[0].textContent,/上一版建议/)
  assert.equal(ui.text,'春天来了')
})

test('only the server demo connection is used in demo mode without a live grant',async t=>{
  const write=t.mock.fn(async()=>({answer:'示例回复'}))
  const demo=sidebar(t,{demo:true,connections:[connection,{...connection,id:'demo'}],write})
  await demo.send('写一段开头')
  assert.equal(write.mock.calls[0].arguments[1].connectionId,'demo')
  assert.equal(demo.find('writer-suggestion')[0].textContent,'示例回复')
  const fallback=sidebar(t,{demo:true})
  assert.equal(fallback.find('form').length,0)
  assert.equal(fallback.write.mock.callCount(),0)
  const invalid=sidebar(t,{demo:true,interactiveConnection:{id:'local-interactive',ready:true,models:['writer-live']}})
  assert.equal(invalid.find('form').length,0)
  assert.match(invalid.find('writer-setup')[0].children[0].textContent,/暂不可用/)
})

test('the author can override inferred intent and switch to a new selection for the next request', async t => {
  const write = t.mock.fn(async () => ({answer:'尚未采用的第一版'}))
  const ui = sidebar(t,{text:'春天来了',write})
  await ui.send('润色结尾','write')
  assert.equal(ui.capture.mock.calls[0].arguments[0],'write')
  assert.match(write.mock.calls[0].arguments[1].message,/只返回新增段落/)
  ui.select(1,3)
  await ui.send('换种说法')
  const {message} = write.mock.calls[1].arguments[1]
  assert.match(message,/春天/)
  assert.doesNotMatch(message,/尚未采用的第一版|春天来了/)
  assert.equal(ui.text,'春天来了')
})

test('the current selection is captured on send and follows independent edits while waiting', async t => {
  const reply = Promise.withResolvers()
  const ui = sidebar(t,{text:'今天下雨了。',write:t.mock.fn(() => reply.promise)})
  ui.select(1,3)
  ui.select(3,5)
  const waiting = ui.send('表达更自然')
  const {message} = ui.write.mock.calls[0].arguments[1]
  assert.match(message,/下雨/)
  assert.doesNotMatch(message,/今天|了。|重读一本书/)
  ui.select(5,7)
  ui.edit('听说',1)
  reply.resolve({answer:'要下雪'})
  await waiting
  assert.equal(ui.text,'听说今天下雨了。')
  ui.find('writer-apply')[0].onclick()
  assert.equal(ui.text,'听说今天要下雪了。')
})

test('stale suggestions report the conflict without replacing later edits or hiding the panel', async t => {
  const ui = sidebar(t,{text:'我个人认为值得重读',write:async()=>({answer:'我觉得值得重读。'})})
  await ui.send('润色全文')
  ui.edit('也',2,4)
  ui.find('writer-apply')[0].onclick()
  assert.equal(ui.text,'我也认为值得重读')
  assert.ok(tree(ui.agent.panel).some(node => /原文已修改/.test(node.textContent)))
  assert.equal(ui.close.mock.callCount(),0)
})

test('failed requests preserve the instruction and can be retried without duplicating the chat', async t => {
  const write = t.mock.fn(async () => ({answer:'第一段'}))
  write.mock.mockImplementationOnce(async () => { throw new Error('模型暂不可用') })
  const ui = sidebar(t,{write})
  await ui.send('写一段开头')
  assert.equal(ui.find('textarea')[0].value,'写一段开头')
  assert.equal(ui.find('writer-request').length,0)
  assert.equal(ui.find('writer-feedback')[0].textContent,'模型暂不可用')
  await ui.send('写一段开头')
  assert.equal(write.mock.calls[0].arguments[2],write.mock.calls[1].arguments[2])
  assert.equal(ui.find('writer-request').length,1)
  assert.equal(ui.find('writer-suggestion')[0].textContent,'第一段')
  assert.equal(ui.text,'')
})

test('agent only sends on request and ignores a response after leaving the editor', async t => {
  const reply = Promise.withResolvers()
  const write = t.mock.fn(() => reply.promise)
  const {find,apply,page,send} = sidebar(t,{write,text:'原文'})
  assert.equal(write.mock.callCount(),0)
  const sending = send('精简一下')
  assert.equal(write.mock.callCount(),1)
  const [path,body,key] = write.mock.calls[0].arguments
  assert.equal(path,'ask')
  assert.ok(key)
  assert.equal(body.temporary,true)
  assert.match(body.message,/原文/)
  page.abort()
  reply.resolve({answer:'迟来的结果'})
  await sending
  assert.ok(page.signal.aborted)
  assert.equal(find('writer-suggestion').length,0)
  assert.equal(apply.mock.callCount(),0)
})
