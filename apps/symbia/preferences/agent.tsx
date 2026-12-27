import {computed, effect, resource, signal, Text, View} from 'nsh'
import type {Context} from '../core'
import {knowledgeReport} from '../domain/knowledge-status'
import {usage} from '../domain/quota'
import {Icon} from '../ui'
import {Action, Picker, hint, ink, panel, primary, row, session, title, wrap} from '../space/shared'
import {Choice, Confirm, actions, note, warning} from './forms'
import {Connections} from './models'
import {Access} from './access'
import {Projects} from './projects'

export type Model = {connection:any, model:string, title:string, value:string, demo:boolean, reserve:number}
export function availableModels(state:any,forKnowledge=true):Model[] {
  const choices:Model[]=[]
  for (const connection of state.connections||[]) {
    if (!connection.ready || !connection.id || connection.interactiveOnly || connection.id==='local-interactive' ||
        connection.provider==='local-interactive' ||
        connection.id===state.interactiveConnection?.id) continue
    const demo=connection.id==='demo'
    if (demo!==!!state.demo || demo!==(connection.provider==='demo')) continue
    const reserve=connection.reservation ?? state.modelProviders?.find((p:any)=>p.id===connection.provider)?.maxCost ?? 0
    if (forKnowledge && !demo && connection.monthlyLimit!=='unlimited') {
      const remaining=connection.monthlyLimit-(connection.spent||0)
      if (connection.monthlyLimit==null || !Number.isFinite(remaining) ||
          remaining<=0 || Number(remaining.toFixed(8))<reserve) continue
    }
    for (const model of connection.models||[]) {
      choices.push({connection,model,demo,reserve,value:String(choices.length),
        title:[demo?'演示模型':'真实模型',model,connection.name,!demo && (connection.host||connection.provider)].filter(Boolean).join(' · ')})
    }
  }
  return choices
}

function cost(option:Model) {
  const c=option.connection, unit=c.unit==='tokens'?' Token':' 美元'
  return ['本月已用 '+usage(c),
    option.reserve?'单次预留 '+option.reserve+unit:''].filter(Boolean).join(' · ')
}

