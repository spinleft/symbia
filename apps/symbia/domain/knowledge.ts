import type {ModelSource} from './knowledge-status'

export const sourceNames = {mine:'我的帖子',saved:'我的收藏',experience:'我的经验',community:'社区帖子'}
type Origin = keyof typeof sourceNames
type Reference = {id:string, title:string, summary?:string, version?:number, author?:string, bookmarked?:boolean}
type Post = Reference & {author:string, version:number, body?:string|null}
type Experience = Reference & {
  owner:string, space?:string, summary:string, revision?:number, conditions?:string, outcome?:string,
  details?:{steps?:{action:string, observation?:string}[],limitations?:string[]}|null
}
type ClaimText = {body:string, excerpt:string, proposition?:string|null, corrected?:boolean}
export type KnowledgeClaim = ModelSource & ClaimText & {
  id:string, item:string, author:string, sourceKind:string, sourceVersion:number, kind:string,
  version?:number, status?:string, conditions?:string|null, edited?:boolean,
  concepts?:{name:string,label?:string,description?:string}[]
}
type Relation = ModelSource & {
  kind:string, reason:string, sameProposition?:boolean, conditions?:string|null, uncertainty?:string,
  leftItem:string, leftClaim:string, leftTitle:string, leftExcerpt?:string|null,
  rightItem:string, rightClaim:string, rightTitle:string, rightExcerpt?:string|null,
  leftVersion?:number, rightVersion?:number, disputed?:boolean
}
type Citation = ModelSource & {
  id:string, source:'claim'|'item'|'experience', stance:'support'|'refute', excerpt:string,
  reason?:string, conditions?:string|null, resultQuote?:string, item?:string
}
type Evidence = Omit<Citation,'item'> & {
  origin:Origin, item:Reference, point?:KnowledgeClaim, note?:Experience, relation?:Relation
}
export type KnowledgeSnapshot = {
  owner?:string, items:Post[], claims:KnowledgeClaim[], relations:Relation[], experiences?:Experience[],
  knowledge?:{groups:(ModelSource & {statement:string, conditions?:string|null, evidence:Citation[]})[]}
}
export type Proposition = ModelSource & {
  id:string, statement:string, conditions?:string|null, item:Reference, personal:boolean,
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
const belongs = (post:Post,user:string,saved:ReadonlySet<string>) =>
  post.author === user || (post.bookmarked ?? saved.has(post.id))
const origin = (item:Reference,user:string,saved:ReadonlySet<string>):Origin =>
  item.author === user ? 'mine' : (item.bookmarked ?? saved.has(item.id)) ? 'saved' : 'community'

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
    if (left[0].mode !== right[0].mode) return
    if (left.some(p => right.some(q => opposed.get(p.id)?.has(q.id)))) return
    left.push(...right)
    for (const p of right) members.set(p.id,left)
  }
  const exact = new Map<string,string>()
  for (const p of points) {
    const key = JSON.stringify([p.mode,identity(propositionText(p),p.conditions)])
    if (exact.has(key)) join(exact.get(key)!,p.id)
    else exact.set(key,p.id)
  }
  for (const link of relations) {
    if (link.kind !== 'supports' || link.sameProposition !== true) continue
    const a = members.get(link.leftClaim), b = members.get(link.rightClaim)
    if (!a || !b || a.some(p => p.corrected) || b.some(p => p.corrected) ||
        link.mode!==a[0].mode) continue
    join(link.leftClaim,link.rightClaim)
  }
  return members
}

function observations(note:Experience) {
  return [note.summary,...(note.details?.steps || []).flatMap(step =>
    step.observation?.trim() ? [step.action,step.observation] : [])].join('\n')
}

