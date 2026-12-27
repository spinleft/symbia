import {cleanup, computed, Scroll, signal, Text, View, type InputRef, type ScrollRef} from 'nsh'
import {Input, type RichEditorSession, type RichNodeJSON} from 'nsh/base'
import type {Context} from '../core'
import {Icon} from '../ui'
import {Action, body, hint, ink, inset, Picker, primary, row, session, title, wrap} from '../space/shared'
import {ToolButton} from './toolbar'
import type {Collected} from './storage-data'
import {intent, modelChoices, writerContext, writerPayload} from './agent-prompt'
import {observeTargets, writingTarget, type Intent, type Target} from './agent-edits'

export type PanelProps={
  ctx:Context,editor:RichEditorSession,title:()=>string,items:()=>Collected[],setItems:(items:Collected[])=>void,
  notify:(message:string)=>void,close:()=>void,focus:()=>void,disabled:()=>boolean,
  validate?:(doc:RichNodeJSON)=>void,exclude?:string,
}

type Group={target?:Target,context:ReturnType<typeof writerContext>,versions:number}
type Suggestion={group:Group,version:number,answer:string,source:string,instruction:string}

function modelScope(state:any) {
  return JSON.stringify([state.instanceId,state.user?.id,state.demo,state.interactiveConnection?.id,
    modelChoices(state).map(({connection:c,model})=>[c.id,c.host,c.provider,c.settingsVersion,model])])
}

export function AgentPanel(p:PanelProps) {
  const scope=computed(()=>modelScope(p.ctx.state()))
  return <View style={{flex:1,minHeight:0,paddingHorizontal:14,paddingBottom:10}}>
    <View style={{...row,minHeight:48}}>
      <Icon name="agent" size={20} color={primary}/>
      <Text style={{...title,flex:1}}>写作 Agent</Text>
      <ToolButton label="收起 Agent" icon="close" press={p.close}/>
    </View>
    <Each of={[scope()]}>{key=><Writer p={p} scope={key()}/>}</Each>
  </View>
}

