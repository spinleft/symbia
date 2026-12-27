import {cleanup, signal, Text, View} from 'nsh'
import type {Context} from '../core'
import {Icon} from '../ui'
import {modelEndpoint as endpoint, providerChoices} from '../domain/endpoint'
import {amount,usage} from '../domain/quota'
import {Action, Picker, enc, hint, panel, primary, row, session, title, wrap} from '../space/shared'
import {Choice, Confirm, Field, Fold, actions, edge, note, warning} from './forms'

type Provider = {id:string, name:string, manual?:boolean, endpoint:string, model?:string, models?:string[], maxCost?:number}
function providers(state:any):Provider[] {
  if (state.demo) return []
  return providerChoices({providers:state.modelProviders || [],custom:state.customModelsEnabled===true})
}

function introduction(state:any,full:boolean,add:boolean) {
  const manual = state.interactiveConnection
  if (state.demo) {
    const shared=['社区搜索',state.localPostAnalysis && '公开帖子分析', state.discussionAnalysis && '讨论总结'].filter(Boolean)
    return [
      state.localSearchModel && shared.join('、')+'使用真实模型 '+state.localSearchModel+'。',
      manual ? '个人提问和写作可使用真实模型 '+manual.models[0]+'，每月共用 '+amount(manual.monthlyLimit,'tokens')+
        '。该连接仅供手动临时使用，无法用于后台整理。' : '个人提问和写作使用演示模型。',
      '知识整理、项目自动化与每周回顾均使用内置演示模型。'
    ].filter(Boolean).join('')
  }
  if (full) return '已达到 12 个连接的上限。断开一个连接后即可添加。'
  if (!add && !state.connections?.length) return '当前站点尚未开放个人模型接入。'
  return '个人提问可使用已启用的真实模型。设置月度配额并单独授权后，才能自动整理知识。'
}

type Save = (path:string,body:any)=>Promise<void>
const pause = '将撤销使用此连接的知识整理授权，暂停相关项目规则，并取消未完成的任务。'
function NewModel(props:{list:Provider[],save:Save,busy:()=>boolean}) {
  const {list,save,busy}=props
  const value = signal('0'), provider=()=>list[Number(value())]
  const url = signal(''), name = signal(provider().name), model=signal(provider().model || '')
  const limit = signal(''), reserve = signal('0.05'), secret = signal('')
  const unlimited=signal(false)
  const destination = ()=>provider().endpoint || endpoint(url())
  const cost = ()=>provider().manual ? Number(reserve()) : provider().maxCost || 0
  const valid = ()=>!!(name().trim() && destination() && /^[!-~]+$/.test(secret()) &&
    (!provider().manual || model().trim() && cost()>=.00000001 && cost()<=10000) &&
    (unlimited() || Number(limit())>=Math.max(cost(),.01) && Number(limit())<=10000))
  cleanup(()=>secret.set(''))
  function select() {
    unlimited.set(false)
    url.set('')
    name.set(provider().name)
    secret.set('')
    model.set(provider().model || '')
  }
  function submit() {
    if (busy() || !valid()) return
    const body = {provider:provider().id, name:name().trim(),monthlyLimit:unlimited()?'unlimited':Number(limit()),key:secret(),
      ...(provider().manual?{endpoint:destination(),model:model().trim(),maxCost:cost()}:{})}
    secret.set('')
    void save('connections',body)
  }
  return <View style={{...edge,gap:12}}>
    <View style={row}>
      <Text style={note}>模型提供商</Text>
      <Picker label="模型提供商" value={value} disabled={busy()} changed={select}
          items={list.map((p,i)=>({value:String(i),title:p.name}))}/>
    </View>
    <If when={!provider().endpoint}>
      <Field label="自定义 URL" limit={512} value={url} disabled={busy()} change={()=>secret.set('')}
        placeholder="https://api.example.com/v1" error={url()&&!destination()?'请使用不含密钥或查询参数的公网 HTTPS 地址。':''}/>
    </If>
    <Text style={hint}>{destination()?'请求地址为 '+destination():'支持兼容 OpenAI 的 Chat Completions 接口。'}</Text>
    <If when={!provider().manual}>
      <Text style={hint}>{provider().models?.join('、')+' · 单次预留 '+cost()+' 美元'}</Text>
    </If>
    <Field label="连接名称" limit={60} value={name} disabled={busy()}/>
    <If when={provider().manual}>
      <Field label="模型 ID" limit={100} value={model} disabled={busy()} placeholder="填写服务商提供的模型 ID"/>
      <Field label="单次预留（美元）" value={reserve} disabled={busy()}/>
      <Text style={hint}>服务商未返回费用时，按预留金额记账。实际扣费以服务商为准。</Text>
    </If>
    <Choice label="使用无限配额" selected={unlimited()} toggle={()=>unlimited.update(v=>!v)} disabled={busy()}/>
    <If when={unlimited()} else={
      <Field label="每月上限（美元）" value={limit} disabled={busy()} placeholder={'至少 '+Math.max(.01,cost()||0)+'，最多 10000'}/>
    }><Text style={warning}>此连接不设月度上限。手动调用和已授权的后台任务仍会产生费用，服务商可能另有限制。</Text></If>
    <Field label="API Key" password limit={2048} value={secret} disabled={busy() || !destination()} placeholder="输入所选服务商的 API Key"/>
    <Text style={hint}>密钥由服务器加密保存，保存后不可查看。</Text>
    <View style={actions}><Action text="保存到服务器" solid disabled={!valid() || busy()} press={submit}/></View>
  </View>
}

