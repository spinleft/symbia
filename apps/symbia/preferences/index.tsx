import {Scroll, Text, View, signal} from 'nsh'
import type {Context} from '../core'
import {Icon, Status} from '../ui'
import {Action, card, heading, hint, ink, lavender, panel, primary, row, session, title} from '../space/shared'
import {Choice, actions, warning} from './forms'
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
      await ctx.api('logout',{})
      forgetProfile(ctx)
      await ctx.refresh()
      ctx.go('/')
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
  ['manual','手动保存','由你决定保存哪些经验。已授权的助手可以读取，但不能写入。'],
  ['private','自动私密保存','允许个人助手自动保存对话摘要。获得写入授权的 Agent 也可保存经验。'],
  ['off','不保留新经验','停止新增和修改经验，关闭基于个人命题和经验的推荐。已有记录和读取授权仍保留。'],
]
export function Experience(props:{ctx:Context,next?:()=>void}) {
  const {ctx,next}=props
  const active = session(ctx)
  const saved = signal(ctx.state().experienceMode)
  const selected = signal(saved())
  const busy = signal(false)
  async function save() {
    if (busy() || !active()) return
    if (selected()===saved()) return next?.()
    busy.set(true)
    try {
      const result = await ctx.api('experiences/mode',{mode:selected()})
      if (!active()) return
      saved.set(result.mode)
      selected.set(result.mode)
      ctx.toast('设置已保存')
      await ctx.refresh()
      if (active()) next?.()
    } catch (e:any) { if (active()) ctx.toast(e.message) }
    finally { busy.set(false) }
  }
  return <View style={{...panel,padding:ctx.width()<700?17:26}}>
    <View style={row}><Icon name="lock" color={primary}/><Text style={title}>经验保存方式</Text></View>
    <View>
      <Each of={modes}>{m=>
        <Choice radio label={m()[1]} help={m()[2]} selected={selected()===m()[0]}
          toggle={()=>selected.set(m()[0])} disabled={busy()}/>
      }</Each>
    </View>
    <If when={selected()==='off' && saved()!=='off'}>
      <Text style={warning}>保存后会暂停个人自动化并取消待处理和运行中的任务。再次开启保存后，需要手动恢复规则。</Text>
    </If>
    <View style={actions}>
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