function Writer(props:{p:PanelProps,scope:string}) {
  const {p,scope}=props,{ctx,editor}=p,state=ctx.state()
  const active=session(ctx),current=()=>active()&&scope===modelScope(ctx.state())
  const local=state.demo && state.interactiveConnection,demo=state.demo&&!local
  const choices=modelChoices(state)
  if(!choices.length) return <View style={inset}>
    <Text style={body}>{local?'自部署模型暂不可用，请检查联调配置。':'请先在「模型与助手」中添加可用的个人模型。'}</Text>
    <If when={!local}><Action icon="settings" text="管理个人模型" press={()=>ctx.go('/settings/agent')}/></If>
  </View>

  const turns=signal<Suggestion[]>([]),follow=signal<Suggestion|null>(null),adopted=signal<Suggestion[]>([])
  const index=signal('0'),mode=signal('write'),text=signal(''),busy=signal(false),feedback=signal('')
  const disclosure=signal(false),revision=signal(editor.revision)
  const sourceKey=()=>String(revision())+'\n'+p.title()
  const selection=computed(()=>{
    revision()
    const s=editor.selection
    return s.type==='all' || s.type==='text'&&s.anchor!==s.head
  })
  const draft=computed(()=>{revision();return !editor.isEmpty})
  const prompts=()=>selection()?['表达更自然','精简文字','分点写']:draft()?['润色全文','精简文字','续写一段']:['列出提纲','写一段开头']
  const request=new AbortController(),targets=observeTargets(editor)
  const disabled=()=>busy()||p.disabled()
  const selected=()=>choices[Number(index())]
  const material=()=>previous()?'上一版建议':selection()?'选中文字':draft()?'正文上下文':p.title()?'帖子标题':'写作指令'
  let input:InputRef,log:ScrollRef
  let retry:{data:string,key:string}|undefined,manual=false
  const followAt=signal('')
  const previous=()=>followAt()===sourceKey()?follow():null

  function change(value:string) {
    text.set(value)
    if(!value.trim()) manual=false
    if(!manual || !draft()) mode.set(draft()?intent(value):'write')
  }
  function revise(turn:Suggestion|null) {
    follow.set(turn)
    followAt.set(sourceKey())
    feedback.set('')
    input?.focus()
  }
  const off=editor.on('revision',()=>{
    if(editor.revision===revision()) return
    revision.set(editor.revision)
    follow.set(null)
    manual=false
    change(text())
  })
  cleanup(()=>{request.abort();off();targets.dispose()})

  async function send() {
    const instruction=text().trim()
    if(!current()||disabled()||!instruction||!selected()) return
    const before=previous(),base=sourceKey()
    let group=before?.group
    try {
      if(!group) {
        const target=writingTarget(editor,selection()?'polish':mode() as Intent)
        const context=writerContext({mode:target.mode,title:p.title(),text:target.text,selected:target.selected?target.text:''})
        group={target,context,versions:0}
        targets.add(target)
      }
      const payload=writerPayload(group.context,instruction,before?.answer,selected())
      const data=JSON.stringify(payload)
      if(retry?.data!==data) retry={data,key:crypto.randomUUID()}
      busy.set(true)
      feedback.set('')
      const result=await ctx.api('ask',payload,{key:retry.key,signal:request.signal})
      if(!current()) return
      const answer=result.answer?.trim()
      if(!answer) throw new Error('没有收到建议，请换个说法再试。')
      retry=undefined
      const origin=result.mode==='demo'?'演示模型':result.mode==='live'?'真实模型':'模型来源未确认'
      const source=[origin,result.model].filter(Boolean).join(' · ')
      const turn={group,source,instruction,answer,version:++group.versions}
      turns.update(list=>[...list,turn])
      change('')
      if(base===sourceKey()){follow.set(turn);followAt.set(base)}
    } catch(error:any) {
      if(!current()) return
      if(!before&&group?.target) targets.remove(group.target)
      feedback.set(error.message||'写作请求失败，请检查模型和可用额度。')
    } finally {if(current()) busy.set(false)}
  }
  function accept(turn:Suggestion) {
    const {group}=turn
    if(disabled()||!group.target||!current()) return
    try {
      group.target.apply(turn.answer,p.validate)
      targets.remove(group.target)
      group.target=undefined
      adopted.update(list=>[...list,turn])
      follow.set(null)
      feedback.set('')
      p.focus()
    } catch(error:any) {feedback.set(error.message)}
  }

  return <View style={{flex:1,minHeight:0,gap:6}}>
    <Scroll ref={r=>log=r} style={{flex:1,minHeight:0}}>
      <View style={{gap:13,paddingVertical:6}} onLayout={()=>{if(turns().length||busy())log?.scrollToEnd({animated:false})}}>
      <If when={!turns().length&&!busy()}>
        <View style={{...inset,padding:13}}>
          <Text style={title}>{selection()?'这段想怎么改？':draft()?'一起改改这篇帖子':'今天想写点什么？'}</Text>
          <Text style={hint}>{selection()?'只修改选中的文字，其他内容保持原样。':'告诉我你的想法，或在正文里选中一段让我润色。'}</Text>
          <View style={{...wrap,gap:3}}>
            <Each of={prompts()}>{label=>
              <Action text={label()} press={()=>{manual=false;change(label());input?.focus()}}/>}
            </Each>
          </View>
        </View>
      </If>
      <Each of={turns()}>{turn=>
        <View style={{gap:7}}>
          <Text style={{...body,alignSelf:'flex-end',padding:10,backgroundColor:'#ebe6ff',borderRadius:14}}>{turn().instruction}</Text>
          <View style={row}>
            <Icon name="agent" size={17} color={primary}/>
            <Text style={{...hint,flex:1}}>第 {turn().version} 版 · {turn().source}</Text>
          </View>
          <Text style={body}>{turn().answer}</Text>
          <If when={!adopted().some(t=>t.group===turn().group)} else={
            <If when={adopted().includes(turn())}><Text style={{...hint,color:primary}}>已采用</Text></If>}>
            <View style={wrap}>
              <Action text="继续修改" disabled={disabled()} press={()=>revise(turn())}/>
              <Action text={turn().group.context.replace?'替换'+turn().group.context.label:'插入光标处'}
                icon="check" active disabled={disabled()} press={()=>accept(turn())}/>
            </View>
          </If>
        </View>}
      </Each>
      <If when={busy()}><Text style={hint}>正在起草…</Text></If>
      <If when={disclosure()}>
        <Text style={hint}>手动发送时，模型会收到指令、选中文字或标题和正文上下文，以及相关公开社区资料。继续修改时使用上一版建议。不发送图片、收集箱或个人经验。</Text>
      </If>
      </View>
    </Scroll>
    <If when={choices.length>1}>
      <Picker value={index} label="写作模型" disabled={disabled()} items={choices.map((c,i)=>({value:String(i),title:c.title}))}/>
    </If>
    <If when={feedback()}><Text style={{...hint,color:'#ac2836'}}>{feedback()}</Text></If>
    <View style={{...inset,padding:7,gap:2}} captureKeys={['mod+enter']} onKeyDown={e=>{
      if(!e.isComposing&&e.key==='Enter'&&(e.modifiers.control||e.modifiers.platform)) void send()
    }}>
      <Input autoFocus ref={ref=>input=ref} value={text()} onChange={e=>change(e.value)} maxLength={1000} multiline
        readonly={disabled()} accessibilityLabel="写作指令"
        placeholder={previous()?'还想怎么调整？':selection()?'告诉我怎么修改这段文字…':'输入写作或修改要求…'}
        style={{height:52,color:ink,fontSize:15,padding:7}}/>
      <View style={{...row,justifyContent:'space-between'}}>
        <If when={previous()||selection()} else={
          <Picker label="写入位置" value={mode} disabled={disabled()||!draft()} changed={()=>{manual=true}}
            items={[{value:'write',title:'插入光标处'},{value:'polish',title:'修改全文'}]}/>}>
          <View style={{...row,flex:1,paddingLeft:5}}>
            <Text style={{...hint,flexShrink:1}}>{previous()?'继续修改第 '+previous()!.version+' 版':'修改选中文字'}</Text>
            <If when={previous()}><ToolButton label="使用当前正文" icon="close" disabled={disabled()} press={()=>revise(null)}/></If>
          </View>
        </If>
        <Action text="发送" solid icon="send" disabled={disabled()||!text().trim()} press={send}/>
      </View>
    </View>
    <If when={!demo} else={<Text style={hint}>联调站使用演示模型，不调用外部服务。</Text>}>
      <View role="button" onPress={()=>disclosure.update(x=>!x)} accessibilityLabel="模型使用说明" style={row}>
        <Text style={{...hint,flex:1,numberOfLines:2}}>{local?'自部署 · '+selected().model+' · 发送'+material():'个人模型 · '+selected().model+' · 可能产生费用'}</Text>
        <Icon name={disclosure()?'up':'down'} size={14} color={primary}/>
      </View>
    </If>
  </View>
}
