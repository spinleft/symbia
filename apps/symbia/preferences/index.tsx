import {Scroll, Text, View, effect, signal} from 'nsh'
import type {Context} from '../core'
import {Icon, Status} from '../ui'
import {Action, card, heading, hint, ink, lavender, panel, primary, row, session, title} from '../space/shared'
import {Choice, actions, note, warning} from './forms'
import {Profile, forgetProfile} from './profile'
import {AgentSettings} from './agent'

const sections = [
  ['profile','个人资料','user','/settings'],
  ['experience','经验保存','lock','/settings/experience'],
  ['agent','模型与助手','agent','/settings/agent'],
]

function Exit(props:{ctx:Context}) {
  const {ctx}=props
  const active = session(ctx)
  const busy = signal(false)
  async function logout() {
    if (busy() || !active()) return
    busy.set(true)
    try {
      await ctx.signOut()
      forgetProfile(ctx)
    } catch (e:any) { if (active()) ctx.toast(e.message) }
    finally { busy.set(false) }
  }
  return <View role="button" accessibilityLabel="退出登录" disabled={busy()} onPress={logout}
      style={{...row,borderRadius:26,minHeight:41,paddingHorizontal:13}} hoverStyle={{backgroundColor:'#f0edff'}}>
    <Icon name="exit" size={18}/><Text style={{...hint,fontSize:14}}>{busy()?'退出中…':'退出登录'}</Text>
  </View>
}

function Rail(props:{ctx:Context,section:string}) {
  const {ctx}=props
  const compact = ()=>ctx.width() < 880
  const current = (id:string)=>id===props.section || (id==='profile' && !props.section)
  return <View style={compact()?{gap:10}:{...card,borderRadius:25,width:Math.min(274,ctx.width()*.24),
      paddingHorizontal:14,paddingVertical:16,gap:16}}>
    <View style={{...row,gap:5}}>
      <View role="button" accessibilityLabel="返回" onPress={ctx.back}
          style={{padding:10,borderRadius:23}} hoverStyle={{backgroundColor:lavender}}>
        <Icon name="back" size={21} color={ink}/>
      </View>
      <Text style={{...heading,fontSize:compact()?18:21,flex:1}}>设置</Text>
      <If when={compact()}><Exit ctx={ctx}/></If>
    </View>
    <View style={{gap:compact()?2:5,flexDirection:compact()?'row':'column'}}>
      <Each of={sections}>{s=>
        <View role="link" accessibilityLabel={s()[1]} accessibilityState={{selected:current(s()[0])}}
            onPress={()=>ctx.go(s()[3])} hoverStyle={{backgroundColor:'#f0edff'}}
            style={{...row,flex:compact()?1:undefined,gap:compact()?5:14,
              minHeight:compact()?41:48,borderRadius:24,paddingHorizontal:compact()?2:18,
              justifyContent:compact()?'center':'flex-start',backgroundColor:current(s()[0])?lavender:'transparent'}}>
          <If when={ctx.width()>365}>
            <Icon name={s()[2]} color={current(s()[0])?primary:'#474457'} size={compact()?17:20}/>
          </If>
          <Text style={{fontSize:compact()?13:15,fontWeight:current(s()[0])?630:550,color:current(s()[0])?'#342467':'#474457'}}>
            {s()[1]}
          </Text>
        </View>
      }</Each>
    </View>
    <If when={!compact()}>
      <View style={{borderTopColor:'#ebebf5',borderTopWidth:1,paddingTop:12}}><Exit ctx={ctx}/></View>
    </If>
  </View>
}

