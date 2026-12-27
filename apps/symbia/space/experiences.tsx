import { cleanup, signal, Text, View, type Signal } from "nsh"
import { Input } from "nsh/base"
import type { Context } from "../core"
import { Icon } from "../ui"
import {
  Action, Disclosure, Empty, Picker, Search, Source, body, date, dim, enc, hint, inset, outcomes,
  panel, person, primary, row, session, submission, title, words, wrap,
} from "./shared"

const writable = (ctx:Context) => ["manual","private"].includes(ctx.state().experienceMode)
const fields = [["conditions","实践条件"],["expected","预期结果"],["control","对照方法"]]
const status:Record<string,string> = {planned:"计划中",in_progress:"进行中",cancelled:"已终止"}
const outcomesList = ["unverified","success","partial","failure"].map(value => ({value,title:outcomes[value]}))

function Field(props:{label:string,value:Signal<string>,limit?:number,height?:number,placeholder?:string}) {
  const {label,value,limit=500,height=70,placeholder} = props
  return <View style={{gap:5}}>
    <Text style={{...body,fontWeight:550}}>{label}</Text>
    <Input accessibilityLabel={label} value={value()} maxLength={limit} onChange={e=>value.set(e.value)}
      multiline={height>48} placeholder={placeholder || label} style={{...body,height,backgroundColor:"#f7f7fe",
        borderRadius:13,borderWidth:1,borderColor:"#e6e4ef",padding:10}} focusStyle={{borderColor:primary}}/>
  </View>
}

type EditProps = {ctx:Context,record?:any,cancel:()=>void,saved:()=>void}
export function NoteForm(props:EditProps) {
  const {ctx,record,cancel,saved} = props
  const name = signal<string>(record?.title || ""), summary = signal<string>(record?.summary||"")
  const conditions = signal<string>(record?.conditions||""), outcome = signal<string>(record?.outcome||"unverified")
  const create = submission(ctx,"experiences",true), active = session(ctx), busy = signal(false)
  async function save() {
    if (busy()||!name().trim()||!summary().trim()||!writable(ctx)) return
    busy.set(true)
    const data = {experienceRevision:ctx.state().experienceRevision,title:name().trim(),summary:summary().trim(),conditions:conditions().trim(),outcome:outcome()}
    try {
      const result = record ? await ctx.api("experiences/"+enc(record.id)+"/edit",
        {...data,details:record.details||{}},{revision:record.revision}) : await create({...data,space:"personal"})
      if(!active())return
      ctx.toast(record?"已更新经验":result.duplicate?"这条经验已保存过":"已保存到我的经验")
      saved()
    } catch(e:any) {
      if(!active())return
      ctx.toast(e.message)
      if(e.reason==="privacy") await ctx.refresh()
    }
    finally { if(active()) busy.set(false) }
  }
  return <View style={panel}>
    <Field label="标题" value={name} height={46} limit={140} placeholder="这次尝试了什么？"/>
    <Field label="记录或实际观察" value={summary} height={112} limit={2000}
        placeholder="写下做法和观察到的变化。计划或猜测请保留为「尚未验证」。"/>
    <Field label="条件（可选）" value={conditions} placeholder="例如，室温 22 ℃，同一台设备"/>
    <View style={row}>
      <Text style={body}>结果</Text>
      <Picker items={outcomesList} value={outcome} label="结果"/>
    </View>
    <Text style={hint}>{writable(ctx)?"已授权读取的助手可查阅此经验。若已授权自动整理，相关内容会发送给所选个人模型。":"保存已暂停。你可以复制以上内容或取消编辑。"}</Text>
    <View style={wrap}>
      <Action text="取消" press={cancel} disabled={busy()}/>
      <Action text={record?"保存修改":"保存经验"} solid press={save} disabled={!writable(ctx)||busy()||!name().trim()||!summary().trim()}/>
    </View>
  </View>
}

