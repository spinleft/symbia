import { computed, signal, Text, View, type Signal } from "nsh"
import type { Context } from "../core"
import { Icon } from "../ui"
import { ReviewBody } from "./review"
import { modelLabel } from "../domain/knowledge-status"
import { Ask } from "./conversation"
import { KnowledgeStatus } from "./knowledge"
import {
  Action, Disclosure, Empty, body, date, dim, enc, heading, hint, inset,
  outcomes, readPath, row, session, title, wrap,
} from "./shared"

function Weekly(props:{ctx:Context}) {
  const {ctx} = props
  const active = session(ctx), archive = signal<any[]>([]), index = signal(0), status = signal("")
  const draft = () => archive()[index()]
  async function load() {
    status.set("正在读取…")
    try {
      const {drafts} = await ctx.api("automations")
      if (!active()) return
      archive.set(drafts.filter((d:any)=>d.action==="weekly"&&d.status!=="ignored"))
      index.set(0)
      status.set(archive().length?"":"还没有回顾。可在「模型与助手」的项目自动化中设置每周回顾。")
    } catch(e:any) { if(active()) status.set(e.message) }
  }
  load()
  return <View style={{gap:9}}>
    <If when={status()}><Text style={hint}>{status()}</Text></If>
    <If when={active() && draft()}>
      <Text style={hint}>{date(draft()?.createdAt)+(draft()?.status==="pending"?" · 待确认":" · 已保存")}</Text>
      <Text style={hint}>{modelLabel(draft())}</Text>
      <Text style={title}>{draft()?.title}</Text>
      <Text style={body}>{draft()?.body}</Text>
      <If when={draft()?.status==="pending"}><Action text="前往待确认" press={()=>ctx.go("/me/pending")}/></If>
    </If>
    <View style={wrap}>
      <If when={archive().length>1}>
        <Action text="更新一期" press={()=>index.update(i=>i-1)} disabled={index()===0}/>
        <Text style={hint}>{(index()+1)+" / "+archive().length}</Text>
        <Action text="更早一期" press={()=>index.update(i=>i+1)} disabled={index()+1>=archive().length}/>
      </If>
      <Action text="刷新" press={load}/>
      <Action text="管理项目自动化" press={()=>ctx.go("/settings/agent")}/>
    </View>
  </View>
}

export function Agent(props:{ctx:Context}) {
  const {ctx} = props
  return <View style={{gap:17}}>
    <View style={{...row,justifyContent:"space-between"}}>
      <Text style={heading}>我的 Agent</Text>
      <Action text="模型与助手" icon="settings" press={()=>ctx.go("/settings/agent")}/>
    </View>
    <Ask ctx={ctx}/>
    <KnowledgeStatus ctx={ctx}/>
    <Disclosure title="每周回顾" icon="clock"><Weekly ctx={ctx}/></Disclosure>
  </View>
}

const kinds:Record<string,string> = {
  article:"帖子草稿",answer:"回答草稿",feedback:"反馈草稿",practice:"实践草稿",
  summary:"经验摘要",merge:"经验合并建议",weekly:"每周回顾",post:"帖子草稿",
}
export function pendingRows(proposals:any[],drafts:any[]) {
  const rows = proposals.filter(p=>!p.status||p.status==="pending").map(p=>{
    const payload = p.publicPayload||{}
    return {...p,slot:"proposal/"+p.id+"/"+p.revision,kind:kinds[p.target.action],origin:p.client,
      proposal:true,public:true,article:p.target.action==="article",payload,
      title:payload.title||p.targetTitle||kinds[p.target.action],body:payload.body||payload.summary||"",itemId:p.target.itemId}
  })
  for(const d of drafts) if(d.status==="pending") rows.push({...d,slot:"draft/"+d.id+"/"+d.revision,
    kind:kinds[d.action],origin:"个人自动化 · "+modelLabel(d),public:d.action==="post",article:d.action==="post",payload:{links:d.links||[]}})
  return rows
}

type Review = {revision:number,proposal?:boolean,images?:unknown[],payload?:{links?:unknown[]}}
export function reviewDecision(d:Review,approve:boolean) {
  if (!approve) return {action:"ignore",revision:d.revision}
  return {
    action:"approve",revision:d.revision,
    ...(!d.proposal && {confirmed:true}),
    ...(d.images?.length && {confirmImages:true}),
    ...(!d.proposal && d.payload?.links?.length && {confirmLinks:true}),
  }
}

function reviewText(r:any,user:any) {
  const {payload:p,target:t} = r
  return [
    r.public?"公开署名 · "+user.name+"（@"+user.id+"）":"存入「我的经验」 · 仅自己可见",
    t?.itemId && "关联原帖 · "+(r.targetTitle||t.itemId)+" · 版本 "+t.version,
    t?.questionId && "回复问题 · "+t.questionId, t?.claimId && "反馈命题 · "+t.claimId+" · 版本 "+t.claimVersion,
    r.title,!r.article && r.body,p.conditions && "条件 · "+p.conditions,p.outcome && "结果 · "+(outcomes[p.outcome]||p.outcome),
    ...(p.questions||[]).map((q:string)=>"问题 · "+q),
    ...(p.links||[]).map((l:any)=>(l.purpose==="evidence"?"依据":"关联阅读")+" · "+l.target+" · 版本 "+l.version+" "+(l.note||"")),
  ].filter(Boolean).join("\n\n")
}

