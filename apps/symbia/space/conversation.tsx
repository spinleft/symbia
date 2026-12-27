import {cleanup, computed, signal, Text, View} from "nsh"
import {Input} from "nsh/base"
import type {Context} from "../core"
import {completedTurn, recentHistory, type ChatMode, type Turn} from "../domain/conversation"
import {usage} from "../domain/quota"
import {Icon} from "../ui"
import {NoteForm} from "./experiences"
import {Action, Picker, Source, body, hint, inset, lavender, panel, primary, row, session, title, wrap} from "./shared"

function models(state:any) {
  const local=state.demo && state.interactiveConnection
  const connections:any[]=local?[local]:state.connections||[]
  return connections.filter(c=>c.ready && (local?c.settingsVersion:!c.interactiveOnly))
    .flatMap(c=>(c.models as string[]||[]).map(model=>({
      connection:c, model, title:[model,c.name,c.host||c.provider].filter(Boolean).join(" · "),
    })))
}

// A state refresh may change grants without changing the signed-in account.
// Reset on a different recipient or privacy policy, but not a new usage total.
function scope(state:any) {
  return JSON.stringify([state?.instanceId,state?.user?.id,state?.experienceMode,state?.experienceRevision,
    state?.demo,state?.interactiveConnection?.id,models(state||{}).map(({connection:c,model})=>
      [c.id,c.provider,c.host,c.settingsVersion,model])])
}

export function Ask(props:{ctx:Context}) {
  const key=computed(()=>scope(props.ctx.state()))
  return <Each of={[key()]}>{entry=><Conversation ctx={props.ctx} initial={entry()}/>}</Each>
}

const modes:[ChatMode,string][]=[["temporary","临时会话"],["reference","参考我的经验"],["capture","自动私密保存"]]

