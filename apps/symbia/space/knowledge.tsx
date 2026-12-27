import { cleanup, computed, signal, Text, View } from "nsh"
import type { Context } from "../core"
import { knowledgeReport, modelLabel } from "../domain/knowledge-status"
import type { Proposition } from "../domain/knowledge"
import { Icon } from "../ui"
import {
  Action, body, Disclosure, enc, hint, outcomes, panel, primary, session, title, wrap,
} from "./shared"

// Poll only the small, owner-bound rule. Fetch the library again when a job
// changes state, keeping an expanded source open while the queue is unchanged.
export function KnowledgeStatus(props:{ctx:Context,refresh?:(verified:boolean)=>void}) {
  const {ctx,refresh} = props
  const owner = ctx.state().user.id, active = session(ctx)
  const rule = signal<any>(null), problem = signal(""), busy = signal(false)
  const report = computed(()=>knowledgeReport(rule()))
  let timer:number|undefined
  const request = new AbortController()
  cleanup(()=>{ clearTimeout(timer); request.abort() })
  async function load(manual=false) {
    if (!active() || busy()) return
    clearTimeout(timer)
    busy.set(true)
    try {
      const next = await ctx.api("/home/knowledge-rule",undefined,{signal:request.signal})
      if (!active()) return
      if (next.owner!==owner) throw new Error("账号已变化，请刷新授权状态。")
      const changed = JSON.stringify(rule())!==JSON.stringify(next)
      rule.set(next)
      problem.set("")
      if (changed || manual) refresh?.(true)
      if (knowledgeReport(next).pending) timer=setTimeout(()=>load(),5000)
    } catch(e:any) {
      if (!active()) return
      rule.set(null)
      problem.set(e.message || "暂时无法读取授权状态。")
      refresh?.(false)
    } finally { if (active()) busy.set(false) }
  }
  void load()
  return <View style={panel}>
    <View style={wrap}>
      <Icon name="books" size={20} color={primary}/>
      <Text style={title}>自动整理我的知识</Text>
      <Text style={{...hint,color:primary}}>{problem()?"状态未知":report().badge}</Text>
    </View>
    <If when={report().model}><Text style={body}>{report().model}</Text></If>
    <If when={refresh} else={<Text style={hint}>授权后，从帖子、收藏和个人经验中提取命题，合并相同观点，更新支持和反驳的依据。</Text>}>
      <Text style={hint}>公开命题来自你的帖子和收藏。个人整理仅展示有可核对来源的历史结果。</Text>
    </If>
    <If when={report().progress}><Text style={body}>{report().progress}</Text></If>
    <If when={problem() || report().issue}><Text style={hint}>{problem() || report().issue}</Text></If>
    <View style={wrap}>
      <Action text="管理授权" active press={()=>ctx.go("/settings/agent")}/>
      <If when={!refresh}><Action text="查看我的知识" press={()=>ctx.go("/me/knowledge")}/></If>
      <Action text={refresh?"刷新知识":"刷新状态"} icon="refresh" disabled={busy()} press={()=>load(true)}/>
    </View>
  </View>
}

type Evidence = Proposition["evidence"][number]

// The private snapshot already contains the cited note. Never send a private
// excerpt or proposition to a search API in order to find its original.
export function Original(props:{ctx:Context,entry:Evidence,stale:()=>void}) {
  const {entry,ctx} = props
  const {item,note} = entry
  if (note) return <Disclosure title="核对经验原文" icon="lock">
    <View selectable style={{gap:8}}>
      <Text style={hint}>{["仅自己可见",note.revision && "第 "+note.revision+" 版",outcomes[note.outcome||""]].filter(Boolean).join(" · ")}</Text>
      <Text style={body}>{note.summary}</Text>
      <If when={note.conditions}><Text style={hint}>{"适用条件 · "+note.conditions}</Text></If>
      <Each of={note.details?.steps || []}>{(step,i)=>
        <View style={{gap:3}}>
          <Text style={body}>{(i()+1)+". "+step().action}</Text>
          <If when={step().observation}><Text style={body}>{step().observation}</Text></If>
        </View>}
      </Each>
      <Each of={note.details?.limitations || []}>{l=><Text style={hint}>{"局限 · "+l()}</Text>}</Each>
    </View>
    <Action text="管理我的经验" press={()=>ctx.go("/me/experiences")}/>
  </Disclosure>
  const active=session(ctx), request=new AbortController()
  const busy=signal(false), notice=signal(""), context=signal("")
  cleanup(()=>request.abort())
  async function verify() {
    if (!active() || busy()) return
    if (context()) { context.set(""); return }
    busy.set(true)
    notice.set("")
    try {
      const data=await ctx.api("items/"+enc(item.id),undefined,{anonymous:true,signal:request.signal})
      if (!active()) return
      const current=data.item
      const text=[current?.title,current?.body,current?.conditions].filter(v=>typeof v==="string").join("\n")
      const at=text.indexOf(entry.excerpt)
      if (!current || current.id!==item.id || (item.author && item.author!==current.author) ||
          (item.version && current.version!==item.version) || at<0) {
        props.stale()
        return
      }
      const end=at+entry.excerpt.length
      context.set((at>100?"…":"")+text.slice(Math.max(0,at-100),end+100)+(text.length>end+100?"…":""))
    } catch {
      if (active()) notice.set("暂时无法读取原帖，请刷新知识后重试。")
    } finally { if (active()) busy.set(false) }
  }
  return <View style={{gap:5}}>
    <View style={wrap}>
      <Action text={busy()?"正在核对…":context()?"收起上下文":"核对帖子原文"} disabled={busy()} press={verify}/>
      <If when={context()}><Text style={{...hint,color:"#0f7358"}}>引文与原帖一致</Text></If>
    </View>
    <If when={context()}><View selectable><Text style={body}>{context()}</Text></View></If>
    <If when={notice()}><Text style={hint}>{notice()}</Text></If>
  </View>
}

export function evidenceSummary(entry:Evidence,personal:boolean) {
  const attribution = entry.relation ? "社区关联" : personal ? "个人整理" : "公开命题"
  return [attribution,modelLabel(entry),entry.relation?.disputed || entry.point?.status==="disputed" ? "存在争议" : ""]
    .filter(Boolean).join(" · ")
}
