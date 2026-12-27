import { cleanup, computed, signal, Text, View } from "nsh"
import { Input } from "nsh/base"
import { propositions, propositionText, statementText, sourceNames, type Proposition, type KnowledgeClaim } from "../domain/knowledge"
import { modelLabel } from "../domain/knowledge-status"
import { evidenceSummary, KnowledgeStatus, Original } from "./knowledge"
import type { Context } from "../core"
import {
  Action, Disclosure, Empty, Search, Source, authorPath, body, date, dim, enc, hint, heading,
  ink, inset, outcomes, person, primary, row, session, title, words, wrap,
} from "./shared"
import { excerpt } from "./posts"

export { propositionText }
const labels:Record<string,string> = {
  conflicts:"不同观点", supports:"相互支持", transfer:"方法借鉴", equivalent:"相同概念", related:"延伸阅读",
  match:"延伸阅读", questions:"提问进展", feedback:"实践反馈", alert:"实践复查",
}
const states:Record<string,string> = {open:"待解决",partial:"部分解决",resolved:"已解决"}
const filters = [["all","全部"],["links","关联帖子"],["feedback","实践反馈"],["questions","我的提问"]]
const color = (kind:string) => ["supports","feedback"].includes(kind)?"#0f7358":
  kind==="conflicts"?"#ac283d":["questions","alert"].includes(kind)?"#945913":primary

function groupByPost(rows:any[]) {
  const entries = new Map<string,any[]>()
  for (const value of rows) {
    if (!entries.has(value.item)) entries.set(value.item,[])
    entries.get(value.item)!.push(value)
  }
  return entries
}

// Never promote a question, a stale revision, or the mere presence of a
// related article to a knowledge proposition. The shared projection verifies
// personal excerpts, source membership and the model's semantic grouping.
export function organize(data:any, user:string, saved:Set<string>, library:boolean):Record<string,any[]> {
  if (library) {
    const notes = propositions(data,user,saved)
    // The combined list avoids repeating cited claims. The public filter
    // still needs every public claim and its independent counterexamples.
    const personal = notes.filter(n=>n.personal)
    const published = personal.length ? propositions({...data,knowledge:undefined},user,saved) : notes
    return {notes,personal,public:published}
  }
  const items = new Map<string,any>(data.items.map((i:any) => [i.id,i]))
  const mine = (id:string) => items.get(id)?.author===user
  const belongs = (id:string) => mine(id) || saved.has(id)
  const pairs = new Map<string,any>()
  const kinds = ["conflicts","supports","transfer","equivalent","related"]
  for (const link of data.relations) {
    const {leftItem:a,rightItem:b,kind} = link, rank = kinds.indexOf(kind)
    if (!a || !b || a===b || rank<0 || !link.reason?.trim() || (!belongs(a) && !belongs(b))) continue
    const key = JSON.stringify([a,b].sort())
    if ((pairs.get(key)?.rank ?? Infinity)<=rank || (mine(a)&&mine(b))) continue
    const reverse = mine(b)||!belongs(a)
    const left = items.get(a) || {id:a,title:link.leftTitle}
    const right = items.get(b) || {id:b,title:link.rightTitle}
    pairs.set(key,{...link,rank,group:"links",source:reverse?right:left,target:reverse?left:right})
  }
  const links = [...pairs.values()].sort((a,b) => Number(b.kind==="conflicts")-Number(a.kind==="conflicts"))
  const matched = new Set(links.map(l => l.target.id))
  const extra = data.recommended.filter((p:any) => !matched.has(p.id)).slice(0,4)
  extra.forEach((item:any,i:number) => links.splice(i*3+1,0,{group:"match",kind:"match",item}))
  const feedback = (data.alerts||[]).map((alert:any) => ({
    group:"alert",kind:"alert",item:{id:alert.itemId,title:alert.title || "跟踪的原帖已撤回"},alert,
  }))
  for (const [id,entries] of groupByPost(data.evidence)) {
    if(mine(id)) feedback.push({group:"feedback",kind:"feedback",entries,item:items.get(id)})
  }
  const questions = data.questions.filter((q:any) => q.item && q.body && (q.author?q.author===user:mine(q.item)))
    .map((q:any) => ({...q,group:"questions",kind:"questions",item:items.get(q.item)||{id:q.item,title:q.title}}))
  const all:any[] = []
  for(let i=0;i<Math.max(links.length,feedback.length,questions.length);i++) {
    for (const item of [links[i],feedback[i],questions[i]]) if(item) all.push(item)
  }
  return {all,links,feedback,questions}
}