function Conversation(props:{ctx:Context, initial:string}) {
  const {ctx,initial}=props
  const state=ctx.state(), active=session(ctx)
  const local=!!(state.demo && state.interactiveConnection)
  const options=models(state)
  const index=signal("0"), selected=()=>options[Number(index())]
  const connectionNow=computed(()=>models(ctx.state()||{})[Number(index())]?.connection)
  const demo=()=>selected()?.connection.provider==="demo" || selected()?.connection.id==="demo"
  const supported=modes.filter(([id])=>id==="temporary" || !local && (id==="reference" || state.experienceMode==="private"))
  const writable=!local && ["manual","private"].includes(state.experienceMode)
  const mode=signal<ChatMode>("temporary"), text=signal(""), turns=signal<Turn[]>([])
  const busy=signal(false), error=signal(""), editing=signal(false), shown=signal(3)
  const locked=()=>busy() || turns().length>0 || !!error()
  const canContinue=!local || !!state.experienceRevision
  const prompts=(state.items as any[]).filter(p=>p.author===state.user.id && p.title && p.title.length<=45)
    .slice(0,2).map(p=>"关于《"+p.title+"》，还有哪些不同观点？")
  const request=new AbortController()
  cleanup(()=>request.abort())
  const current=()=>active() && scope(ctx.state())===initial
  let retry:{question:string,key:string}|undefined
  function reset() {
    turns.set([])
    mode.set("temporary")
    shown.set(3)
    text.set("")
    error.set("")
    retry=undefined
  }
  async function send() {
    const question=text().trim()
    if (!current() || busy() || editing() || !question || !selected() || (!canContinue && turns().length)) return
    const {connection,model}=selected()
    const history=recentHistory(turns())
    if (retry?.question!==question) retry={question,key:crypto.randomUUID()}
    busy.set(true)
    error.set("")
    try {
      const result=await ctx.api("ask",{
        message:question,connectionId:connection.id,model,settingsVersion:connection.settingsVersion||undefined,
        experienceRevision:state.experienceRevision,history,useExperiences:mode()==="reference",temporary:mode()==="temporary",
      },{key:retry.key,signal:request.signal})
      if (!current()) return
      const turn=completedTurn(question,mode(),result,history.length)
      if (!turn) {
        error.set("未收到有效回答，请核对模型用量。")
        return
      }
      retry=undefined
      turns.update(all=>[...all,turn])
      text.set("")
    } catch(e:any) {
      if (!current()) return
      if (e?.reason==="privacy" || e?.reason==="authorization") {
        reset()
        ctx.toast(e.message)
        await ctx.refresh()
      } else error.set(e?.status ? e.message : "未能收到回答，请检查网络。重试前请留意模型用量。")
    } finally {if (current()) busy.set(false)}
  }
  return <View style={panel}>
    <View style={{...wrap,justifyContent:"space-between"}}>
      <View style={row}><Icon name="agent" size={20} color={primary}/><Text style={title}>想了解什么？</Text></View>
      <If when={locked()}>
        <Action text="新对话" icon="plus" disabled={busy()||editing()} press={reset}/>
      </If>
    </View>
    <If when={options.length} else={<Text style={hint}>{local?"自部署模型暂不可用，请检查联调配置。":"请先在「模型与助手」中添加可用的个人模型。"}</Text>}>
      <If when={!local} else={<Text style={hint}>真实模型 · 自部署 · {selected()?.model}</Text>}>
        <Picker value={index} items={options.map((o,i)=>({value:String(i),title:o.title}))}
          label="提问使用的模型" disabled={locked()} />
      </If>
      <View style={wrap}>
        <Each of={supported}>{choice=>
          <Action text={choice()[1]} icon={mode()===choice()[0]?"check":undefined}
            active={mode()===choice()[0]} disabled={locked() && mode()!==choice()[0]}
            press={()=>{if (!locked()) mode.set(choice()[0])}}/>}
        </Each>
        <If when={!local && !locked()}>
          <Action text="隐私设置" icon="lock" press={()=>ctx.go("/settings/experience")}/>
        </If>
      </View>
      <Text style={hint}>{mode()==="reference" ? "每轮允许所选模型读取最多 3 条匹配的个人经验，本次对话关闭自动保存。" :
        mode()==="capture" ? "不读取已有经验。允许自动提取亲身实践的摘要，私密保存到「我的经验」。" :
        "不读取个人经验，不自动保存摘要。"}</Text>
      <Text style={hint}>{(demo()?"演示模型在站内模拟回答，不调用外部模型。":"真实模型会收到问题和相关公开资料，可能产生费用。")+
        (canContinue?"追问最多附带最近 3 轮问答，每条最多 1200 字符。":"请先升级站点以使用临时多轮对话。")+
        "离页或点「新对话」会清空对话，已保存的经验仍保留。"}</Text>
      <If when={connectionNow()?.monthlyLimit!=null && connectionNow()?.spent!=null}>
        <Text style={hint}>本月用量（上次同步） · {usage(connectionNow())}</Text>
      </If>
      <If when={canContinue || !turns().length}>
        <View style={{...inset,borderWidth:1,borderColor:"#e5e4f4"}}>
          <Input value={text()} accessibilityLabel="向 Agent 提问" placeholder={turns().length?"继续追问…":"向 Agent 提问…"}
            multiline maxLength={4000} autoComplete="off" autoCorrect={false} readonly={busy()||editing()}
            onChange={e=>text.set(e.value)} style={{...body,height:78,fontSize:16,padding:2}}/>
          <View style={{...row,justifyContent:"space-between"}}>
            <Text style={{...hint,flex:1}}>{turns().length?"已对话 "+turns().length+" 轮":""}</Text>
            <Action text={busy()?"正在回答…":"发送"} icon="send" solid disabled={!text().trim()||busy()||editing()} press={send}/>
          </View>
        </View>
      </If>
      <If when={error()}><Text style={{...hint,color:"#973f25"}}>{error()}</Text></If>
      <If when={!locked()}>
        <View style={wrap}>
          <Each of={prompts}>{prompt=><Action text={prompt()} active press={()=>text.set(prompt())}/>}</Each>
        </View>
      </If>
      <If when={writable && turns().length>0}>
        <If when={editing()} else={
          <View style={wrap}><Action text="手动整理经验" icon="edit" disabled={busy()} press={()=>editing.set(true)}/></View>
        }>
          <Text style={hint}>仅保存你填写并确认的内容。请用自己的话记录实践结果，避免粘贴原始对话。</Text>
          <NoteForm ctx={ctx} cancel={()=>editing.set(false)} saved={()=>editing.set(false)}/>
        </If>
      </If>
      <Each of={turns().slice(-shown()).reverse()}>{(turn,i)=>
        <View style={{gap:9,paddingTop:6}}>
          <View style={{...inset,alignSelf:"flex-end",maxWidth:"92%",backgroundColor:lavender}} selectable>
            <Text style={hint}>第 {turns().length-i()} 轮 · 我</Text>
            <Text style={body}>{turn().question}</Text>
          </View>
          <Text style={{...hint,color:primary}}>{"本次回答 · "+turn().label}</Text>
          <View selectable><Text style={body}>{turn().answer}</Text></View>
          <Each of={turn().sources}>{source=>
            <Source ctx={ctx} item={source().id} text={"["+source().index+"] "+source().title}/>}
          </Each>
          <Text style={hint}>{turn().receipt+(turn().historyCount?" · 参考了前 "+turn().historyCount/2+" 轮对话":"")}</Text>
        </View>}
      </Each>
      <If when={turns().length>shown()}>
        <Action text="查看更早的对话" press={()=>shown.update(n=>n+3)}/>
      </If>
    </If>
  </View>
}