function Knowledge(props:{ctx:Context}) {
  const {ctx}=props
  const active=session(ctx),owner=ctx.state().user.id
  const selected=signal('0'),accepted=signal(''),busy=signal(false)
  const list=computed(()=>availableModels(ctx.state())),model=()=>list()[Number(selected())]
  function checked(data:any) {
    if (data?.owner!==owner || typeof data.enabled!=='boolean' || typeof data.available!=='boolean' ||
        typeof data.firstRun!=='boolean' || !Number.isSafeInteger(data.historyCount) || data.historyCount<0 ||
        (data.enabled || data.connectionId) && !data.ruleRevision) {
      throw new Error('无法确认当前账号的整理状态，请重新读取。')
    }
    return data
  }
  const rule=resource<any>(async({signal})=>checked(await ctx.api('/home/knowledge-rule',undefined,{signal})))
  const report=computed(()=>knowledgeReport(rule()))
  const off=()=>ctx.state().experienceMode==='off'
  const running=()=>!!(rule()?.enabled || rule()?.connectionId)
  const disabled=()=>busy()||rule.loading()||!!rule.error()
  // Consent belongs to the exact choice and scope shown, never to a menu index.
  const consent=computed(()=>{
    const option=model(),data=rule()
    if (!option || running() || !data?.available || off()) return ''
    const c=option.connection
    return JSON.stringify([owner,ctx.state().experienceRevision,c.id,c.settingsVersion,c.host,c.provider,c.monthlyLimit,option.reserve,
      option.model,data.firstRun,data.historyCount,data.ruleRevision])
  })
  const confirmed=()=>!!consent() && accepted()===consent()
  function refresh() {
    selected.set('0')
    accepted.set('')
    void ctx.refresh()
    rule.refetch()
  }
  effect(()=>{
    if (!report().pending || disabled()) return
    const timer=setTimeout(rule.refetch,5000)
    return ()=>clearTimeout(timer)
  })
  async function setRule(enable:boolean,revision='') {
    if (disabled() || !active()) return
    const current=rule()
    if (revision!==(current?.ruleRevision||'') || (enable ? !confirmed() : !running())) return
    const option=model()
    const payload=enable?{enabled:true,confirmed:true,connectionId:option.connection.id,model:option.model,
      experienceRevision:ctx.state().experienceRevision,firstRun:current.firstRun,historyCount:current.historyCount,ruleRevision:revision,
      settingsVersion:option.connection.settingsVersion??undefined}:{enabled:false,ruleRevision:revision}
    busy.set(true)
    accepted.set('')
    try {
      const response=await ctx.api('/home/knowledge-rule',payload)
      if (!active()) return
      rule.mutate(checked(response))
      const saved=enable ? response.enabled && response.connectionId===payload.connectionId && response.model===payload.model :
        !response.enabled && !response.connectionId
      ctx.toast(saved?(enable?'已开启自动整理':'已撤销自动整理授权'):'整理状态已变化，请核对当前授权。')
    } catch (e:any) { if (active()) {ctx.toast(e.message);refresh()} }
    finally { busy.set(false) }
  }
  return <View style={panel}>
    <View style={{...wrap,justifyContent:'space-between'}}>
      <View style={row}><Icon name="books" color={primary}/><Text style={title}>自动整理我的知识</Text></View>
      <Text style={{...hint,color:rule()?.enabled?primary:ink}}>{rule.error()?'状态未知':report().badge}</Text>
    </View>
    <Text style={note}>从我发布的帖子、收藏的公开帖子和个人空间的经验中提取命题，合并相同观点，核对支持和反驳的依据。整理结果保存在我的账号中。</Text>
    <If when={rule.error()}><Text style={warning}>无法核实当前账号的整理状态。</Text></If>
    <If when={!rule.error() && rule()}>{data=>
      <View style={{gap:12}}>
        <Text style={{...note,color:ink}}>{report().progress}</Text>
        <If when={report().issue}><Text style={warning}>{report().issue}</Text></If>
        <If when={running()} else={
          <If when={off() || !data().available || !list().length} else={
            <View style={{gap:11}}>
              <View style={wrap}>
                <Text style={hint}>整理模型</Text>
                <If when={list().length>1} else={<Text style={{...hint,color:ink}}>{model()?.title}</Text>}>
                  <Picker label="自动整理使用的模型" items={list()} value={selected} changed={()=>accepted.set('')} disabled={disabled()}/>
                </If>
              </View>
              <If when={model()}>{option=>
                <If when={option().demo} else={
                  <View style={{gap:6}}>
                    <If when={list().length>1}><Text style={hint}>{option().title}</Text></If>
                    <Text style={note}>{cost(option())}</Text>
                    <Text style={warning}>模型提供商会收到帖子标题与摘录、私人经验的摘要和记录、近期命题及相关依据。每条资料可能单独计费，共用此连接的月度额度。用量待核实时会保留预留额度。</Text>
                  </View>
                }>
                  <Text style={note}>使用内置演示模型模拟整理，不向外部服务发送资料，不扣费。演示结果会保存在当前账号。</Text>
                </If>
              }</If>
              <Text style={hint}>离线时也会处理新发或修改的帖子、新收藏和新增或修改的个人经验。可随时撤销授权，撤销后不会补扫中断的资料。</Text>
              <Choice label="我同意按上述范围自动整理" selected={confirmed()} toggle={()=>accepted.set(confirmed()?'':consent())} disabled={disabled()}/>
              <View style={actions}>
                <Action solid text={busy()?'正在保存…':'授权并开启'} press={()=>setRule(true)} disabled={disabled() || !confirmed()}/>
              </View>
            </View>
          }>
            <If when={off() || data().available}>
              <Text style={hint}>{off()?'请先允许保存经验。':'请在模型接入中启用个人模型并设置月度配额。剩余额度需足够调用一次，也可使用已明确选择无限配额的连接。'}</Text>
            </If>
            <If when={off()}><Action text="设置保存方式" press={()=>ctx.go('/settings/experience')}/></If>
          </If>
        }>
          <Text style={{...note,color:ink}}>{report().model}</Text>
          <Text style={hint}>整理成功的资料未必产生新命题。可以在「我的知识」逐条核对来源。</Text>
          <Each of={[data().ruleRevision]}>{revision=>
            <Confirm label="撤销自动整理授权" confirm="确认撤销" busy={disabled()}
                message={'撤销会取消未完成的任务，阻止迟到结果写入。已完成的整理结果和用量记录会保留。'+
                  (data().mode==='demo'?'':'已经发给模型的请求仍可能计费。')+
                  (data().firstRun?'':'重新授权只处理之后的变化，不补扫中断或停用期间的资料。')} action={()=>setRule(false,revision())}/>
          }</Each>
        </If>
      </View>
    }</If>
    <View style={wrap}>
      <Action text={rule.error()?'重新读取':'刷新整理状态'} disabled={busy()||rule.loading()} press={refresh}/>
      <Action text="查看我的知识" press={()=>ctx.go('/me/knowledge')}/>
    </View>
  </View>
}

export function AgentSettings(props:{ctx:Context}) {
  const {ctx}=props
  const revision=signal(0)
  return <View style={{gap:16}}>
    <Connections ctx={ctx} changed={()=>revision.update(v=>v+1)}/>
    <Access ctx={ctx}/>
    <Each of={[revision()+':'+ctx.state().experienceRevision]}>{()=>
      <View style={{gap:16}}><Knowledge ctx={ctx}/><Projects ctx={ctx} options={availableModels(ctx.state(),false)}/></View>
    }</Each>
  </View>
}