function Correction(props:{ctx:Context,point:KnowledgeClaim,changed:()=>void}) {
  const {ctx,point,changed} = props
  const text = signal(propositionText(point)), editing = signal(false), busy = signal(false), active = session(ctx)
  async function save() {
    if (busy()) return
    const value = statementText(text())
    if (!value || value===propositionText(point)) return ctx.toast("请用一句陈述句填写修改后的命题")
    busy.set(true)
    try {
      await ctx.api("claims/"+enc(point.id)+"/corrections",
        {body:value,version:point.version,sourceVersion:point.sourceVersion})
      if (!active()) return
      point.body=value
      point.edited=point.corrected=true
      ctx.toast("已提交更正，等待重新提取")
      changed()
    } catch (err:any) { if(active()) ctx.toast(err.message) }
    finally { if (active()) busy.set(false) }
  }
  return <If when={editing()} else={<Action text="纠正 AI 理解" icon="edit" press={() => editing.set(true)}/>}>
    <View style={{gap:9}}>
      <Input value={text()} multiline maxLength={240} onChange={e=>text.set(e.value)} readonly={busy()}
        accessibilityLabel="更正命题" style={{...body,height:96,padding:12,backgroundColor:"#fff",borderRadius:14}}/>
      <Text style={hint}>更正会公开并触发重新提取，原帖不会改变。</Text>
      <View style={wrap}>
        <Action text="取消" press={() => editing.set(false)} disabled={busy()}/>
        <Action text="提交公开更正" solid disabled={busy()} press={save}/>
      </View>
    </View>
  </If>
}

