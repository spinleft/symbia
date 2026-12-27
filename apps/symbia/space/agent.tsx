import { cleanup, computed, Image, signal, Text, View, type Signal } from "nsh"
import { Input } from "nsh/base"
import type { Context } from "../core"
import { Icon } from "../ui"
import {
  Action, Disclosure, Empty, Picker, Source, body, date, dim, enc, heading, hint, ink, inset,
  outcomes, panel, primary, readPath, row, session, submission, title, wrap,
} from "./shared"

function Ask(props:{ctx:Context}) {
  const {ctx} = props
  const state = ctx.state(), active = session(ctx)
  // The dev-only interactive model has no permission to read personal records.
  const interactive = state.demo && state.interactiveConnection
  const connections:any[] = interactive ? [interactive] : state.connections || []
  const options = connections.filter(c => c.ready && (!interactive || c.settingsVersion)).flatMap(connection =>
    (connection.models||[]).map((model:string) => ({connection,model,title:[model,connection.name,connection.host||connection.provider].filter(Boolean).join(" · ")})))
  const index = signal("0"), notes = signal(false), busy = signal(false), text = signal(""), result = signal<any>(null)
  const prompts = (state.items as any[]).filter(p => p.author===state.user.id && p.title && p.title.length<=45)
    .slice(0,2).map(p => "关于《"+p.title+"》，还有哪些不同观点？")
  const ask = submission(ctx,"ask")
  async function send() {
    if(busy() || !text().trim()) return
    const {connection,model} = options[Number(index())]
    const include = !interactive && notes()
    busy.set(true)
    result.set(null)
    try {
      const data = await ask({message:text().trim(),connectionId:connection.id,model,
        settingsVersion:connection.settingsVersion || undefined,history:[],useExperiences:include,temporary:!include})
      if(active()) result.set(data)
    } catch (e:any) { if(active()) ctx.toast(e.message) }
    finally { if(active()) busy.set(false) }
  }
  return <View style={panel}>
    <View style={row}>
      <Icon name="agent" size={20} color={primary}/>
      <Text style={title}>想了解什么？</Text>
    </View>
    <If when={options.length} else={<Text style={hint}>{interactive?"自部署模型暂不可用，请检查联调配置。":"请先在「模型与助手」中添加可用的个人模型。"}</Text>}>
      <If when={!interactive}>
        <Picker value={index} items={options.map((o,i)=>({value:String(i),title:o.title}))}
          label="提问使用的模型" disabled={busy()} changed={() => result.set(null)}/>
      </If>
      <View style={{...inset,borderWidth:1,borderColor:"#e5e4f4"}}>
        <Input value={text()} accessibilityLabel="向 Agent 提问" placeholder="向 Agent 提问…" multiline maxLength={4000}
          readonly={busy()} onChange={e=>text.set(e.value)} style={{...body,height:81,fontSize:16,padding:2}}/>
        <View style={wrap}>
          <If when={interactive} else={
            <View role="checkbox" accessibilityState={{checked:notes()}} disabled={busy()} onPress={() => {notes.update(v=>!v);result.set(null)}} style={row}>
              <View style={{width:18,height:18,borderRadius:5,borderWidth:1,borderColor:notes()?primary:dim,
                  backgroundColor:notes()?primary:"transparent"}}>
                <If when={notes()}><Icon name="check" size={16} color="#fff"/></If>
              </View>
              <Text style={hint}>参考我的经验</Text>
            </View>
          }>
            <Text style={{...hint,flexShrink:1}}>{"自部署 · "+options[Number(index())]?.model}</Text>
          </If>
          <View style={{flexGrow:1}}/>
          <Action text={busy()?"正在查找…":"发送"} icon="send" solid disabled={!text().trim()||busy()} press={send}/>
        </View>
      </View>
      <Text style={hint}>{interactive ? "发送后，模型会收到本次问题和相关公开社区资料。不会读取个人经验或历史对话，可能产生费用。"
        : (state.demo?"站内模拟回答":"所选模型将收到问题和社区资料") + (notes()?"，含最多 3 条匹配的个人经验":"") +
          (state.demo?"，不调用外部模型。":"。可能产生费用，本次不保存为经验。")}</Text>
      <View style={wrap}>
        <Each of={prompts}>{prompt =>
          <Action text={prompt()} active disabled={busy()} press={() => text.set(prompt())}/>}
        </Each>
      </View>
      <If when={result()}>
        <View selectable><Text style={body}>{result()?.answer||"暂时没有找到答案。"}</Text></View>
        <If when={notes()}><Text style={hint}>{"参考了 "+(result()?.privateCount||0)+" 条个人经验"}</Text></If>
        <Each of={result()?.sources as any[]}>{(source,i) =>
          <If when={source().id && result()?.answer?.includes("["+(i()+1)+"]")}>
            <Source ctx={ctx} item={source().id} text={"["+(i()+1)+"] "+source().title}/>
          </If>}
        </Each>
      </If>
    </If>
  </View>
}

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
    <If when={draft()}>
      <Text style={hint}>{date(draft()?.createdAt)+(draft()?.status==="pending"?" · 待确认":" · 已保存")}</Text>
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

