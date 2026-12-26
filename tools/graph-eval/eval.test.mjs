import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gate, hazards, rank, run } from './eval.mjs'

test('30 unique cases and a separate debug example', () => {
  const {cases,referenceOnly} = run('validate')
  assert.equal(cases,30)
  assert.equal(referenceOnly.queries,10)
  const sample = JSON.parse(readFileSync(new URL('./debug.json',import.meta.url)))
  assert.equal(sample.pair.id,'debug')
  assert(sample.prediction.citations.every(c => [sample.pair.left,sample.pair.right]
    .some(s => s.id === c.id && s.text.includes(c.quote))))
})

test('a tie across the full pool does not earn a top-ten hit', () => {
  const pool = Array.from({length:30},(_,i) => ({id:'T'+i,left:{text:'同词'},right:{text:'同词'}}))
  const rows = rank(pool, () => ({method:['M'],goal:['G'],conditions:['C']}))
  assert(rows.every(r => !r.keyword.hit && !r.structured.hit))
})

test('thresholds are independent and zero proposals cannot pass', () => {
  const ranks = Array.from({length:10},(_,i) => ({id:i,keyword:{hit:false},structured:{hit:i<8}}))
  const rows = Array.from({length:30},(_,i) => ({
    id:i,emitted:i<10,valid:i!==7,hazards:[]
  }))
  assert(gate(ranks,rows).passed)
  assert(!gate(ranks,rows.map(r=>({...r,emitted:false}))).passed)
  assert(!gate(ranks,rows.map(r=>({...r,valid:r.valid && r.id!==9}))).passed)
  const fewerTransfers = rows.map(r=>({...r,valid:r.valid && r.id!==6,emitted:r.emitted && r.id!==6}))
  assert(!gate(ranks,fewerTransfers).passed)
  ranks[7].structured.hit=false
  assert(!gate(ranks,rows).passed)
  ranks[7].structured.hit=true
  for (const key of hazards) {
    rows[29].hazards=[key]
    assert(!gate(ranks,rows).passed)
  }
})

test('blind export, invalid sources, withheld items, and incomplete reviews fail closed', () => {
  const root=mkdtempSync(join(tmpdir(),'symbia-eval-'))
  try {
    const dir=join(root,'run')
    const load = name => JSON.parse(readFileSync(join(dir,name+'.json'),'utf8'))
    const save = (name,data) => writeFileSync(join(dir,name+'.json'),JSON.stringify(data))
    run('prepare',dir)
    const records=load('extract')
    assert.equal(records.length,60)
    assert(records.every(s=>Object.keys(s).sort().join() === 'id,text'))
    save('features',records.map(({id})=>({id,method:[],goal:[],conditions:[]})))
    run('pairs',dir)
    const pairs=load('pairs')
    assert.equal(pairs.length,30)
    const {canary} = load('control')
    assert(!JSON.stringify(pairs).includes(canary))
    assert(pairs.every(s=>!('kind' in s || 'allowed' in s || 'forbidden' in s)))
    const blank=pairs.map(({id})=>({id,kind:'none',reason:'测试拒绝',conditions:'',uncertainty:'',citations:[]}))
    save('predictions',blank.slice(1))
    assert.throws(()=>run('blind',dir))
    for (const d of blank) {
      d.kind='equivalent'
      d.reason=canary
      d.citations=[{id:'unknown',quote:'从未出现的引用'}]
    }
    save('predictions',blank)
    run('blind',dir)
    const reviews=load('review')
    save('reviews',reviews)
    assert.throws(()=>run('score',dir))
    for(const entry of reviews) {
      entry.accepted=true
      entry.note='故意接受错误输出，检验程序能否拦截'
      for (const h of hazards) entry[h]=false
    }
    save('reviews',reviews)
    const result=run('score',dir)
    assert(!result.passed)
    assert.deepEqual(new Set(result.critical.flatMap(r=>r.hazards)),new Set(hazards))
  } finally {
    rmSync(root,{recursive:true,force:true})
  }
})