function Statement(props:{ctx:Context,note:Proposition,changed:()=>void}) {
  const {ctx,note,changed} = props
  const stale = signal(false)
  const support = note.evidence.filter(e => e.stance==="support")
  const refute = note.evidence.filter(e => e.stance==="refute")
  const origins = new Set<string>(note.evidence.map(e => sourceNames[e.origin]))
  const meta = ["支持 "+support.length,"反驳 "+refute.length,note.personal?"个人整理":"公开命题",modelLabel(note),
    origins.size>1?origins.size+" 类来源":[...origins][0],note.points.some(p => p.corrected)?"作者更正":""]
    .filter(Boolean).join("  ·  ")
  const conceptMap = new Map<string,string>()
  for (const p of note.points) for(const c of p.concepts||[]) {
    if (c.description && p.excerpt.includes(c.label||c.name) &&
      ![p.body,p.excerpt,note.statement].includes(c.description)) conceptMap.set(c.name,c.description)
  }
  const groups = [{name:"支持依据",entries:support,color:"#0f7358"},
    {name:"反驳依据",entries:refute,color:"#ac283d"}]
  return <If when={!stale()} else={<View style={inset}>
    <Text style={hint}>原帖或引文已变化，请刷新知识后重新核对。</Text>
  </View>}><Disclosure title={note.statement} meta={meta} icon="books">
    <If when={note.conditions}><Text style={hint}>{note.conditions?.replaceAll("outcome=unverified","结果尚未验证")}</Text></If>
    <Each of={groups}>{group =>
      <View style={{gap:9}}>
        <Text style={{...title,fontSize:15,color:group().color}}>{group().name+"  "+group().entries.length}</Text>
        <If when={!group().entries.length}><Text style={hint}>本组尚无反驳依据。</Text></If>
        <Each of={group().entries}>{entry =>
          <View style={inset}>
            <Text style={hint}>{[sourceNames[entry().origin],entry().item.version && "原帖第 "+entry().item.version+" 版",
              entry().item.author && person(ctx,entry().item.author!).name].filter(Boolean).join(" · ")}</Text>
            <If when={entry().origin==="experience"} else={<Source ctx={ctx} item={entry().item.id} text={entry().item.title}/>}>
              <Text style={{...body,fontWeight:600}}>{entry().item.title}</Text>
            </If>
            <Text style={hint}>{evidenceSummary(entry(),note.personal)}</Text>
            <If when={note.personal && entry().point}>
              <Text style={hint}>{"所引公开命题 · "+modelLabel(entry().point)}</Text>
            </If>
            <If when={entry().reason && entry().reason!==entry().excerpt}><Text style={body}>{entry().reason}</Text></If>
            <If when={entry().conditions && entry().conditions!==note.conditions}><Text style={hint}>{entry().conditions?.replaceAll("outcome=unverified","结果尚未验证")}</Text></If>
            <If when={entry().relation?.uncertainty}><Text style={hint}>{entry().relation?.uncertainty}</Text></If>
            <View selectable>
              <Text style={{...body,paddingLeft:12,borderLeftWidth:3,borderColor:group().color,color:dim}}>{entry().excerpt}</Text>
            </View>
            <If when={entry().resultQuote && entry().resultQuote!==entry().excerpt}>
              <Text style={{...hint,color:group().color}}>{"结果原文 · "+entry().resultQuote}</Text>
            </If>
            <Original ctx={ctx} entry={entry()} stale={()=>stale.set(true)}/>
            <If when={entry().origin==="mine" && entry().point?.version && entry().point?.sourceVersion}>
              <Correction ctx={ctx} point={entry().point!} changed={changed}/>
            </If>
          </View>}
        </Each>
      </View>}
    </Each>
    <Each of={[...conceptMap]}>{term =>
      <Disclosure title={term()[0]} icon="book"><Text style={body}>{term()[1]}</Text></Disclosure>}
    </Each>
    <Each of={note.related}>{pair =>
      <View style={inset}>
        <Text style={hint}>{labels[pair().link.kind]+" · "+modelLabel(pair().link)}</Text>
        <Source ctx={ctx} item={pair().item.id} text={pair().item.title}/>
        <Text style={body}>{pair().link.reason}</Text>
        <If when={pair().link.uncertainty}><Text style={hint}>{pair().link.uncertainty}</Text></If>
      </View>}
    </Each>
  </Disclosure></If>
}

