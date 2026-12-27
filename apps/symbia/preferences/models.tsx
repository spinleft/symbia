import {cleanup, signal, Text, View} from 'nsh'
import type {Context} from '../core'
import {Icon} from '../ui'
import {modelEndpoint as endpoint, providerChoices} from '../domain/endpoint'
import {Action, Picker, enc, hint, panel, primary, row, session, title, wrap} from '../space/shared'
import {Choice, Confirm, Field, Fold, actions, edge, note, warning} from './forms'

type Provider = {id:string, name:string, manual?:boolean, endpoint:string, model?:string, models?:string[], maxCost?:number}
function providers(state:any):Provider[] {
  if (state.demo) return []
  return providerChoices({providers:state.modelProviders || [],custom:state.customModelsEnabled===true})
}

function introduction(state:any,full:boolean,add:boolean) {
  const manual = state.interactiveConnection
  const app = state.localPostAnalysis ? '社区搜索、公开帖子分析' : '社区搜索'
  if (manual) return app+'、个人提问和写作使用 '+manual.models[0]+'。个人提问与写作每月共用 '+
    manual.monthlyLimit+' tokens。个人自动化任务仍使用演示模型。'
  if (state.localSearchModel) return app+'使用 '+state.localSearchModel+'。此账号的个人助手仍使用演示模型。'
  if (state.demo) return '演示站点仅使用内置模拟模型。'
  if (full) return '已达到 12 个连接的上限。断开一个连接后即可添加。'
  if (!add && !state.connections?.length) return '当前站点尚未开放个人模型接入。'
  return '个人提问和自动整理可使用这些模型。自动整理需要单独授权。'
}

type Save = (path:string,body:any)=>Promise<void>
const pause = '将暂停使用此连接的自动化规则，并取消排队中和运行中的任务。'
function NewModel(props:{list:Provider[],save:Save,busy:()=>boolean}) {
  const {list,save,busy}=props
  const value = signal('0'), provider=()=>list[Number(value())]
  const url = signal(''), name = signal(provider().name), model=signal(provider().model || '')
  const limit = signal(''), reserve = signal('0.05'), secret = signal('')
  const destination = ()=>provider().endpoint || endpoint(url())
  const cost = ()=>provider().manual ? Number(reserve()) : provider().maxCost || 0
  const valid = ()=>!!(name().trim() && destination() && /^[!-~]+$/.test(secret()) &&
    (!provider().manual || model().trim() && cost()>=.00000001) &&
    Number(limit())>=Math.max(cost(),.01) && Number(limit())<=10000)
  cleanup(()=>secret.set(''))
  function select() {
    url.set('')
    name.set(provider().name)
    secret.set('')
    model.set(provider().model || '')
  }
  function submit() {
    if (busy() || !valid()) return
    const body = {provider:provider().id, name:name().trim(),monthlyLimit:Number(limit()),key:secret(),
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
    <Field label="每月上限（美元）" value={limit} disabled={busy()} placeholder={'至少 '+Math.max(.01,cost()||0)+'，最多 10000'}/>
    <Field label="API Key" password limit={2048} value={secret} disabled={busy() || !destination()} placeholder="输入所选服务商的 API Key"/>
    <Text style={hint}>密钥由服务器加密保存，保存后不可查看。</Text>
    <View style={actions}><Action text="保存到服务器" solid disabled={!valid() || busy()} press={submit}/></View>
  </View>
}

function Budget(props:{c:any,save:Save,busy:()=>boolean}) {
  const {c,save,busy}=props
  const enabled=signal<boolean>(c.ready),limit=signal(String(c.monthlyLimit))
  const valid=()=>Number.isSafeInteger(Number(limit())) && Number(limit())>=c.reservation &&
    Number(limit())<=c.maxMonthlyLimit && (enabled()!==c.ready || Number(limit())!==c.monthlyLimit)
  return <View style={{gap:10}}>
    <Field label="每月 Token 上限" value={limit} disabled={busy()}/>
    <Text style={hint}>{'单次预留 '+c.reservation+'，每月最多 '+c.maxMonthlyLimit+' Token。'}</Text>
    <Choice label="允许使用此额度" selected={enabled()} toggle={()=>enabled.update(v=>!v)} disabled={busy()}/>
    <If when={c.ready && !enabled()}><Text style={warning}>{pause}</Text></If>
    <View style={actions}><Action text="保存设置" solid disabled={busy() || !valid()}
      press={()=>save('connections/personal-deepseek/budget',{
        settingsVersion:c.settingsVersion,monthlyLimit:Number(limit()),enabled:enabled(),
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
          caption={(c().host||c().provider)+' · 本月已用 '+c().spent+(c().monthlyLimit!=null?' / '+c().monthlyLimit:'')+
            (c().unit==='tokens'?' Token':' 美元')}>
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