function progress(r:any) {
  if (!r.available) return "当前站点暂未开放自动整理。"
  if(!r.enabled) return r.firstRun && r.historyCount ? "首次开启将整理已有的 "+r.historyCount+" 条资料。" : "开启后会自动整理新增或修改的资料。"
  const parts = [r.model]
  if(r.historyCount) parts.push("首次整理 "+(r.historyCount-(r.historyPending||0))+" / "+r.historyCount+" 条")
  if(r.historyFailed) parts.push(r.historyFailed+" 条未完成")
  if(r.pausedForBudget) parts.push("本月额度不足，将在下月继续。")
  else if (r.pending) parts.push(r.pending+" 条待整理")
  else if (r.lastStatus==="failed") parts.push("上次整理未完成")
  else if (r.lastStatus==="uncertain") parts.push("上次整理结果未确认，请核对模型用量。")
  return parts.filter(Boolean).join(" · ")
}
export function Agent(props:{ctx:Context}) {
  const {ctx} = props
  const rule = signal<any>(null), problem = signal(""), active = session(ctx)
  let timer:number|undefined
  cleanup(() => clearTimeout(timer))
  async function status() {
    problem.set("")
    try {
      const data = await ctx.api("/home/knowledge-rule")
      if (!active()) return
      rule.set(data)
      if(data.enabled&&data.pending&&!data.pausedForBudget) timer=setTimeout(status,5000)
    } catch(e:any) { if(active()) problem.set(e.message) }
  }
  status()
  return <View style={{gap:17}}>
    <View style={{...row,justifyContent:"space-between"}}>
      <Text style={heading}>我的 Agent</Text>
      <Action text="模型与助手" icon="settings" press={()=>ctx.go("/settings/agent")}/>
    </View>
    <Ask ctx={ctx}/>
    <View style={panel}>
      <View style={wrap}>
        <Icon name="books" size={20} color={primary}/>
        <Text style={title}>自动整理我的知识</Text>
        <Text style={{...hint,color:primary}}>{!rule()?"":rule().enabled?rule().pausedForBudget?"额度不足":
          rule().pending?"整理中":"已授权":rule().connectionId?"需重新授权":"未开启"}</Text>
      </View>
      <Text style={hint}>从帖子、收藏和个人经验中提取命题，合并相同观点，更新支持和反驳的依据。</Text>
      <If when={rule()}><Text style={body}>{progress(rule())}</Text></If>
      <If when={problem()}><Empty message={problem()} action="重试" press={status}/></If>
      <View style={wrap}>
        <Action text="管理授权" active press={()=>ctx.go("/settings/agent")}/>
        <Action text="查看我的知识" press={()=>ctx.go("/me/knowledge")}/>
      </View>
    </View>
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
    kind:kinds[d.action],origin:"个人自动化",public:d.action==="post",article:d.action==="post",payload:{links:d.links||[]}})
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
    r.title,r.body,p.conditions && "条件 · "+p.conditions,p.outcome && "结果 · "+(outcomes[p.outcome]||p.outcome),
    ...(p.questions||[]).map((q:string)=>"问题 · "+q),
    ...(p.links||[]).map((l:any)=>(l.purpose==="evidence"?"依据":"关联阅读")+" · "+l.target+" · 版本 "+l.version+" "+(l.note||"")),
  ].filter(Boolean).join("\n\n")
}