type RecordProps = {ctx:Context,record:any,reload:()=>void}
function Steps(props:{steps:any[]}) {
  const {steps} = props
  return <Each of={steps}>{(step,i) =>
    <View style={inset}>
      <Text style={body}>{(i()+1)+". "+step().action}</Text>
      <If when={step().observation}><Text style={hint}>{step().observation}</Text></If>
    </View>}
  </Each>
}
function Note(props:RecordProps) {
  const {ctx,record:n,reload} = props
  const details = n.details||{}, active = session(ctx), mode = signal(""), busy = signal(false)
  const editable = n.space==="personal" && Number.isInteger(n.revision) && n.revision>0
  const labels = [
    ["问题",details.problem],["适用条件",n.conditions],
    ["推测",details.hypotheses?.map((h:any)=>(h.origin==="agent"?"助手推测 · ":"")+h.text).join("\n")],
    ["局限",details.limitations?.join("\n")],
  ].filter(pair=>pair[1])
  async function remove() {
    if (busy()||mode()!=="delete"||!editable) return
    busy.set(true)
    try {
      await ctx.api("experiences/"+enc(n.id),undefined,{method:"DELETE",revision:n.revision})
      if (active()) {ctx.toast("已删除经验");reload()}
    } catch(e:any) { if(active()) ctx.toast(e.message) }
    finally {if(active())busy.set(false)}
  }
  return <Disclosure title={n.title} description={n.summary}
        meta={[date(n.createdAt),outcomes[n.outcome]].filter(Boolean).join(" · ")}>
    <Each of={labels}>{field =>
      <View style={inset}>
        <Text style={{...hint,color:primary}}>{field()[0]}</Text>
        <Text style={body}>{field()[1]}</Text>
      </View>}
    </Each>
    <Steps steps={details.steps||[]}/>
    <If when={editable&&!mode()}>
      <View style={wrap}>
        <If when={writable(ctx)}><Action text="编辑" icon="edit" press={()=>mode.set("edit")}/></If>
        <Action text="删除" danger press={()=>mode.set("delete")}/>
      </View>
    </If>
    <If when={mode()==="edit"}><NoteForm ctx={ctx} record={n} saved={reload} cancel={()=>mode.set("")}/></If>
    <If when={mode()==="delete"}>
      <Text style={body}>删除这条经验后将无法恢复，引用它的知识依据也会失效。</Text>
      <View style={row}>
        <Action text="取消" disabled={busy()} press={()=>mode.set("")}/>
        <Action text="确认删除" danger disabled={busy()} press={remove}/>
      </View>
    </If>
  </Disclosure>
}

function AttemptForm(props:EditProps) {
  const {ctx,record:n,cancel,saved} = props
  const active = session(ctx), busy = signal(false)
  const values = fields.map(([key])=>signal<string>(n[key]||""))
  const step = (s:any) => ({action:signal<string>(s.action||""),observation:signal<string>(s.observation||"")})
  const steps = signal((n.steps as any[]||[]).map(step))
  const outcome = signal<string>(n.status==="recorded"?n.outcome:"in_progress")
  const submit = submission(ctx,n.id?"attempts/"+enc(n.id)+"/record":"attempts")
  async function save() {
    if (busy()||!writable(ctx)) return
    if (steps().some(s=>!s.action().trim())) return ctx.toast("请填写每一步的操作")
    const data:any = n.id ? {expectedRevision:n.revision} : {itemId:n.itemId,usedVersion:n.usedVersion}
    fields.forEach(([key],i)=>data[key]=values[i]().trim())
    data.steps=steps().map(s=>({action:s.action().trim(),observation:s.observation().trim()}))
    if (n.id) {
      data.status=outcome()==="in_progress"?"in_progress":"recorded"
      if(data.status==="recorded") data.outcome=outcome()
    }
    busy.set(true)
    try {
      await submit(data)
      if (active()) {ctx.toast(n.id?"实践记录已更新":"实践计划已保存");saved()}
    } catch(e:any) { if(active()) ctx.toast(e.message) }
    finally { if(active())busy.set(false) }
  }
  return <View style={panel}>
    <Text style={title}>{n.title}</Text>
    <Each of={fields}>{(field,i)=><Field label={field()[1]} value={values[i()]}/>}</Each>
    <Each of={steps()}>{(s,i)=>
      <View style={{gap:7}}>
        <Field label={"第 "+(i()+1)+" 步操作"} value={s().action} placeholder="你做了什么？"/>
        <Field label="观察" value={s().observation} placeholder="有什么变化？"/>
        <Action text="移除这一步" press={()=>steps.update(old=>old.filter(v=>v!==s()))}/>
      </View>}
    </Each>
    <If when={steps().length<8}><Action text="添加步骤" icon="plus" press={()=>steps.update(old=>[...old,step({})])}/></If>
    <If when={n.id}>
      <View style={row}>
        <Text style={body}>进度与结果</Text>
        <Picker label="进度与结果" value={outcome} items={n.status==="recorded"?outcomesList:
          [{value:"in_progress",title:"进行中"},...outcomesList]}/>
      </View>
      <If when={n.status!=="recorded"}><Text style={hint}>选定结果后，记录将标为已完成，之后仍可修订结果。</Text></If>
    </If>
    <View style={row}>
      <Action text="取消" disabled={busy()} press={cancel}/>
      <Action text={n.id?"保存进度":"保存计划"} solid disabled={busy()} press={save}/>
    </View>
  </View>
}

