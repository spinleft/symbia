export const sourceNames = {mine:'我的帖子',saved:'我的收藏',experience:'我的经验',community:'社区帖子'}
type Origin = keyof typeof sourceNames
type Reference = {id:string, title:string, summary?:string}
type Post = Reference & {author:string, version:number, body?:string|null}
type Experience = Reference & {
  owner:string, space?:string, summary:string,
  details?:{steps?:{action:string, observation?:string}[]}|null
}
type ClaimText = {body:string, excerpt:string, proposition?:string|null, corrected?:boolean}
export type KnowledgeClaim = ClaimText & {
  id:string, item:string, author:string, sourceKind:string, sourceVersion:number, kind:string,
  version?:number, status?:string, conditions?:string|null, edited?:boolean,
  concepts?:{name:string,label?:string,description?:string}[]
}
type Relation = {
  kind:string, reason:string, sameProposition?:boolean, conditions?:string|null, uncertainty?:string,
  leftItem:string, leftClaim:string, leftTitle:string, leftExcerpt?:string|null,
  rightItem:string, rightClaim:string, rightTitle:string, rightExcerpt?:string|null
}
type Citation = {
  id:string, source:'claim'|'item'|'experience', stance:'support'|'refute', excerpt:string,
  reason?:string, conditions?:string|null
}
type Evidence = Citation & {origin:Origin, item:Reference, point?:KnowledgeClaim}
export type KnowledgeSnapshot = {
  items:Post[], claims:KnowledgeClaim[], relations:Relation[], experiences?:Experience[],
  knowledge?:{groups:{statement:string, conditions?:string|null, evidence:Citation[]}[]}
}
export type Proposition = {
  id:string, statement:string, conditions?:string|null, item:Reference,
  points:KnowledgeClaim[], related:{id:string,item:Reference,link:Relation}[], evidence:Evidence[]
}

// Source kind and review determine meaning. A legacy bare question can end
// in a question mark, but a quoted question or book title can be evidence.
export function statementText(value:unknown) {
  if (typeof value !== 'string') return ''
  const statement = value.trim()
  return /[\r\n]|[?？]$/.test(statement) || [...statement].length > 240 ? '' : statement
}

export function propositionText(point:ClaimText) {
  if (!point.excerpt?.trim()) return ''
  return statementText(point.corrected ? point.body : point.proposition)
}

const identity = (statement:string,scope?:string|null) => JSON.stringify([statement.replace(/[。.]+$/, ''),scope?.trim() || ''])
const origin = (item:Reference,user:string,saved:ReadonlySet<string>):Origin =>
  'author' in item && item.author === user ? 'mine' : saved.has(item.id) ? 'saved' : 'community'

// A concept alias, a similar title and a successful trial can each be useful
// without implying that two propositions mean the same thing.
function families(points:KnowledgeClaim[],relations:Relation[]) {
  const members = new Map(points.map(p => [p.id,[p]]))
  const opposed = new Map<string,Set<string>>()
  for (const {kind,leftClaim:a,rightClaim:b} of relations) {
    if (kind !== 'conflicts') continue
    for (const [x,y] of [[a,b],[b,a]]) {
      if (!opposed.has(x)) opposed.set(x,new Set())
      opposed.get(x)!.add(y)
    }
  }
  function join(a:string,b:string) {
    const left = members.get(a), right = members.get(b)
    if (!left || !right || left === right) return
    if (left.some(p => right.some(q => opposed.get(p.id)?.has(q.id)))) return
    left.push(...right)
    for (const p of right) members.set(p.id,left)
  }
  const exact = new Map<string,string>()
  for (const p of points) {
    const key = identity(propositionText(p),p.conditions)
    if (exact.has(key)) join(exact.get(key)!,p.id)
    else exact.set(key,p.id)
  }
  for (const link of relations) {
    if (link.kind !== 'supports' || link.sameProposition !== true) continue
    const a = members.get(link.leftClaim), b = members.get(link.rightClaim)
    if (!a || !b || a.some(p => p.corrected) || b.some(p => p.corrected)) continue
    join(link.leftClaim,link.rightClaim)
  }
  return members
}

function observations(note:Experience) {
  return [note.summary,...(note.details?.steps || []).flatMap(step => [step.action,step.observation])].filter(Boolean).join('\n')
}