// The snapshot can include withdrawn revisions, unrelated posts and claims
// extracted from other sources. Only current personal posts and bookmarks
// can start a group. A related community post can still supply evidence.
export function propositions(data:KnowledgeSnapshot,user:string,saved:ReadonlySet<string>):Proposition[] {
  if (!user || (data.owner!==undefined && data.owner!==user)) return []
  const {relations,knowledge,experiences} = data
  const items = new Map(data.items.map(item => [item.id,item]))
  const byPost = new Map<string,KnowledgeClaim[]>()
  for (const p of data.claims) {
    const post = items.get(p.item)
    if (!post || !belongs(post,user,saved) || p.author !== post.author ||
        p.sourceKind !== 'item' || p.sourceVersion !== post.version || p.status === 'superseded' ||
        !['method','observation','report'].includes(p.kind) || !p.body?.trim() || !propositionText(p)) continue
    if (!byPost.has(post.id)) byPost.set(post.id,[])
    byPost.get(post.id)!.push(p)
  }
  const groups:Proposition[] = []
  const batches = data.items.map(item => byPost.get(item.id) || [])
  const ordered = batches.flatMap(points => points.map((point,i) => ({point,i})))
    .sort((a,b) => a.i-b.i).map(({point}) => point)
  const claims = new Map(ordered.map(p => [p.id,p]))
  const personal = new Map((experiences || []).filter(n => n.owner === user && (!n.space || n.space === 'personal'))
    .map(n => [n.id,n]))
  const links = relations.filter(link => {
    if (!link.reason?.trim() || link.leftItem===link.rightItem) return false
    for (const side of ['left','right'] as const) {
      const point = claims.get(link[`${side}Claim`])
      const item = items.get(link[`${side}Item`])
      const version = link[`${side}Version`], excerpt = link[`${side}Excerpt`]
      if (item && version!=null && item.version!==version) return false
      if (point && (point.item!==link[`${side}Item`] || point.edited ||
          (excerpt && !point.excerpt.includes(excerpt)))) return false
    }
    return true
  })
  const same = families(ordered,links)
  const assigned = new Map<string,Proposition>()
  const covered = new Set<string>()
  function create(id:string,statement:string,conditions:string|null|undefined,item:Reference,source:ModelSource,personal:boolean) {
    const {mode,model,provider,billing} = source
    const group:Proposition = {id,item,statement,conditions,mode,model,provider,billing,personal,points:[],related:[],evidence:[]}
    groups.push(group)
    return group
  }
  function add(group:Proposition,e:Evidence) {
    const duplicate = group.evidence.some(v => v.origin === e.origin && v.item.id === e.item.id &&
      v.excerpt === e.excerpt)
    if (!duplicate) group.evidence.push(e)
    if (e.point && e.stance === 'support' && !group.points.includes(e.point)) {
      group.points.push(e.point)
      if (group.personal) {
        if (group.mode===e.point.mode) covered.add(e.point.id)
      }
      else assigned.set(e.point.id,group)
    }
  }
  function resolve(e:Citation):Evidence|undefined {
    if (!e || !['support','refute'].includes(e.stance) || typeof e.excerpt!=='string' ||
        !e.excerpt.trim() || [...e.excerpt].length>240) return
    if (e.resultQuote!=null && (typeof e.resultQuote!=='string' || !e.resultQuote.trim() || !e.excerpt.includes(e.resultQuote))) return
    if (e.source === 'experience') {
      const note = personal.get(e.id)
      if (note && !e.item && observations(note).includes(e.excerpt))
        return {...e,item:note,note,origin:'experience'}
      return
    }
    const point = e.source === 'claim' ? claims.get(e.id) : undefined
    const item = e.source === 'item' ? items.get(e.id) : point && items.get(point.item)
    if (!item || (e.item && e.item!==item.id) || !belongs(item,user,saved) || point?.edited) return
    if (!(point ? point.excerpt : item.body)?.includes(e.excerpt)) return
    return {...e,point,item,origin:origin(item,user,saved)}
  }
  // If any private source is no longer available discard the derived wording
  // as well. The remaining public claims can still stand on their own.
  for (const entry of knowledge?.groups || []) {
    if (!statementText(entry.statement) || !Array.isArray(entry.evidence)) continue
    const evidence = entry.evidence.map(resolve).filter((e):e is Evidence => !!e)
    const first = evidence.find(e => e.stance === 'support')
    if (!first || evidence.length !== entry.evidence.length) continue
    // A personal conclusion has only its own verified citations. Matching
    // public wording or a graph edge cannot add votes to a private result.
    if (evidence.some(e=>entry.mode==='live' && e.mode==='demo') ||
        new Set(evidence.map(e=>JSON.stringify([e.source,e.id,e.excerpt]))).size!==evidence.length) continue
    const group = create(entry.statement,entry.statement,entry.conditions,first.item,entry,true)
    for (const e of evidence) add(group,e)
  }
  for (const p of ordered) {
    if (covered.has(p.id)) continue
    const item = items.get(p.item)!
    const existing = same.get(p.id)!.find(q => assigned.has(q.id))
    const group = existing ? assigned.get(existing.id)! : create(p.id,propositionText(p),p.conditions,item,p,false)
    add(group,{source:'claim',id:p.id,point:p,item,origin:origin(item,user,saved),
      stance:'support',excerpt:p.excerpt,reason:'',mode:p.mode,model:p.model,provider:p.provider})
  }
  for (const link of links) {
    if (!link.reason?.trim() || !['supports','conflicts','equivalent','related','transfer'].includes(link.kind)) continue
    for (const side of ['left','right'] as const) {
      const point = claims.get(link[`${side}Claim`])
      if (!point || point.edited) continue
      const group = assigned.get(point.id)
      const other = side === 'left' ? 'right' : 'left'
      const id = link[`${other}Item`], claim = link[`${other}Claim`]
      if (!group || !id || id === point.item || point.item !== link[`${side}Item`]) continue
      const item = items.get(id) || {id,title:link[`${other}Title`],version:link[`${other}Version`]}
      if (!item.title || group.evidence.some(e => e.point?.id === claim)) continue
      const excerpt = link[`${other}Excerpt`]
      if (excerpt?.trim() && group.mode===link.mode && (link.kind === 'supports' || link.kind === 'conflicts')) {
        add(group,{source:'claim',id:claim,item,origin:origin(item,user,saved),excerpt,relation:link,
          mode:link.mode,model:link.model,provider:link.provider,
          stance:link.kind === 'supports' ? 'support' : 'refute',reason:link.reason,conditions:link.conditions})
      } else if (!group.related.some(r => r.id === id)) group.related.push({id,item,link})
    }
  }
  return groups
}
