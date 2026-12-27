import { cleanup, computed, signal, Text, View } from "nsh"
import type { Context } from "../core"
import { Icon } from "../ui"
import {
  Action, Empty, Search, body, card, date, enc, heading, hint, inset, primary, row, session, title, words, wrap,
} from "./shared"

type Draft = {slot:string, revision:string, title:string, updatedAt:string, imageCount:number}

// A listed copy always opens at the revision the owner saw. Never interpret
// an expired working copy as a request for an empty editor.
export function draftPath(slot:string,revision:string) {
  const version = "?revision="+enc(revision)
  if (slot==="new") return "/new"+version
  if (/^new:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(slot)) return "/new/"+slot.slice(4)+version
  const post = /^post:([A-Za-z0-9_-]{1,160})\/[1-9]\d*$/.exec(slot)
  if (post) return "/edit/"+post[1]+version
  if (/^pending:(proposal|draft)\/[A-Za-z0-9_-]{1,160}\/[1-9]\d*$/.test(slot))
    return "/draft/"+enc(slot.slice(8))+version
  throw new Error("无法识别草稿，请刷新后重试。")
}

function describe(d:Draft) {
  const pending = d.slot.startsWith("pending:"), post = d.slot.startsWith("post:")
  return {
    ...d, path:draftPath(d.slot,d.revision), name:d.title.trim() || "无标题草稿",
    kind:pending?"待确认稿的修改":post?"已发布帖子的修改":d.slot==="new"?"新帖 · 自动暂存":"新帖草稿",
    warning:pending?"仅删除本次编辑，原稿仍在「待确认」中。":post?"仅删除未发布的修改，已发布的帖子会保留。":
      "删除后无法恢复这份草稿及其中的图片。",
  }
}

export function Drafts(props:{ctx:Context}) {
  const {ctx} = props
  const owner = ctx.state().user.id, active = session(ctx)
  const request = new AbortController()
  cleanup(()=>request.abort())
  const drafts = signal<ReturnType<typeof describe>[]>([])
  const capacity = signal(0)
  const full = computed(()=>capacity()>0 && drafts().filter(d=>d.slot.startsWith("new:")).length>=capacity())
  const query = signal(""), confirm = signal(""), limit = signal(20)
  const busy = signal(false), ready = signal(false), problem = signal("")
  const visible = computed(()=>drafts().filter(d=>words(query(),[d.name,d.kind])))
  const reset = ()=>{limit.set(20);confirm.set("")}
  async function load() {
    if (!active() || busy()) return
    busy.set(true)
    problem.set("")
    reset()
    try {
      const result = await ctx.api("/home/composer-drafts",undefined,{signal:request.signal})
      if (!active()) return
      if (result?.owner!==owner || !Array.isArray(result.drafts))
        throw new Error("无法核对当前账号的草稿，请重新读取。")
      capacity.set(result.maxStored || 0)
      drafts.set(result.drafts.map(describe))
      ready.set(true)
    } catch (e:any) {
      if (!active()) return
      drafts.set([])
      capacity.set(0)
      ready.set(false)
      problem.set(e.message || "无法读取草稿箱。")
    } finally { if (active()) busy.set(false) }
  }
  async function remove(copy:Draft) {
    if (!active() || busy() || confirm()!==copy.revision) return
    busy.set(true)
    confirm.set("")
    try {
      await ctx.api("/home/composer?slot="+enc(copy.slot),{revision:copy.revision,snapshot:null},{signal:request.signal})
      if (!active()) return
      drafts.update(all=>all.filter(d=>d.slot!==copy.slot))
      ctx.toast("已删除草稿")
    } catch (e:any) {
      if (!active()) return
      ctx.toast(e.message || "删除未确认，请检查最新草稿。")
      // A different editor may have saved a new revision. Show the current
      // list and require a new confirmation before issuing another delete.
      busy.set(false)
      await load()
    } finally { if (active()) busy.set(false) }
  }
  void load()
  return <View style={{gap:14}}>
    <View style={wrap}>
      <Text style={heading}>草稿箱</Text>
      <View style={{flexGrow:1}}/>
      <Action text="刷新" icon="refresh" label="刷新草稿箱" disabled={busy()} press={load}/>
      <Action text="新建草稿" icon="plus" solid disabled={!ready() || busy() || full()} press={()=>ctx.go("/new/fresh")}/>
    </View>
    <View style={wrap}>
      <Icon name="lock" size={15} color={primary}/>
      <Text style={hint}>{ready()?drafts().length+" 份 · 仅自己可见":"仅自己可见"}</Text>
      <If when={drafts().length>1 || query()}>
        <View style={{flexGrow:1}}/>
        <Search query={query} label="搜索草稿标题或类型" onSearch={reset}/>
      </If>
    </View>
    <If when={full()}>
      <Text style={body}>{"已存满 "+capacity()+" 份新帖草稿。发布或删除一份后就能继续新建。"}</Text>
    </If>
    <If when={!ready()}>
      <Empty message={problem() || "正在读取草稿…"} action={problem()?"重新读取":undefined} press={load}/>
    </If>
    <If when={ready() && !visible().length}>
      <Empty message={query()?"没有匹配的草稿":"还没有草稿。写帖时选择「存为草稿」，就能在这里继续编辑。"}
        action={query()?"清空搜索":undefined} press={()=>{query.set("");reset()}}/>
    </If>
    <Each of={visible().slice(0,limit())}>{d =>
      <View style={{...card,padding:17,gap:8}}>
        <View style={wrap}>
          <Text style={{...hint,color:primary,fontWeight:600}}>{d().kind}</Text>
          <If when={d().imageCount>0}><Text style={hint}>{d().imageCount+" 张图片"}</Text></If>
          <View style={{flexGrow:1}}/>
          <Text style={hint}>{"修改于 "+date(d().updatedAt)}</Text>
        </View>
        <Text style={{...title,numberOfLines:2}}>{d().name}</Text>
        <If when={confirm()===d().revision} else={
          <View style={wrap}>
            <Action text="继续编辑" label={"继续编辑《"+d().name+"》"} icon="edit" active disabled={busy()}
              press={()=>ctx.go(d().path)}/>
            <View style={{flexGrow:1}}/>
            <Action text="删除" label={"删除《"+d().name+"》"} icon="trash" danger disabled={busy()}
              press={()=>confirm.set(d().revision)}/>
          </View>}>
          <View style={inset}>
            <Text style={body}>{d().warning}</Text>
            <View style={wrap}>
              <Action text="取消" press={()=>confirm.set("")}/>
              <Action text="确认删除" danger disabled={busy()} press={()=>remove(d())}/>
            </View>
          </View>
        </If>
      </View>}
    </Each>
    <If when={visible().length>limit()}><Action text="加载更多" press={()=>limit.update(n=>n+20)}/></If>
  </View>
}