// The snapshot can include withdrawn revisions, unrelated posts and claims
// extracted from other sources. Only current personal posts and bookmarks
// can start a group. A related community post can still supply evidence.
export function propositions(data:KnowledgeSnapshot,user:string,saved:ReadonlySet<string>):Proposition[] {
  const {relations,knowledge,experiences} = data
  const items = new Map(data.items.map(item => [item.id,item]))
  const byPost = new Map<string,KnowledgeClaim[]>()
  for (const p of data.claims) {
    const post = items.get(p.item)
    if (!post || (post.author !== user && !saved.has(post.id)) || p.author !== post.author ||
        p.sourceKind !== 'item' || p.sourceVersion !== post.version || p.status === 'superseded' ||
        !['method','observation','report'].includes(p.kind) || !p.body?.trim() || !propositionText(p)) continue
    if (!byPost.has(post.id)) byPost.set(post.id,[])
    byPost.get(post.id)!.push(p)
  }
  const groups = new Map<string,Proposition>()
  const batches = data.items.map(item => byPost.get(item.id) || [])
  const ordered = batches.flatMap(points => points.map((point,i) => ({point,i})))
    .sort((a,b) => a.i-b.i).map(({point}) => point)
  const claims = new Map(ordered.map(p => [p.id,p]))
  const personal = new Map((experiences || []).filter(n => n.owner === user && (!n.space || n.space === 'personal'))
    .map(n => [n.id,n]))
  const same = families(ordered,relations)
  const assigned = new Map<string,Proposition>()
  function groupFor(id:string,statement:string,conditions:string|null|undefined,item:Reference) {
    const key = identity(statement,conditions)
    if (!groups.has(key)) groups.set(key,{id,item,statement,conditions,points:[],related:[],evidence:[]})
    return groups.get(key)!
  }
  function add(group:Proposition,e:Evidence) {
    const duplicate = group.evidence.some(v => v.origin === e.origin && v.item.id === e.item.id &&
      (v.excerpt === e.excerpt || (e.point && v.point?.id === e.point.id)))
    if (!duplicate) group.evidence.push(e)
    if (e.point && e.stance === 'support' && !group.points.includes(e.point)) {
      group.points.push(e.point)
      assigned.set(e.point.id,group)
    }
  }
  function resolve(e:Citation):Evidence|undefined {
    if (!['support','refute'].includes(e.stance) || !e.excerpt?.trim()) return
    if (e.source === 'experience') {
      const note = personal.get(e.id)
      if (note && observations(note).includes(e.excerpt))
        return {...e,item:note,origin:'experience'}
      return
    }
    const point = e.source === 'claim' ? claims.get(e.id) : undefined
    const item = e.source === 'item' ? items.get(e.id) : point && items.get(point.item)
    if (!item || (item.author !== user && !saved.has(item.id)) || point?.edited) return
    if (!(point ? point.excerpt : item.body)?.includes(e.excerpt)) return
    return {...e,point,item,origin:origin(item,user,saved)}
  }
  // If any private source is no longer available discard the derived wording
  // as well. The remaining public claims can still stand on their own.
  for (const entry of knowledge?.groups || []) {
    if (!statementText(entry.statement)) continue
    const evidence = entry.evidence.map(resolve).filter((e):e is Evidence => !!e)
    const first = evidence.find(e => e.stance === 'support')
    if (!first || evidence.length !== entry.evidence.length) continue
    const group = groupFor(first.point?.id || entry.statement,entry.statement,entry.conditions,first.item)
    for (const e of evidence) add(group,e)
  }
  for (const p of ordered) {
    if (assigned.has(p.id)) continue
    const item = items.get(p.item)!
    const existing = same.get(p.id)!.find(q => assigned.has(q.id))
    const group = existing ? assigned.get(existing.id)! : groupFor(p.id,propositionText(p),p.conditions,item)
    add(group,{source:'claim',id:p.id,point:p,item,origin:origin(item,user,saved),
      stance:'support',excerpt:p.excerpt,reason:''})
  }
  for (const link of relations) {
    if (!link.reason?.trim() || !['supports','conflicts','equivalent','related','transfer'].includes(link.kind)) continue
    for (const side of ['left','right'] as const) {
      const point = claims.get(link[`${side}Claim`])
      if (!point || point.edited) continue
      const group = assigned.get(point.id)
      const other = side === 'left' ? 'right' : 'left'
      const id = link[`${other}Item`], claim = link[`${other}Claim`]
      if (!group || !id || id === point.item || point.item !== link[`${side}Item`]) continue
      const item = items.get(id) || {id,title:link[`${other}Title`]}
      if (!item.title || group.evidence.some(e => e.point?.id === claim)) continue
      const excerpt = link[`${other}Excerpt`]
      if (excerpt?.trim() && (link.kind === 'supports' || link.kind === 'conflicts')) {
        add(group,{source:'claim',id:claim,item,origin:origin(item,user,saved),excerpt,
          stance:link.kind === 'supports' ? 'support' : 'refute',reason:link.reason,conditions:link.conditions})
      } else if (!group.related.some(r => r.id === id)) group.related.push({id,item,link})
    }
  }
  return [...groups.values()]
}
