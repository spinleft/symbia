import test from 'node:test'
import assert from 'node:assert/strict'
import {allowed} from './nsh-preview.mjs'

const here = port=>'127.0.0.1:'+port
const request = (port,method,url,headers={})=>allowed({method,url,headers:{host:here(port),...headers}},port)
test('only loopback and relative paths reach the preview',()=>{
  assert.ok(request(4175,'GET','/api/v1/state'))
  assert.ok(!request(4175,'GET','/api/v1/state',{host:'unrelated.test'}))
  for (const path of ['//elsewhere','/\\elsewhere','https://elsewhere']) assert.ok(!request(4175,'GET',path))
})
test('browser writes need the matching origin and native writes require their explicit header',()=>{
  const native = {'x-symbia-native':'1'}
  const port = 4175
  const post = headers=>request(port,'POST','/home/answer',headers)
  assert.ok(post({origin:'http://'+here(port),'sec-fetch-site':'same-origin'}))
  assert.ok(post(native))
  assert.ok(!post({}))
  assert.ok(!post({...native,origin:'https://unrelated.test'}))
  assert.ok(!post({...native,'sec-fetch-site':'cross-site'}))
  assert.ok(!post({origin:'http://'+here(4174)}))
})
test('private drafts and API reject cross-origin reads',()=>{
  for (const path of ['/home/composer?slot=new','/api/v1/state']) {
    assert.ok(request(4175,'GET',path,{'sec-fetch-site':'same-origin'}))
    assert.ok(!request(4175,'GET',path,{'sec-fetch-site':'same-site'}))
    assert.ok(!request(4175,'GET',path,{origin:'https://unrelated.test'}))
  }
})