function Budget(props:{c:any,save:Save,busy:()=>boolean}) {
  const {c,save,busy}=props
  const enabled=signal<boolean>(c.ready),limit=signal(typeof c.monthlyLimit==='number'?String(c.monthlyLimit):'')
  const unlimited=signal(c.monthlyLimit==='unlimited' && c.maxMonthlyLimit==='unlimited')
  const monthly=()=>unlimited()?'unlimited':Number(limit())
  const valid=()=> (unlimited() || Number.isSafeInteger(Number(limit())) && Number(limit())>=c.reservation &&
    (c.maxMonthlyLimit==='unlimited'||Number(limit())<=c.maxMonthlyLimit)) &&
    (enabled()!==c.ready || monthly()!==c.monthlyLimit || c.requestedUnlimited===true)
  return <View style={{gap:10}}>
    <If when={c.maxMonthlyLimit==='unlimited'}>
      <Choice label="使用无限配额" selected={unlimited()} toggle={()=>unlimited.update(v=>!v)} disabled={busy()}/>
    </If>
    <If when={unlimited()} else={<Field label="每月 Token 上限" value={limit} disabled={busy()}/>}>
      <Text style={warning}>此连接不设月度上限，手动调用和已授权的后台任务仍会消耗站点额度并产生费用。</Text>
    </If>
    <Text style={hint}>{'单次预留 '+c.reservation+' Token。'+(c.maxMonthlyLimit==='unlimited'?'':'每月最多 '+amount(c.maxMonthlyLimit,'tokens')+'。')}</Text>
    <If when={c.requestedUnlimited}>
      <Text style={warning}>你之前选择了无限配额，当前受站点上限约束。保存本页设置可改为固定额度，避免站点放宽限制后恢复无限配额。</Text>
    </If>
    <Choice label="允许使用此额度" selected={enabled()} toggle={()=>enabled.update(v=>!v)} disabled={busy()}/>
    <If when={c.ready && !enabled()}><Text style={warning}>{pause}</Text></If>
    <If when={c.ready && enabled() && (c.requestedUnlimited || monthly()!==c.monthlyLimit)}>
      <Text style={warning}>调整配额会撤销知识整理授权，并暂停使用此连接的无限配额规则。请重新核对并授权。</Text>
    </If>
    <View style={actions}><Action text="保存设置" solid disabled={busy() || !valid()}
      press={()=>save('connections/personal-deepseek/budget',{
        settingsVersion:c.settingsVersion,monthlyLimit:monthly(),enabled:enabled(),
      })}/></View>
  </View>
}

export function Connections(props:{ctx:Context,changed:()=>void}) {
  const {ctx,changed}=props
  const active=session(ctx), open=signal(false),busy=signal(false)
  const choices=providers(ctx.state())
  const rows=():any[]=>ctx.state().connections || []
  const full=()=>rows().filter(c=>!c.managed && c.monthlyLimit!=null).length>=12
  const canAdd=()=>choices.length>0 && !full()
  async function save(path:string,body:any) {
    if (!active() || busy() || ctx.state().demo) return
    busy.set(true)
    try {
      await ctx.api(path,body)
      if (!active()) return
      open.set(false)
      await ctx.refresh()
      if (active()) { changed();ctx.toast('服务器上的配置已更新') }
    } catch (e:any) { if (active()) ctx.toast(e.message) }
    finally { busy.set(false) }
  }
  return <View style={panel}>
    <View style={{...wrap,justifyContent:'space-between'}}>
      <View style={row}><Icon name="agent" color={primary}/><Text style={title}>模型接入</Text></View>
      <If when={canAdd()}>
        <Action text={open()?'收起':'添加连接'} icon={open()?'close':'plus'} disabled={busy()} press={()=>open.update(v=>!v)}/>
      </If>
    </View>
    <Text style={note}>{introduction(ctx.state(),full(),canAdd())}</Text>
    <If when={open() && canAdd()}><NewModel list={choices} save={save} busy={busy}/></If>
    <Each of={rows()}>{c=>
      <Fold title={c().name||c().provider} meta={c().ready?'已配置':c().managed?'未启用':'不可用'}
          caption={c().provider==='demo'?'演示模型 · 内置模拟，不扣费':
            ['真实模型',c().host||c().provider,'本月已用 '+usage(c()),c().monthlyLimit==null?'未设置月度配额，无法自动整理知识':''].filter(Boolean).join(' · ')}>
        <If when={c().models?.length}><Text style={hint}>{c().models.join('、')}</Text></If>
        <If when={!ctx.state().demo}>
          <If when={c().managed} else={
            <Confirm label="断开连接" confirm="确认断开" message={'删除已保存的凭据后，'+pause}
              action={()=>save('connections/'+enc(c().id)+'/disconnect',{})} busy={busy()}/>
          }><Budget c={c()} save={save} busy={busy}/></If>
        </If>
      </Fold>
    }</Each>
  </View>
}