function Attempt(props:RecordProps) {
  const {ctx,record:n,reload} = props
  const active = session(ctx), mode = signal(""), busy = signal(false), path="attempts/"+enc(n.id)
  const progress = status[n.status]||"已完成 · "+outcomes[n.outcome]
  const change = submission(ctx,path+"/record")
  async function apply() {
    if(busy())return
    busy.set(true)
    try {
      if(mode()==="delete") await ctx.api(path,undefined,{method:"DELETE"})
      else if(mode()==="cancel") await change({expectedRevision:n.revision,status:"cancelled"})
      else await ctx.api(path+"/tracking",{enabled:!n.tracking})
      if(active())reload()
    } catch(e:any) {if(active())ctx.toast(e.message)}
    finally {if(active())busy.set(false)}
  }
  return <Disclosure title={n.title||"原帖已撤回"} meta={[progress,n.tracking&&"跟踪中",date(n.updatedAt)].filter(Boolean).join(" · ")}>
    <If when={mode()==="edit"} else={<View style={{gap:7}}>
      <If when={n.currentVersion} else={<Text style={hint}>原帖已不可用，个人记录仍保留。</Text>}>
        <Source ctx={ctx} item={n.itemId} text={"查看原帖 · 参考第 "+n.usedVersion+" 版，当前为第 "+n.currentVersion+" 版"}/>
      </If>
      <Each of={fields.filter(([key])=>n[key])}>{pair => <Text style={body}>{pair()[1]+" · "+n[pair()[0]]}</Text>}</Each>
      <Steps steps={n.steps||[]}/>
      <If when={!mode()}>
        <View style={wrap}>
          <If when={n.status!=="cancelled"}>
            <If when={writable(ctx)}>
              <Action text="更新记录" icon="edit" disabled={busy()} press={()=>mode.set("edit")}/>
              <If when={n.status!=="recorded"}>
                <Action text="终止实践" disabled={busy()} press={()=>mode.set("cancel")}/>
              </If>
            </If>
            <If when={n.tracking || (writable(ctx)&&n.currentVersion)}>
              <Action text={n.tracking?"停止跟踪":"跟踪更新"} disabled={busy()} press={apply}/>
            </If>
          </If>
          <Action text="删除" danger disabled={busy()} press={()=>mode.set("delete")}/>
        </View>
      </If>
      <If when={mode()==="delete"||mode()==="cancel"}>
        <Text style={body}>{mode()==="delete"?"这条记录和所有步骤将永久删除。":"终止后保留记录，不能再修改或跟踪。"}</Text>
        <View style={row}>
          <Action text="取消" disabled={busy()} press={()=>mode.set("")}/>
          <Action text={mode()==="delete"?"确认删除":"确认终止实践"} danger disabled={busy()} press={apply}/>
        </View>
      </If>
    </View>}>
      <AttemptForm ctx={ctx} record={n} cancel={()=>mode.set("")} saved={reload}/>
    </If>
  </Disclosure>
}

function Alerts(props:{ctx:Context}) {
  const {ctx} = props
  const rows = signal<any[]>([]), busy = signal(false), active = session(ctx), cursor = signal("")
  const reasons:Record<string,string> = {revision:"原帖有修订",feedback:"收到新反馈",practice:"新增实践",withdrawal:"有内容已撤回",review:"需要复查"}
  async function run(entry?:any) {
    if(busy())return
    busy.set(true)
    try {
      if (entry) {
        await ctx.api("attempts/"+enc(entry.attemptId)+"/tracking",{seenThrough:entry.cursor})
        if(active())rows.update(all=>all.filter(a=>a!==entry))
      } else {
        const data = await ctx.api("attempts/alerts"+(cursor()?"?after="+enc(cursor()):""))
        if (!active()) return
        rows.update(all=>all.concat(data.alerts)); cursor.set(data.nextAfter||"")
      }
    } catch(e:any){if(active())ctx.toast(e.message)}
    finally {if(active())busy.set(false)}
  }
  run()
  return <View style={{gap:7}}>
    <Each of={rows()}>{a=>
      <View style={inset}>
        <If when={a().currentVersion} else={<Text style={body}>原帖已撤回</Text>}>
          <Source ctx={ctx} item={a().itemId} text={a().title}/>
        </If>
        <Text style={hint}>{a().reasons.map((key:string)=>reasons[key]).filter(Boolean).join(" · ")}</Text>
        <Action text="标为已读" disabled={busy()} press={()=>run(a())}/>
      </View>}
    </Each>
    <If when={cursor()}><Action text="更多更新" disabled={busy()} press={()=>run()}/></If>
  </View>
}

