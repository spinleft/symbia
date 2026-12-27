import {effect, resource, signal, Text, View} from 'nsh'
import type {Context} from '../core'
import {Icon} from '../ui'
import {Action, Picker, hint, ink, panel, primary, row, session, title, wrap} from '../space/shared'
import {Choice, Confirm, actions, note, warning} from './forms'
import {Connections} from './models'
import {Access} from './access'
import {Projects} from './projects'

export type Model = {connection:any, model:string, title:string, value:string}
export function availableModels(state:any,forKnowledge=true):Model[] {
  const choices:Model[]=[]
  for (const connection of state.connections||[]) {
    if (!connection.ready) continue
    if (forKnowledge && !(state.demo && connection.id==='demo')) {
      const reserve=connection.reservation ?? state.modelProviders?.find((p:any)=>p.id===connection.provider)?.maxCost ?? 0
      const remaining=connection.monthlyLimit-(connection.spent||0)
      if (connection.monthlyLimit==null || remaining<=0 || Number(remaining.toFixed(8))<reserve) continue
    }
    for (const model of connection.models||[]) {
      choices.push({connection,model,value:String(choices.length),
        title:[model,connection.name,connection.host||connection.provider].filter(Boolean).join(' · ')})
    }
  }
  return choices
}

export function history(rule:any) {
  const count=rule.historyCount||0
  if (rule.firstRun && !rule.enabled) return count ? '首次开启将整理已有的 '+count+' 条资料，之后只处理新增或修改的内容。' :
      '目前没有历史资料。开启后，Agent 会自动整理新发布的帖子、收藏和个人经验。'
  if (rule.firstRun) return '当前授权只处理新内容。停用后重新授权，可一并整理已有资料。'
  if (!rule.enabled) return '重新开启后，只整理新发布或修改的帖子、新收藏的帖子和新增或修改的个人经验。'
  const left=rule.historyPending||0,failed=rule.historyFailed||0,done=rule.historySucceeded??(count-left-failed)
  const skipped=count-left-failed-done
  if (!count) return '之后只整理新增或修改的帖子、收藏和个人经验。'
  return [left?'首次整理 '+(count-left)+' / '+count+' 条':'首次整理已处理 '+done+' 条',
    failed?failed+' 条未完成':'',skipped?skipped+' 条已失效':''].filter(Boolean).join(' · ')
}