function Discovery(props:{ctx:Context,entry:any}) {
  const {ctx,entry:e} = props
  const pair = e.group==="links", question = e.group==="questions"
  const text = question?e.body:pair?e.headline||e.target.title:e.item.title
  const details = pair ? "关联到《"+e.source.title+"》" : question ?
    [states[e.status],e.responseCount && e.responseCount+" 条回答",e.answer?.body&&"有 AI 解答",e.demands&&e.demands+" 人关注"].filter(Boolean).join(" · ") :
    e.group==="feedback"?e.entries.length+" 条实践反馈":e.group==="match"?e.item.summary:""
  const glyphs:Record<string,string> = {conflicts:"contrast",supports:"agree",transfer:"trend",equivalent:"link",
    feedback:"experiment",questions:"comment",alert:"refresh"}
  return <Disclosure title={text} description={details} meta={labels[e.kind]} icon={glyphs[e.kind]||"book"} color={color(e.kind)}>
    <If when={pair}>
      <View style={inset}>
        <Text style={{...hint,color:primary}}>{"AI 关联理由 · "+modelLabel(e)}</Text>
        <Text style={body}>{e.reason}</Text>
        <Each of={[e.source,e.target]}>{item =>
          <View>
            <Source ctx={ctx} item={item().id} text={item().title}/>
            <Text style={hint}>{e.leftItem===item().id?e.leftExcerpt:e.rightExcerpt}</Text>
          </View>}
        </Each>
        <Text style={hint}>{[e.conditions,e.uncertainty,e.disputed&&"相关材料存在争议，请核对原文。"].filter(Boolean).join("\n")}</Text>
      </View>
    </If>
    <If when={e.group==="match"}>
      <Text style={hint}>这篇帖子与你的知识命题或近期经验有关。推荐仅在站内匹配。</Text>
      <Source ctx={ctx} item={e.item.id} text={e.item.title}/>
    </If>
    <If when={e.group==="alert"}>
      <Text style={body}>{e.alert?.currentVersion?"原帖已更新到第 "+e.alert?.currentVersion+" 版，请复查当时的结果。":"原帖已撤回，请重新核对。"}</Text>
      <If when={e.alert?.currentVersion}><Source ctx={ctx} item={e.item.id} text={e.item.title}/></If>
      <Action text="查看实践记录" icon="experiment" press={() => ctx.go("/me/experiences")}/>
    </If>
    <If when={e.group==="feedback"}>
      <Each of={e.entries as any[]}>{trial =>
        <View style={inset}>
          <View style={row}>
            <Action text={person(ctx,trial().author).name} press={() => ctx.go(authorPath(trial().author))}/>
            <Text style={hint}>{outcomes[trial().outcome]}</Text>
          </View>
          <Text style={body}>{trial().body}</Text>
        </View>}
      </Each>
      <Source ctx={ctx} item={e.item.id} text={e.item.title}/>
    </If>
    <If when={question}>
      <If when={e.response?.body}>
        <Text style={hint}>{"最新回答 · "+person(ctx,e.response?.author).name+" · "+date(e.response?.createdAt)}</Text>
        <Text style={body}>{e.response?.body}</Text>
        <Source ctx={ctx} item={e.item.id} text="查看回答和回复" query={"?commentId="+enc(e.response?.id)}/>
      </If>
      <If when={e.answer?.body}>
        <Text style={hint}>社区 AI 解答</Text>
        <Text style={body}>{e.answer?.body}</Text>
        <Source ctx={ctx} item={e.item.id} text="查看解答和引用" query={"?answerId="+enc(e.answer?.id)}/>
      </If>
      <If when={!e.response?.body&&!e.answer?.body}><Text style={hint}>还没有人回答这个问题。</Text></If>
      <Source ctx={ctx} item={e.item.id} text={e.item.title||"查看原问题"} query={"?questionId="+enc(e.id)}/>
    </If>
  </Disclosure>
}

function matches(q:string,e:any) {
  return words(q, [e.statement,e.answer?.body,e.response?.body,e.headline,e.body,e.reason,e.conditions,
    labels[e.kind],e.source?.title,e.target?.title,e.item?.title,e.item?.summary,states[e.status],
    ...(e.points||[]).flatMap((p:any) => [p.body,p.excerpt,...(p.concepts||[]).map((c:any)=>c.name)]),
    e.statement && modelLabel(e),
    ...(e.evidence||[]).flatMap((a:any) => [a.excerpt,a.reason,a.item.title,sourceNames[a.origin as keyof typeof sourceNames],modelLabel(a)]),
    ...(e.entries||[]).map((a:any)=>a.body)])
}