function NewAttempt(props:EditProps) {
  const {ctx,cancel,saved} = props
  const query = signal(""), post = signal<any>(null)
  const matches = () => (ctx.state().items as any[]).filter(p =>
    p.version && words(query(),[p.title,person(ctx,p.author).name])).slice(0,6)
  return <If when={post()} else={<View style={inset}>
    <Text style={title}>选择要尝试的帖子</Text>
    <View style={row}><Search label="搜索最近的帖子或作者" query={query}/><Action text="取消" press={cancel}/></View>
    <Each of={matches()}>{p => <Action text={p().title} press={()=>post.set(p())}/>}</Each>
    <If when={!matches().length}><Text style={hint}>没有找到匹配的帖子。</Text></If>
  </View>}>
    <AttemptForm ctx={ctx} record={{itemId:post().id,title:post().title,usedVersion:post().version,status:"planned"}}
      saved={saved} cancel={cancel}/>
  </If>
}

export function Experiences(props:{ctx:Context,attempts?:boolean}) {
  const {ctx,attempts=false} = props
  const query = signal(""), rows = signal<any[]>([]), active = session(ctx), creating = signal(false)
  const busy = signal(false), error = signal(""), offset = signal<number|null>(0), key=attempts?"attempts":"experiences"
  const label = attempts?"实践记录":"经验"
  let pending:AbortController|undefined,timer:number|undefined
  cleanup(()=>{pending?.abort();clearTimeout(timer)})
  async function load() {
    if(!active()||offset()==null) return
    const current = pending = new AbortController()
    busy.set(true); error.set("")
    const req:any = {offset:offset()}
    if (!attempts) req.space="personal"
    if (attempts||query().trim()) req.query=query().trim()
    try {
      const data = await ctx.api(key+"/search",req,{signal:current.signal})
      if(!active()||current.signal.aborted)return
      rows.update(old=>old.concat(data[key].filter((n:any)=>!old.some(i=>i.id===n.id))))
      offset.set(data.nextOffset??null)
    } catch(e:any){ if(active()&&!current.signal.aborted) error.set(e.message) }
    finally {if(active()&&!current.signal.aborted) busy.set(false)}
  }
  function reset(delay=0) {
    clearTimeout(timer);pending?.abort();offset.set(0);rows.set([]);error.set("");busy.set(true)
    if(delay)timer=setTimeout(load,delay)
    else load()
  }
  function saved() {creating.set(false);query.set("");reset()}
  load()
  return <View style={{gap:14}}>
    <If when={attempts}>
      <Text style={hint}>跟着帖子做一次尝试，分步记录过程与结果。实践记录不会公开为评论。</Text>
      <If when={ctx.state().hasAttemptAlerts && writable(ctx)}>
        <Disclosure title="查看跟踪更新"><Alerts ctx={ctx}/></Disclosure>
      </If>
    </If>
    <View style={row}>
      <Search label={attempts?"搜索记录、步骤或原帖标题":"搜索我的经验"} query={query} onSearch={()=>reset(250)}/>
      <View style={{flexGrow:1}}/>
      <If when={!attempts&&ctx.width()>700}>
        <Icon name="lock" color={dim} size={15}/><Text style={hint}>不对社区公开</Text>
      </If>
      <If when={writable(ctx)} else={<Action text="已暂停保存 · 设置" press={()=>ctx.go("/settings/experience")}/>}>
        <If when={!creating()}>
          <Action text={attempts?"新增记录":"新增经验"} icon="plus" active press={()=>creating.set(true)}/>
        </If>
      </If>
    </View>
    <If when={creating()}>
      <If when={attempts} else={<NoteForm ctx={ctx} cancel={()=>creating.set(false)} saved={saved}/>}>
        <NewAttempt ctx={ctx} cancel={()=>creating.set(false)} saved={saved}/>
      </If>
    </If>
    <If when={!attempts}>
      <Disclosure title="实践记录" icon="experiment" meta={ctx.state().hasAttemptAlerts?"有更新":undefined}>
        <Experiences ctx={ctx} attempts/>
      </Disclosure>
    </If>
    <Each of={rows()}>{record=>
      <If when={attempts} else={<Note ctx={ctx} record={record()} reload={()=>reset()}/>}>
        <Attempt ctx={ctx} record={record()} reload={()=>reset()}/>
      </If>}
    </Each>
    <If when={error()}><Empty message={error()} action="重试" press={load}/></If>
    <If when={!error()&&!busy()}>
      <If when={!rows().length}><Empty message={(query()?"没有找到匹配的":"还没有保存的")+label}/></If>
      <If when={offset()!=null}><Action text="加载更多" press={load}/></If>
    </If>
  </View>
}