function Draft(props:{
  ctx:Context,draft:any,busy:Signal<boolean>,finish:(d:any,approve:boolean)=>void,defer:(slot:string)=>void
}) {
  const {ctx,draft:d,busy,finish,defer} = props
  const choice = signal(""), loaded = signal(0), failed = signal(false)
  const blocked = !d.proposal && ctx.state().experienceMode==="off"
  const images:any[] = d.images||[]
  const decide = (action:string) => { loaded.set(0); failed.set(false); choice.set(action) }
  return <Disclosure title={d.title} meta={[d.kind,d.origin,"版本 "+d.revision,d.editing&&"有未提交的修改"].filter(Boolean).join(" · ")}>
    <If when={!choice()}>
      <Text style={body}>{d.body}</Text>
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
          <Each of={images}>{(image,i)=>
            <View style={{gap:6}}>
              <Image src={ctx.url("/api/v1/draft-images/"+enc(image().id))} style={{width:"100%",height:180,objectFit:"contain"}}
                onLoad={()=>loaded.update(n=>n+1)} onError={()=>failed.set(true)}/>
              <Text style={hint}>{[i()===0&&!d.body.endsWith("[symbia-cover]: attachment:0")?"封面":"图片 "+(i()+1),image().caption].filter(Boolean).join(" · ")}</Text>
            </View>}
          </Each>
          <If when={failed()}><Text style={hint}>图片加载失败，请重新打开并核对后再发布。</Text></If>
          <If when={d.public}><Text style={hint}>公开内容可被搜索和社区 AI 引用。请先移除敏感信息。</Text></If>
        </If>
        <View style={wrap}>
          <Action text="取消" disabled={busy()} press={()=>decide("")}/>
          <Action text={choice()==="ignore"?"确认忽略":d.public?"确认公开发布":"确认保存经验"} solid
            disabled={busy() || (choice()==="approve"&&(loaded()<images.length||failed()))} press={()=>finish(d,choice()==="approve")}/>
        </View>
      </View>
    </If>
  </Disclosure>
}

export function Pending(props:{ctx:Context,count:Signal<number>}) {
  const {ctx,count} = props
  const active = session(ctx), rows = signal<any[]>([]), later = signal<string[]>([]), busy = signal(false)
  const ready = signal(false), problem = signal("")
  const visible = computed(()=>rows().filter(d => !later().includes(d.slot)))
  async function run(fn:()=>Promise<void>) {
    if (busy()) return
    busy.set(true); problem.set("")
    try { await fn(); if(active()) count.set(visible().length) }
    catch(e:any) { if(active()) problem.set(e.message) }
    finally { if(active()) busy.set(false) }
  }
  function load() {
    return run(async()=>{
      const [p,d] = await Promise.all([ctx.api("proposals"),ctx.api("automations")])
      if(!active())return
      rows.set(pendingRows(p.proposals,d.drafts)); ready.set(true)
    })
  }
  function defer(slot:string) {
    return run(async()=>{
      await ctx.api("/home/review-later",{slot})
      if(active()) later.update(old=>slot?[...old,slot]:[])
    })
  }
  function finish(d:any,approve:boolean) {
    return run(async()=>{
      const change = reviewDecision(d,approve)
      const result = await ctx.api((d.proposal?"proposals/":"drafts/")+enc(d.id)+"/review",change)
      if (!active()) return
      rows.update(old=>old.filter(r=>r.slot!==d.slot))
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
    <If when={ready()&&!visible().length}><Empty message="暂无待确认的草稿"/></If>
    <Each of={visible()}>{d => <Draft ctx={ctx} draft={d()} busy={busy} finish={finish} defer={defer}/>}</Each>
    <If when={later().length>0}>
      <Action text={"恢复稍后处理的草稿（"+later().length+"）"} disabled={busy()} press={()=>defer("")}/>
    </If>
  </View>
}
