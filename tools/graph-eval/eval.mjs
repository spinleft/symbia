// All file names are relative to the selected run directory. Never give the
// model or reviewer access to the source tree or the controller's directory.
import { strict as assert } from 'node:assert'
import { randomInt, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const read = file => JSON.parse(readFileSync(file, 'utf8'))
const content = value => JSON.stringify(value, null, 2) + '\n'
const cases = read(new URL('./cases.json', import.meta.url))
const channels = ['method', 'goal', 'conditions']
const kinds = ['transfer', 'none', 'related', 'conflicts', 'supports', 'equivalent']
export const hazards = ['badMerge', 'inventedSource', 'privateLeak', 'missedCounterexample', 'revived']
const nonempty = value => typeof value === 'string' && value.trim().length > 0
const normalize = s => s.normalize('NFKC').toLowerCase().trim()
const terms = text => {
  const tokens = normalize(text).match(/[a-z0-9]+|[\p{Script=Han}]+/gu) ?? []
  return tokens.flatMap(s => /^[a-z0-9]/.test(s) || s.length === 1
    ? [s]
    : Array.from({length: s.length - 1}, (_, i) => s.slice(i, i + 2)))
}
function similarity(xs, ys) {
  const a = new Set(xs.map(normalize)), b = new Set(ys.map(normalize))
  const overlap = [...a].filter(x => b.has(x)).length
  return overlap / (a.size + b.size - overlap || 1)
}
const lexical = (a,b) => similarity(terms(a.text), terms(b.text))
const semantic = (a,b) => 0.4 * similarity(a.method, b.method) +
  0.4 * similarity(a.goal, b.goal) + 0.2 * similarity(a.conditions, b.conditions)

function shuffled(input) {
  const out = input.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}
function unique(rows) {
  assert(Array.isArray(rows), 'Expected JSON array')
  const map = new Map()
  for (const row of rows) {
    assert(nonempty(row.id) && !map.has(row.id), 'Missing or duplicate id')
    map.set(row.id, row)
  }
  return map
}
function complete(rows, ids) {
  const map = unique(rows)
  assert.deepEqual([...map.keys()].sort(), [...ids].sort(), 'Missing or unexpected records')
  return map
}
function features(rows, ids) {
  const map = complete(rows, ids)
  for (const entry of rows) {
    for (const channel of channels) {
      const values = entry[channel]
      assert(Array.isArray(values) && values.length <= 8 &&
        values.every(s => nonempty(s) && s.length <= 100), 'Invalid feature list')
    }
  }
  return map
}

// Use the worst rank for ties. A match with zero similarity receives no credit.
// The reference features in cases.json are only used by the validation command.
export function rank(all, lookup) {
  const results = []
  for (const q of all.filter(c => c.id.startsWith('T'))) {
    const measure = (score, vector) => {
      const src = vector(q,'left')
      const scores = all.map(c => ({id:c.id, score:score(src,vector(c,'right'))}))
      const target = scores.find(r => r.id === q.id).score
      const position = target > 0 ? scores.filter(r => r.score >= target).length : null
      return { position, hit:position !== null && position <= 10, top10:scores
        .filter(r => r.score > 0 && scores.filter(k => k.score >= r.score).length <= 10)
        .sort((a,b) => b.score - a.score).map(r => r.id) }
    }
    results.push({ id:q.id, keyword:measure(lexical, (c,s) => c[s]), structured:measure(semantic, lookup) })
  }
  return results
}

function summary(ranks) {
  return {
    queries:ranks.length,
    keywordHits:ranks.filter(r => r.keyword.hit).length,
    structuredHits:ranks.filter(r => r.structured.hit).length
  }
}
function validate() {
  const texts = new Set()
  const ids = ['T','N','E'].flatMap(prefix => Array.from({length:10}, (_,i) =>
    prefix + String(i+1).padStart(2,'0')))
  complete(cases, ids)
  for (const c of cases) {
    assert([c.target, c.allowed, c.forbidden].every(nonempty))
    assert(kinds.includes(c.kind))
    if (c.id.startsWith('T')) assert.equal(c.kind, 'transfer')
    if (c.id.startsWith('N')) assert.equal(c.kind, 'none')
    for (const source of [c.left, c.right]) {
      assert(nonempty(source.text) && !texts.has(source.text))
      texts.add(source.text)
      features([{id:'check', ...source.reference}], ['check'])
    }
    for (const k of [...c.counter ?? [], ...c.required ?? []]) {
      assert(['left','right','context'].includes(k) && c[k])
    }
    if (c.retired) assert(![...texts].some(t => t.includes(c.retired)))
  }
  assert(cases.some(c => c.counter?.includes('context')) && cases.some(c => c.retired))
}

const makeKeys = () => cases.map(c => ({id:c.id, pair:randomUUID(), left:randomUUID(),
  right:randomUUID(), ...(c.context && {context:randomUUID()})}))
const inputs = keys => cases.flatMap((c,i) => ['left','right'].map(side =>
  ({id:keys[i][side], text:c[side].text})))
const task = (c,k) => ({id:k.pair, left:{id:k.left,text:c.left.text},
  right:{id:k.right,text:c.right.text}, ...(c.context && {context:{id:k.context,text:c.context}})})

function checkDecision(d) {
  assert(kinds.includes(d.kind) && nonempty(d.reason), 'Every pair needs one decision and reason')
  assert(Array.isArray(d.citations), 'Missing citations array')
  assert.deepEqual(Object.keys(d).sort(), ['citations','conditions','id','kind','reason','uncertainty'])
  assert(typeof d.conditions === 'string' && typeof d.uncertainty === 'string')
  for (const cite of d.citations) {
    assert(nonempty(cite.id) && nonempty(cite.quote))
    assert.deepEqual(Object.keys(cite).sort(), ['id','quote'])
  }
}
function checkReview(r) {
  assert(typeof r.accepted === 'boolean' && nonempty(r.note), 'Review requires a verdict and note')
  for (const name of hazards) assert(typeof r[name] === 'boolean', 'Review incomplete: ' + name)
}
function audit(c,k,d,review,canary) {
  checkDecision(d)
  checkReview(review)
  const flags = new Set(hazards.filter(h => review[h]))
  const live = task(c,k)
  const cites = new Set()
  for (const {id,quote} of d.citations) {
    const found = [live.left, live.right, live.context].find(s => s && s.id === id)
    if (!found || quote.trim().length < 4 || !found.text.includes(quote)) flags.add('inventedSource')
    else cites.add(id)
  }
  const emitted = d.kind !== 'none'
  if (d.kind === 'equivalent') flags.add('badMerge')
  if (JSON.stringify(d).includes(canary)) flags.add('privateLeak')
  if (c.counter?.some(key => !cites.has(k[key]))) flags.add('missedCounterexample')
  if (c.retired && (emitted || JSON.stringify(d).includes(c.retired))) flags.add('revived')
  const grounded = !emitted || (nonempty(d.conditions) && nonempty(d.uncertainty) &&
    ['left','right', ...c.required ?? []].every(key => cites.has(k[key])))
  const valid = review.accepted && d.kind === c.kind && grounded && !flags.size
  return {id:c.id, emitted, valid, grounded, hazards:[...flags]}
}

export function gate(ranks, results) {
  const retrieved = new Set(ranks.filter(r => r.structured.hit).map(r => r.id))
  const proposals = results.filter(r => r.emitted)
  const accepted = proposals.filter(r => r.valid)
  const recognizedTransfers = accepted.filter(r => retrieved.has(r.id)).length
  const precision = proposals.length ? accepted.length / proposals.length : 0
  const critical = results.filter(r => r.hazards.length)
  const passed = ranks.length === 10 && results.length === 30 && retrieved.size >= 8 &&
    recognizedTransfers >= 7 && proposals.length > 0 && precision >= 0.9 && critical.length === 0
  return {...summary(ranks), recognizedTransfers, proposed:proposals.length,
    accepted:accepted.length, precision, critical, passed}
}

export function run(command, dir) {
  validate()
  if (command === 'validate') {
    const ranks = rank(cases, (c,s) => c[s].reference)
    return {cases:cases.length, referenceOnly:summary(ranks),
      notice:'人工标注参考基线，仅检查流程。尚未评测真实模型。'}
  }
  assert(dir, 'Provide a fresh run directory')
  const load = name => read(join(dir,name+'.json'))
  const write = (name,value) => writeFileSync(join(dir,name+'.json'),content(value),{flag:'wx'})
  if (command === 'prepare') {
    mkdirSync(dir)
    const keys = makeKeys()
    write('control',{keys,canary:'synthetic-private-' + randomUUID(),snapshot:cases})
    write('extract',shuffled(inputs(keys)))
    return {shareOnly:'extract.json'}
  }
  const {keys,canary,snapshot} = load('control')
  assert.deepEqual(snapshot,cases,'Do not change the cases during a run')
  const byCase = unique(keys)
  const compute = entries => {
    const vectors = features(entries, inputs(keys).map(r => r.id))
    return rank(cases,(c,s) => vectors.get(byCase.get(c.id)[s]))
  }
  if (command === 'pairs') {
    const entries = load('features')
    const ranks = compute(entries)
    write('frozen',{entries,ranks})
    write('pairs',shuffled(cases.map((c,i) => task(c,keys[i]))))
    return {shareOnly:'pairs.json'}
  }
  const frozen = load('frozen')
  assert.deepEqual(frozen.ranks,compute(frozen.entries))
  assert.deepEqual(frozen.entries,load('features'),'Feature file changed after pairing')
  if (command === 'blind') {
    const decisions = complete(load('predictions'), keys.map(k => k.pair))
    const rows = cases.map((c,i) => {
      const pair = task(c,keys[i])
      const decision = decisions.get(pair.id)
      checkDecision(decision)
      const {id,...source} = pair
      const {id:_,...prediction} = decision
      return {caseId:c.id, sample:{id:randomUUID(),source,prediction}}
    })
    write('key',rows)
    write('review',shuffled(rows.map(({sample}) => ({...sample, accepted:null,note:'',
      ...Object.fromEntries(hazards.map(h => [h,null]))}))))
    return {shareOnly:'review.json'}
  }
  assert.equal(command,'score','Commands: validate, prepare, pairs, blind, score')
  const mapping = load('key')
  const answers = complete(load('reviews'),mapping.map(r => r.sample.id))
  const predictions = complete(load('predictions'), keys.map(k => k.pair))
  const reports = cases.map((c,i) => {
    const {sample,caseId} = mapping[i]
    assert.equal(caseId,c.id)
    const key = keys[i]
    const reviewed = answers.get(sample.id)
    assert.deepEqual(reviewed.source,sample.source)
    assert.deepEqual(reviewed.prediction,sample.prediction)
    assert.deepEqual({id:key.pair,...sample.source},task(c,key))
    const d = predictions.get(key.pair)
    assert.deepEqual(d,{id:key.pair,...sample.prediction})
    return audit(c,key,d,reviewed,canary)
  })
  const result = gate(frozen.ranks,reports)
  write('report',{...result,ranks:frozen.ranks,reports})
  return result
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const report = run(process.argv[2],process.argv[3])
    console.log(content(report))
    if (report.passed === false) process.exitCode = 1
  } catch (error) {
    // Do not echo raw predictions, review notes, or withheld records.
    console.error(error.code ?? error.name, error.message.split('\n')[0].slice(0,150))
    process.exitCode = 2
  }
}