const modes = [
  ['manual','手动保存','由你添加和修改经验。助手不能写入。'],
  ['private','自动私密保存','在「我的 Agent」中可为新对话单独开启摘要保存。获写入授权的外部助手也可保存经验。'],
  ['off','不保留新经验','停止新增和修改经验及实践记录，关闭个人推荐。已有记录仍可查看、删除和按授权读取。'],
]
export function Experience(props:{ctx:Context,next?:()=>void}) {
  const {ctx,next}=props
  const active = session(ctx)
  const saved = ()=>ctx.state()?.experienceMode
  const revision = ()=>ctx.state()?.experienceRevision
  const grants = (scope:string)=>(ctx.state()?.tokens || []).filter((g:any)=>g.scopes.includes(scope)).length
  const selected = signal(saved()), busy = signal(false), error = signal('')
  let last = revision(), previous = saved()
  effect(()=>{
    if (last!==revision() || previous!==saved()) {
      last=revision()
      previous=saved()
      selected.set(previous)
    }
  })
  async function save() {
    if (busy() || !active()) return
    if (selected()===saved()) return next?.()
    const mode=selected(), experienceRevision=revision()
    busy.set(true)
    error.set('')
    try {
      const result = await ctx.api('experiences/mode',{mode,experienceRevision})
      if (!active()) return
      await ctx.refresh()
      if (!active()) return
      if (result?.mode!==mode || saved()!==mode || result.experienceRevision!==revision() ||
          (experienceRevision!=null && experienceRevision===revision())) {
        error.set('未能确认保存结果，请刷新后核对当前设置。')
        return
      }
      ctx.toast('设置已保存')
      next?.()
    } catch (e:any) {
      if (!active()) return
      error.set(e.status?e.message:'保存失败，请检查网络后重试。')
      if (e.reason==='privacy') await ctx.refresh()
    } finally { if (active()) busy.set(false) }
  }
  return <View style={{...panel,padding:ctx.width()<700?17:26}}>
    <View style={row}><Icon name="lock" color={primary}/><Text style={title}>经验保存方式</Text></View>
    <Text style={note}>每个账号只有一个私密经验库。当前设置为「{modes.find(m=>m[0]===saved())?.[1]}」。</Text>
    <View>
      <Each of={modes}>{m=>
        <Choice radio label={m()[1]} help={m()[2]} selected={selected()===m()[0]}
          toggle={()=>{error.set('');selected.set(m()[0])}} disabled={busy()}/>
      }</Each>
    </View>
    <Text style={note}>外部助手有 {grants('experience:read')} 项读取授权、{grants('experience:write')} 项写入授权。读取覆盖全部个人经验，停用保存不会撤销授权。</Text>
    <If when={selected()==='private' && grants('experience:write')>0}>
      <Text style={warning}>自动私密保存生效期间，已有写入授权的助手可直接保存经验。</Text>
    </If>
    <If when={selected()!==saved()}>
      <Text style={warning}>更改保存方式会撤销知识自动整理授权，取消未完成的整理任务，保留已有结果。如需继续，请重新授权。</Text>
    </If>
    <If when={selected()==='off' && saved()!=='off'}>
      <Text style={warning}>保存后会暂停个人自动化，取消未完成的项目任务并停止跟踪实践。重新允许保存后，需手动恢复规则与跟踪。</Text>
    </If>
    <If when={!!error()}><Text style={warning}>{error()}</Text></If>
    <View style={actions}>
      <If when={!next}><Action text="核对或撤销授权" disabled={busy()} press={()=>ctx.go('/settings/agent')}/></If>
      <Action solid text={busy()?'正在保存…':next?(selected()===saved()?'下一步':'保存并继续'):'保存设置'}
        press={save} disabled={busy() || !next && selected()===saved()}/>
    </View>
  </View>
}

export function Settings(props:{ctx:Context,section:string}) {
  const {ctx,section}=props
  const compact = ()=>ctx.width()<880
  return <If when={ctx.state()?.user}
      else={<Status text="登录后可修改个人资料和助手设置。" action={()=>ctx.go('/login')} label="登录"/>}>
    <Scroll style={{flex:1}} contentStyle={{alignItems:'center',paddingHorizontal:ctx.width()<700?12:28,paddingTop:6,paddingBottom:42}}>
      <View style={{width:'100%',maxWidth:compact()?740:1090,flexDirection:compact()?'column':'row',
          alignItems:compact()?'stretch':'flex-start',gap:compact()?14:26}}>
        <Rail ctx={ctx} section={section}/>
        <View style={{gap:16,minWidth:0,flex:compact()?undefined:1}}>
          <If when={section==='experience'}><Experience ctx={ctx}/></If>
          <If when={section==='agent'}><AgentSettings ctx={ctx}/></If>
          <If when={section!=='experience' && section!=='agent'}><Profile ctx={ctx}/></If>
        </View>
      </View>
    </Scroll>
  </If>
}
