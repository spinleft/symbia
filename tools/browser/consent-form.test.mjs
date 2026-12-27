import {test} from 'node:test'
import assert from 'node:assert/strict'
import {consentForm,validRequest,validReply} from '../../crates/server/src/consent-form.js'

const req = {
  clientName:'助手',owner:'alice',redirectUri:'https://example.invalid/complete',
  scopes:['read','experience:write','draft:create'],expiresAt:new Date(Date.now()+120000).toISOString(),
}

const tree = node => [node,...node.children.filter(n => n.tag).flatMap(tree)]
const by = (root,key,value) => tree(root).find(n => n[key] === value)
function el(tag,textContent,className) {
  const node = {tag,textContent,className,style:{setProperty(){}},children:[],isConnected:true,
    append(...items) { this.children.push(...items) },
    prepend(...items) { this.children.unshift(...items) },
    replaceChildren(...items) { this.children = items },
    setAttribute(key,val) { this[key] = val },
    scrollIntoView() {},focus() {},querySelector() { return null },
    get elements() { return {mode:{value:tree(this).find(n => n.type==='radio' && n.checked)?.value}} },
  }
  return node
}

test('consent accepts only known scopes, live requests and exact callback paths with the expected issuer',() => {
  assert.ok(validRequest(req))
  assert.ok(validRequest({...req,redirectUri:'http://127.0.0.1:5467/login'}))
  for (const changed of [{scopes:[]},{scopes:['read','unknown']},{scopes:['read','read']},
    {expiresAt:'2000-01-01'},{redirectUri:'http://example.invalid/complete'},
    {redirectUri:'https://name@example.invalid/complete'},{redirectUri:'https://example.invalid/complete?x'}])
    assert.equal(validRequest({...req,...changed}),false)
  const issuer = 'https://site.example/oauth'
  const result = req.redirectUri + '?error=access_denied&iss=' + encodeURIComponent(issuer)
  assert.ok(validReply(result,req,issuer))
  for (const target of [result.replace('complete','other'),result.replace('example.invalid','other.invalid'),
    result+'#fragment',result+'&iss='+issuer,'',result.replace('site.example','wrong.example')])
    assert.equal(validReply(target,req,issuer),false)
})

test('consent starts unselected, restricts the selected scope and prevents repeated decisions',t => {
  globalThis.document = {createElement:el}
  t.after(() => { delete globalThis.document })
  const decide = t.mock.fn()
  const form = consentForm(req,'https://site.example',decide)
  const allow = by(form,'type','submit')
  assert.equal(allow.disabled,true)
  assert.equal(by(form,'id','space-row').hidden,true)
  by(form,'value','experience:write').checked = true
  form.onchange()
  assert.equal(allow.disabled,false)
  assert.equal(by(form,'id','space-row').hidden,false)
  by(form,'id','space').value = 'notes'
  form.onsubmit({preventDefault(){}})
  by(form,'id','deny').onclick()
  assert.equal(decide.mock.callCount(),1)
  assert.deepEqual(decide.mock.calls[0].arguments[0],{owner:'alice',space:'notes',scopes:['experience:write'],decision:'approve'})
  const denied = consentForm(req,'https://site.example',decide)
  by(denied,'value','read').checked = true
  denied.onchange()
  by(denied,'id','deny').onclick()
  assert.deepEqual(decide.mock.calls[1].arguments[0],{owner:'alice',space:'personal',scopes:[],decision:'deny'})
})