export function Insights(props:{ctx:Context,library:boolean}) {
  const {ctx,library} = props
  const query = signal(""), section = signal(library?"notes":"all"), limit = signal(12)
  const groups = signal<Record<string,any[]>>({}), active = session(ctx)
  const state = ctx.state(), user = state.user.id
  const saved = new Set<string>(state.marks.filter((m:any) => m.kind==="bookmark").map((m:any)=>m.target))
  const problem = signal(""), ready = signal(false), verified=signal(!library)
  let request:AbortController|undefined, snapshot:any
  cleanup(() => request?.abort())
  function render() { if (snapshot && active()) groups.set(organize(snapshot,user,saved,library)) }
  function refreshLibrary(ok:boolean) {
    verified.set(ok)
    if (ok) { void load(); return }
    request?.abort()
    snapshot=null
    groups.set({})
    ready.set(false)
    problem.set("")
  }
  async function load() {
    if (!active() || !verified()) return
    request?.abort()
    request = new AbortController()
    const {signal} = request
    problem.set("")
    try {
      const [data,ids,tracking] = await Promise.all([
        ctx.api("/home/insights",undefined,{library,signal}),
        !library && state.experienceMode!=="off" ? ctx.api("/home/recommendations").catch(()=>[]) : [],
        !library && state.hasAttemptAlerts ? ctx.api("attempts/alerts").catch(()=>null) : null,
      ])
      if (!active() || signal.aborted) return
      if (library && data.owner!==user) throw new Error("账号已变化，请重新读取我的知识。")
      const recommended = ids.map((id:string)=>state.items.find((p:any)=>p.id===id))
        .filter((p:any)=>p&&p.author!==user&&!saved.has(p.id)).map((p:any)=>({...p,summary:excerpt(p)}))
      snapshot = {...data,recommended,alerts:tracking?.alerts}
      render()
      ready.set(true)
    } catch (err:any) {
      if (!active() || signal.aborted) return
      snapshot = null
      groups.set({})
      ready.set(false)
      problem.set(err.message)
    }
  }
  // For the private library, read the rule first so the snapshot cannot
  // precede the last successful job reported by an already-idle queue.
  if (!library) void load()
  const rows = computed(() => active() ? (groups()[section()]||[]).filter(e => !query()||matches(query(),e)) : [])
  return <View style={{gap:14}}>
    <If when={library}><KnowledgeStatus ctx={ctx} refresh={refreshLibrary}/></If>
    <View style={{...wrap,gap:5}}>
      <If when={library}>
        <Text style={heading}>知识命题</Text>
        <Text style={hint}>{ready()?rows().length+" 条":""}</Text>
      </If>
      <If when={!library}>
        <View style={{...wrap,gap:2}}>
          <Each of={filters}>{f =>
            <Action text={f()[1]} active={section()===f()[0]} press={() => {section.set(f()[0]);limit.set(12)}}/>}
          </Each>
        </View>
      </If>
      <View style={{flexGrow:1}}/>
      <View style={{flexGrow:1,minWidth:ctx.width()<600?"100%":200,maxWidth:390}}>
        <Search query={query} label={library?"搜索命题、来源或依据":"搜索我的发现"} onSearch={() => limit.set(12)}/>
      </View>
    </View>
    <If when={library && active() && ready() && groups().notes?.length}>
      <View style={wrap}>
        <Each of={[["notes","全部"],["personal","个人整理"],["public","公开命题"]]}>{f=>
          <Action text={f()[1]+" "+(groups()[f()[0]]?.length || 0)} active={section()===f()[0]}
            press={()=>{section.set(f()[0]);limit.set(12)}}/>}
        </Each>
      </View>
    </If>
    <If when={problem()}><Empty message={problem()} action="重新加载" press={load}/></If>
    <If when={verified()&&!problem()&&!ready()}><Empty message="正在读取…"/></If>
    <If when={!problem()&&ready()&&!rows().length}>
      <Empty message={query()?"没有匹配的内容":section()==="personal"?"还没有可核对的个人整理结果。":
        section()==="public"?"你的帖子和收藏中还没有公开命题。":library?"还没有可以核对的命题。":"暂时没有新的发现"}
        action={query()?"清空搜索":undefined} press={()=>query.set("")}/>
    </If>
    <Each of={rows().slice(0,limit())}>{entry =>
      <If when={library} else={<Discovery ctx={ctx} entry={entry()}/>}>
        <Statement ctx={ctx} note={entry()} changed={render}/>
      </If>}
    </Each>
    <If when={limit()<rows().length}><Action text="加载更多" press={() => limit.update(n=>n+12)}/></If>
  </View>
}