function Knowledge(props:{ctx:Context}) {
  const {ctx}=props
  const active=session(ctx),selected=signal('0'),accepted=signal(false),busy=signal(false)
  const list=availableModels(ctx.state()),model=()=>list[Number(selected())]
  const rule=resource<any>(({signal})=>ctx.api('/home/knowledge-rule',undefined,{signal}))
  const off=()=>ctx.state().experienceMode==='off'
  const running=()=>!!(rule()?.enabled || rule()?.connectionId)
  const disabled=()=>busy()||rule.loading()||!!rule.error()
  const status=()=>rule.error()?'状态未知':!rule()?'正在读取':rule().enabled?
    rule().pausedForBudget?'额度不足':rule().pending?'整理中':'已授权':running()?'需重新授权':'未开启'
  const issue=()=>{
    const data=rule()
    if (!data || !running()) return ''
    if (!data.enabled) return '模型配置已变化，请停用后重新授权。'
    if (data.pausedForBudget) return '本月额度不足，未调用模型的任务将在下月额度恢复后继续。'
    if (data.lastStatus==='uncertain') return '上次整理结果未确认，请核对模型用量。'
    if (data.lastStatus==='failed') return '上次整理未完成，请检查模型配置和额度。'
    return ''
  }
  effect(()=>{
    const state=rule()
    if (!state?.enabled || !state.available || !state.pending || state.pausedForBudget || disabled()) return
    const timer=setTimeout(rule.refetch,5000)
    return ()=>clearTimeout(timer)
  })
  async function setRule(enable:boolean) {
    if (disabled() || !active()) return
    if (enable && (!accepted() || !model() || !rule().available || off())) return
    const option=model()
    const payload=enable?{enabled:true,confirmed:true,connectionId:option.connection.id,model:option.model,
      settingsVersion:option.connection.settingsVersion??undefined}:{enabled:false}
    busy.set(true)
    accepted.set(false)
    try {
      const response=await ctx.api('/home/knowledge-rule',payload)
      if (!active()) return
      rule.mutate(response)
      ctx.toast(enable?'已开启自动整理':'已停用自动整理')
    } catch (e:any) { if (active()) {ctx.toast(e.message);rule.refetch()} }
    finally { busy.set(false) }
  }
  return <View style={panel}>
    <View style={{...wrap,justifyContent:'space-between'}}>
      <View style={row}><Icon name="books" color={primary}/><Text style={title}>自动整理我的知识</Text></View>
      <Text style={{...hint,color:rule()?.enabled?primary:ink}}>{status()}</Text>
    </View>
    <Text style={note}>从帖子、收藏和个人经验中提取命题，合并相同观点，更新支持和反驳的依据。</Text>
    <If when={rule.error()}><Action text="重新读取" press={rule.refetch}/></If>
    <If when={rule()}>{data=>
      <View style={{gap:12}}>
        <If when={!off() && data().available && (running() || list.length>0)}>
          <Text style={{...note,color:ink}}>{history(data())}</Text>
        </If>
        <If when={running()} else={
          <If when={off() || !data().available || !list.length} else={
            <View style={{gap:11}}>
              <Text style={hint}>{ctx.state().demo?'自动整理使用演示模型，不向外部服务发送资料，不扣费。':
                '所选模型会收到待整理的内容、近期命题和相关依据（含私人经验）。每条资料可能单独计费，受个人月度额度限制。'}</Text>
              <View style={wrap}>
                <Text style={hint}>整理模型</Text>
                <If when={list.length>1} else={<Text style={{...hint,color:ink}}>{model()?.title}</Text>}>
                  <Picker label="自动整理使用的模型" items={list} value={selected} changed={()=>accepted.set(false)} disabled={disabled()}/>
                </If>
              </View>
              <Choice label="我同意按上述范围自动整理" selected={accepted()} toggle={()=>accepted.update(v=>!v)} disabled={disabled()}/>
              <View style={actions}>
                <Action solid text={busy()?'正在保存…':'授权并开启'} press={()=>setRule(true)} disabled={disabled() || !accepted()}/>
              </View>
            </View>
          }>
            <Text style={hint}>{off()?'请先允许保存经验。':!data().available?'当前站点暂未开放自动整理。':'请先启用个人模型，并保证额度足够调用一次。'}</Text>
            <If when={off()}><Action text="设置保存方式" press={()=>ctx.go('/settings/experience')}/></If>
          </If>
        }>
          <Text style={{...note,color:ink}}>{data().model || '模型不可用'}</Text>
          <If when={issue()}><Text style={warning}>{issue()}</Text></If>
          <If when={data().pending>(data().historyPending||0)}>
            <Text style={hint}>{(data().pending-(data().historyPending||0))+' 条新资料待整理'}</Text>
          </If>
          <Confirm label="停用自动整理" confirm="确认停用" busy={disabled()}
              message="停用会取消剩余任务，重新开启后不会重复扫描历史资料。" action={()=>setRule(false)}/>
        </If>
      </View>
    }</If>
  </View>
}

export function AgentSettings(props:{ctx:Context}) {
  const {ctx}=props
  const revision=signal(0)
  return <View style={{gap:16}}>
    <Connections ctx={ctx} changed={()=>revision.update(v=>v+1)}/>
    <Access ctx={ctx}/>
    <Each of={[revision()]}>{()=>
      <View style={{gap:16}}><Knowledge ctx={ctx}/><Projects ctx={ctx} options={availableModels(ctx.state(),false)}/></View>
    }</Each>
  </View>
}