function Draft(props:{
  ctx:Context,draft:any,busy:Signal<boolean>,finish:(d:any,approve:boolean)=>void,defer:(slot:string)=>void
}) {
  const {ctx,draft:d,busy,finish,defer} = props
  const choice = signal(""), loaded = signal(false)
  const blocked = !d.proposal && ctx.state().experienceMode==="off"
  const decide = (action:string) => { loaded.set(false); choice.set(action) }
  const disabled = () => busy() || (choice()==="approve" && !!d.images?.length && !loaded())
  return <Disclosure title={d.title} meta={[d.kind,d.origin,"版本 "+d.revision,d.editing&&"有未提交的修改"].filter(Boolean).join(" · ")}>
    <If when={!choice()}>
      <If when={d.article} else={<Text style={body}>{d.body}</Text>}>
        <ReviewBody ctx={ctx} article={d}/>
      </If>
      <If when={d.reason}><Text style={hint}>{"建议理由 · "+d.reason}</Text></If>
      <If when={d.editing}><Text style={hint}>这里显示的是上一版。请继续编辑，保存或放弃修改后再审核。</Text></If>
      <If when={blocked}><Action text="允许保存经验后再处理" press={()=>ctx.go("/settings/experience")}/></If>
      <View style={wrap}>
        <If when={!blocked}>
          <Action text={d.editing?"继续编辑":"编辑"} icon="edit" disabled={busy()} press={()=>ctx.go("/draft/"+enc(d.slot))}/>
        </If>
        <Action text="稍后处理" disabled={busy()} press={()=>defer(d.slot)}/>
        <If when={d.itemId}><Action text="查看原帖" press={()=>ctx.go(readPath(d.itemId))}/></If>
        <If when={!d.editing}>
          <Action text="忽略" disabled={busy()} press={()=>decide("ignore")}/>
          <If when={!blocked}><Action text={d.public?"审核发布":"存为经验"} active disabled={busy()} press={()=>decide("approve")}/></If>
        </If>
      </View>
    </If>
    <If when={choice()}>
      <View style={inset}>
        <If when={choice()==="approve"} else={<Text style={body}>忽略后会从待确认列表移除，不会公开或存为经验。</Text>}>
          <Text style={title}>{d.public?"核对即将公开的内容":"核对要保存的个人经验"}</Text>
          <Text style={body}>{reviewText(d,ctx.state().user)}</Text>
          <If when={d.article}><ReviewBody ctx={ctx} article={d} ready={ok=>loaded.set(ok)}/></If>
          <If when={d.public}><Text style={hint}>公开内容可被搜索和社区 AI 引用。请先移除敏感信息。</Text></If>
        </If>
        <View style={wrap}>
          <Action text="取消" disabled={busy()} press={()=>decide("")}/>
          <Action text={choice()==="ignore"?"确认忽略":d.public?"确认公开发布":"确认保存经验"} solid
            disabled={disabled()} press={()=>{if (!disabled()) finish(d,choice()==="approve")}}/>
        </View>
      </View>
    </If>
  </Disclosure>
}

export function Pending(props:{ctx:Context}) {
  const {ctx} = props
  const active = session(ctx), rows = signal<any[]>([]), later = signal<string[]>([]), busy = signal(false)
  const ready = signal(false), problem = signal("")
  const visible = computed(()=>rows().filter(d => !later().includes(d.slot)))
  async function run(fn:()=>Promise<void>) {
    if (!active() || busy()) return
    busy.set(true); problem.set("")
    try { await fn() }
    catch(e:any) { if(active()) problem.set(e.message) }
    finally { if(active()) busy.set(false) }
  }
  function load() {
    return run(async()=>{
      const [p,d,inbox] = await Promise.all([ctx.api("proposals"),ctx.api("automations"),ctx.api("/home/inbox")])
      if(!active())return
      if(inbox.id!==ctx.state().user.id) return ctx.refresh()
      const all = pendingRows(p.proposals,d.drafts)
      const deferred = new Set<string>(inbox.later || [])
      later.set(all.filter(r=>deferred.has(r.slot)).map(r=>r.slot))
      rows.set(all)
      ctx.setPendingCount(inbox.pendingCount ?? visible().length)
      ready.set(true)
    })
  }
  function defer(slot:string) {
    return run(async()=>{
      await ctx.api("/home/review-later",{slot})
      if (!active()) return
      later.update(old=>slot?[...old,slot]:[])
      ctx.setPendingCount(visible().length)
    })
  }
  function finish(d:any,approve:boolean) {
    return run(async()=>{
      const change = reviewDecision(d,approve)
      const result = await ctx.api((d.proposal?"proposals/":"drafts/")+enc(d.id)+"/review",change)
      if (!active()) return
      rows.update(old=>old.filter(r=>r.slot!==d.slot))
      ctx.setPendingCount(visible().length)
      ctx.toast(approve?d.public?"已发布":"已存入我的经验":"已忽略")
      await ctx.refresh()
      if(active()&&approve&&d.article&&result.itemId) ctx.go(readPath(result.itemId))
    })
  }
  load()
  return <View style={{gap:16}}>
    <View style={{...row,justifyContent:"space-between"}}>
      <Text style={heading}>待确认</Text>
      <View style={row}><Icon name="lock" size={15} color={dim}/><Text style={hint}>仅自己可见</Text></View>
    </View>
    <If when={problem()}><Empty message={problem()} action="重新加载" press={load}/></If>
    <If when={ready() && !busy() && !problem() && visible().length!==ctx.pendingCount()}>
      <Action text="待确认内容已更新，重新加载" active press={load}/>
    </If>
    <If when={ready()&&!visible().length}><Empty message="暂无待确认的草稿"/></If>
    <Each of={visible()}>{d => <Draft ctx={ctx} draft={d()} busy={busy} finish={finish} defer={defer}/>}</Each>
    <If when={later().length>0}>
      <Action text={"恢复稍后处理的草稿（"+later().length+"）"} disabled={busy()} press={()=>defer("")}/>
    </If>
  </View>
}
