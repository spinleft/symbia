import {cleanup, localeSettings, resource, signal, Text, View, type Signal} from 'nsh'
import {DatePicker} from 'nsh/base'
import type {Context} from '../core'
import {Icon} from '../ui'
import {Action, Disclosure, Picker, enc, hint, ink, primary, row, session, title, wrap} from '../space/shared'
import type {Model} from './agent'
import {amount as money,usage,type MonthlyLimit} from '../domain/quota'
import {Choice, Confirm, Field, Fold, actions, note, warning} from './forms'

const kinds:Record<string,string>={step:'操作记录',chat:'对话摘要',experience:'我的经验'}
const tasks:Record<string,string>={weekly:'每周回顾',summary:'经验摘要',merge:'合并建议',post:'帖子草稿'}
const statuses:Record<string,string>={queued:'排队中',running:'运行中',done:'已完成',cancelled:'已取消',failed:'失败',blocked:'受阻'}
const time=(value:string)=>new Date(value).toLocaleString('zh-CN')
const options=(labels:Record<string,string>)=>Object.entries(labels).map(([value,title])=>({value,title}))
type Update=(path:string,body?:any)=>Promise<void>

export function rulePlan(project:{id:string,sources:unknown[]},option:{connection:any,model:string}|undefined,action:string,monthlyLimit:MonthlyLimit,timeZone:string,expiresAt:string) {
  if (!option?.connection.ready || !option.connection.models.includes(option.model))
    throw new Error('请先选择可用的个人模型。')
  if (!Object.hasOwn(tasks,action) || !project.sources.length || project.sources.length > 4)
    throw new Error('请先为项目添加 1 至 4 条资料。')
  if (action === 'merge' && project.sources.length < 2)
    throw new Error('生成合并建议至少需要两条资料。')
  const {connection,model} = option
  const unit = connection.unit || 'usd'
  const maxTokens = connection.monthlyLimit==='unlimited' ? Number.MAX_SAFE_INTEGER : connection.monthlyLimit
  const max = unit==='tokens' ? maxTokens : 10000
  if (monthlyLimit==='unlimited' && connection.id!=='demo' && connection.monthlyLimit==null)
    throw new Error('请先为模型连接设置月度配额。')
  if (monthlyLimit!=='unlimited' && (!(monthlyLimit > 0) || monthlyLimit > max || monthlyLimit < (connection.reservation || 0)
      || !Number.isFinite(monthlyLimit) || (unit === 'tokens' && !Number.isSafeInteger(monthlyLimit))))
    throw new Error('请核对月度上限，至少要能支付一次调用。')
  const remaining = Date.parse(expiresAt) - Date.now()
  if (!(remaining > 0 && remaining <= 365 * 86400000)) throw new Error('请选择一年内的到期时间。')
  if (!timeZone.trim()) throw new Error('请填写时区。')
  return {projectId:project.id,connectionId:connection.id,model,action,monthlyLimit,unit,timeZone:timeZone.trim(),expiresAt}
}

function expiry() {
  const date=new Date()
  date.setDate(date.getDate()+90)
  return [date.getFullYear(),date.getMonth()+1,date.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
}
function end(day:string) {
  const date=new Date(day+'T23:59:59')
  if (!(+date>Date.now() && +date-Date.now()<=365*86400000)) throw new Error('请选择一年内的到期时间。')
  return date.toISOString()
}
function Expiry(props:{date:Signal<string>}) {
  const {date}=props
  return <View style={wrap}>
    <Text style={note}>到期日（本地时间）</Text>
    <DatePicker value={date()} accessibilityLabel="到期日" onChange={e=>{if(typeof e.value==='string')date.set(e.value)}}
      popupStyle={{padding:16,backgroundColor:'#fff',borderRadius:18,boxShadow:'0 4px 16px #261a5322'}}
      trigger={<View style={{...row,padding:10,backgroundColor:'#efecff',borderRadius:16}}>
        <Text style={{...hint,color:primary}}>{date()}</Text><Icon name="down" size={15} color={primary}/>
      </View>}/>
  </View>
}

function Experiences(props:{ctx:Context,selected:Signal<string>}) {
  const {ctx,selected}=props
  const query=signal(''),rows=signal<any[]>([]),next=signal<number|null>(null),busy=signal(false)
  const failed=signal(false)
  let controller:AbortController | undefined
  cleanup(()=>controller?.abort())
  async function load(offset=0) {
    controller?.abort()
    controller=new AbortController()
    const {signal}=controller
    if (!offset) { selected.set(''); rows.set([]); next.set(null) }
    failed.set(false)
    busy.set(true)
    try {
      const page=await ctx.api('experiences/search',{space:'personal',offset,query:query().trim()||undefined},{signal})
      if (!signal.aborted) {rows.update(list=>[...list,...page.experiences]);next.set(page.nextOffset??null)}
    } catch { if(!signal.aborted) failed.set(true) }
    finally {if(!signal.aborted)busy.set(false)}
  }
  void load()
  return <View style={{gap:8}}>
    <Field label="搜索我的经验" value={query} limit={120} change={()=>void load()}/>
    <Each of={rows()}>{record=>
      <Choice radio label={record().title} help={record().summary} selected={selected()===record().id}
          toggle={()=>selected.set(record().id)}/>
    }</Each>
    <If when={failed()}><Action text="重新查找" press={()=>void load()}/></If>
    <If when={!failed() && !rows().length}><Text style={hint}>{busy()?'正在查找…':'没有找到经验。'}</Text></If>
    <If when={next()!=null}><Action text="加载更多" disabled={busy()} press={()=>void load(next()!)}/></If>
  </View>
}

function SourceEditor(props:{ctx:Context,project:any,rules:any[],update:Update,busy:()=>boolean}) {
  const {ctx,project,rules,update,busy}=props
  const kind=signal('step'),name=signal(''),body=signal(''),date=signal(expiry()),selected=signal(''),agreed=signal(false)
  const models=[...new Set(rules.filter(r=>!r.paused).map(r=>r.model))]
  const valid=()=>agreed()&&(kind()==='experience'?!!selected():!!(name().trim()&&body().trim()))
  function submit() {
    if (!valid() || busy()) return
    try {
      const payload=kind()==='experience'?{kind:'experience',experienceId:selected()}:
        {kind:kind(),title:name().trim(),body:body().trim(),expiresAt:end(date()),confirmed:true}
      void update('projects/'+enc(project.id)+'/sources',payload)
    } catch(e:any) {ctx.toast(e.message)}
  }
  return <View style={{gap:12}}>
    <Picker label="资料类型" items={options(kinds)} value={kind} changed={()=>agreed.set(false)}/>
    <If when={kind()==='experience'} else={
      <View style={{gap:12}}>
        <Field label="资料标题" value={name} limit={140}/>
        <Field label="内容" value={body} limit={2000} multiline/>
        <Expiry date={date}/>
      </View>
    }><Experiences ctx={ctx} selected={selected}/></If>
    <If when={models.length}>
      <Text style={warning}>{'现有规则可能立即将项目资料发送给 '+models.join('、')+' 并产生费用。'}</Text>
    </If>
    <Choice label={models.length?'我同意按已启用的规则处理这条资料':'已检查内容并移除敏感信息'}
      selected={agreed()} toggle={()=>agreed.update(v=>!v)}/>
    <View style={actions}><Action solid text="加入项目" press={submit} disabled={busy()||!valid()}/></View>
  </View>
}

function RuleEditor(props:{ctx:Context,project:any,list:Model[],update:Update,busy:()=>boolean}) {
  const {ctx,project,list,update,busy}=props
  const active=session(ctx),task=signal('weekly'),date=signal(expiry()),zone=signal(localeSettings().timeZone || 'Asia/Shanghai')
  const index=signal('0'),limit=signal(''),review=signal<any>(null),checking=signal(false)
  const unlimited=signal(false)
  const connection=()=>list[Number(index())]?.connection
  const reserve=()=>list[Number(index())]?.reserve
  async function preview() {
    if (busy()||checking()) return
    checking.set(true)
    try {
      const plan=rulePlan(project,list[Number(index())],task(),unlimited()?'unlimited':Number(limit()),zone(),end(date()))
      const proof=await ctx.api('rules/preview',plan)
      if (plan.monthlyLimit==='unlimited' && proof.monthlyLimit!=='unlimited')
        throw new Error('未能确认规则配额，请刷新后重新预览。')
      if (active() && proof.previewId) review.set({...proof,plan})
    } catch (e:any) { if(active())ctx.toast(e.message) }
    finally { checking.set(false) }
  }
  return <If when={review()} else={
    <View style={{gap:10}}>
      <Picker label="操作" items={options(tasks)} value={task} disabled={checking()}/>
      <Picker label="自动化使用的模型" items={list} value={index} changed={()=>{limit.set('');unlimited.set(false)}} disabled={checking()}/>
      <Text style={hint}>{list[Number(index())]?.demo?'演示模型只模拟美元预算，不向外部模型发送资料，不扣费。':['预算单位为'+(connection()?.unit==='tokens'?'Token':'美元'),
        reserve()?'单次预留 '+reserve():'',connection()?.monthlyLimit?'连接月度配额 '+money(connection().monthlyLimit,connection().unit):''].filter(Boolean).join(' · ')}</Text>
      <If when={connection()?.monthlyLimit!=null || connection()?.id==='demo'}>
        <Choice label="规则使用无限配额" selected={unlimited()} toggle={()=>unlimited.update(v=>!v)} disabled={checking()}/>
      </If>
      <If when={unlimited()} else={<Field label="每月上限" value={limit} disabled={checking()}/>}>
        <Text style={warning}>这条规则不设月度上限，仍受模型连接和站点的额度限制。</Text>
      </If>
      <Field label="时区" value={zone} limit={100} disabled={checking()}/>
      <Expiry date={date}/>
      <View style={actions}><Action solid text="预览规则" disabled={busy()||checking()} press={preview}/></View>
    </View>
  }>{r=>
    <View style={{gap:10}}>
      <Text style={title}>{'确认授权 · '+tasks[r().plan.action]}</Text>
      <Text style={note}>{(r().plan.connectionId==='demo'?'演示模型':'真实模型')+' · '+r().provider+' · '+r().plan.model}</Text>
      <Text style={hint}>{r().plan.action==='weekly'?'每周一 9:00（'+r().plan.timeZone+'）'+
        (r().nextRunAt?'，首次执行 '+time(r().nextRunAt)+'（本地时间）':''):'启用时及资料变更后自动执行'}</Text>
      <Text style={hint}>{time(r().plan.expiresAt)+' 到期，'+(r().plan.monthlyLimit==='unlimited'?'使用无限配额':'每月最多 '+money(r().plan.monthlyLimit,r().plan.unit))+
        '，每次预留 '+money(r().reservation,r().unit)}</Text>
      <Text style={warning}>{r().plan.connectionId==='demo'?'项目内以下资料及之后加入的内容由内置演示模型模拟处理，不扣费。':
        '项目内以下资料及之后加入的内容会发送给所选模型，调用可能产生费用。'}</Text>
      <Each of={r().sources as any[]}>{source=>
        <Fold title={source().title}><Text style={note}>{source().body}</Text></Fold>
      }</Each>
      <View style={actions}>
        <Action text="返回修改" disabled={busy()} press={()=>review.set(null)}/>
        <Action solid text="确认授权并启用" disabled={busy()}
            press={()=>update('rules',{...r().plan,confirmed:true,previewId:r().previewId})}/>
      </View>
    </View>
  }</If>
}

function Rule(props:{rule:any,jobs:any[],enabled:boolean,busy:()=>boolean,update:Update}) {
  const {rule,jobs,enabled,busy,update}=props
  const path='rules/'+enc(rule.id)
  const expired=rule.reason==='expired'
  const demo=rule.connectionId==='demo'
  const reauthorize=rule.reason==='connection' && rule.monthlyLimit==='unlimited'
  const status=expired?'已过期':rule.paused?'已暂停':'已启用'
  return <Fold title={tasks[rule.action]+' · '+status} caption={(demo?'演示模型':'真实模型')+' · '+rule.model}>
    <Text style={hint}>{[(demo?'本月模拟用量 ':'本月已用 ')+usage(rule),
      !rule.paused && rule.nextRunAt?'下次执行 '+time(rule.nextRunAt):'',time(rule.expiresAt)+' 到期'].filter(Boolean).join(' · ')}</Text>
    <If when={rule.reason==='privacy'}>
      <Text style={note}>经验保存设置已暂停此规则。允许保存后，请核对规则并手动恢复。</Text>
    </If>
    <If when={rule.reason==='budget'}>
      <Text style={warning}>本月额度不足，规则已暂停。请核对连接和规则的剩余额度，额度恢复后可手动恢复规则。</Text>
    </If>
    <If when={rule.reason==='connection'}>
      <Text style={warning}>{reauthorize?'连接或额度已变更。请在核对当前配额后重新创建并授权规则。':'模型连接已变更或停用，请先核对连接设置。'}</Text>
    </If>
    <If when={!rule.paused || enabled && !expired && !reauthorize}>
      <Confirm label={rule.paused?'恢复规则':'暂停规则'} confirm={rule.paused?'确认恢复':'确认暂停'} busy={busy()}
          message={rule.paused?(demo?'恢复后，内置演示模型将继续处理项目资料。':
            '恢复后，项目资料可再次发送给 '+rule.model+'，调用可能产生费用。'):'暂停会取消排队和运行中的任务。'}
          action={()=>update(path+'/pause',{paused:!rule.paused})}/>
    </If>
    <Confirm label="删除规则" confirm="确认删除" busy={busy()} message="同时删除这条规则的任务和关联草稿。" action={()=>update(path)}/>
    <If when={jobs.length}>
      <Fold title={'执行记录 · '+jobs.length}>
        <Each of={jobs}>{job=>
          <View style={{gap:8}}>
            <Text style={hint}>{[time(job().createdAt),statuses[job().status]||job().status,
              job().error==='budget'?'额度不足':'',
              job().amount!=null?money(job().amount,job().unit):''].filter(Boolean).join(' · ')}</Text>
            <If when={!rule.paused && enabled && ['blocked','failed'].includes(job().status) && job().attempts<3 &&
                  (!job().billing || job().billing==='charged')}>
              <Confirm label="重试" confirm="确认重试" message={demo?'将由内置演示模型重新处理该任务。':'将重新处理该任务，可能产生费用。'} busy={busy()}
                action={()=>update('automation-jobs/'+enc(job().id)+'/retry',{})}/>
            </If>
          </View>
        }</Each>
      </Fold>
    </If>
  </Fold>
}

function ProjectList(props:{ctx:Context,options:Model[]}) {
  const {ctx,options}=props
  const active=session(ctx),name=signal(''),saving=signal(false)
  const data=resource<any>(({signal})=>ctx.api('automations',undefined,{signal}))
  const busy=()=>saving()||data.loading()
  const enabled=()=>!!data()?.enabled && ctx.state().experienceMode!=='off'
  async function update(path:string,body?:any) {
    if (!active()||busy()) return
    saving.set(true)
    try {
      await ctx.api(path,body,body?{}:{method:'DELETE'})
      if (!active()) return
      if (path==='projects') name.set('')
      data.refetch()
    } catch(e:any) {if(active())ctx.toast(e.message)}
    finally {saving.set(false)}
  }
  return <View style={{gap:12}}>
    <Text style={note}>按项目选择资料，生成每周回顾、摘要、合并建议或帖子草稿。结果会进入「待确认」，只有你可以决定是否公开。</Text>
    <If when={data.error()}>
      <Text style={warning}>无法读取最新状态。</Text><Action text="重新加载" press={data.refetch}/>
    </If>
    <If when={data() && !data.error()}>
      <If when={enabled()} else={
        <View>
          <Text style={note}>{data().enabled?'请先允许保存经验，再创建或恢复规则。':'此站点未开放项目自动化。'}</Text>
          <If when={data().enabled}><Action text="设置经验保存方式" press={()=>ctx.go('/settings/experience')}/></If>
        </View>
      }>
        <Field label="项目名称" value={name} limit={80} placeholder="例如，面包烘焙记录" disabled={busy()}/>
        <View style={actions}>
          <Action solid text="新建项目" disabled={busy()||!name().trim()} press={()=>update('projects',{name:name().trim()})}/>
        </View>
      </If>
      <View style={{...row,justifyContent:'space-between'}}>
        <Text style={{...note,color:ink}}>{'我的项目 · '+data().projects.length}</Text>
        <Action text="刷新" press={data.refetch} disabled={busy()}/>
      </View>
      <Each of={data().projects as any[]}>{p=>{
        const project=p()
        const rules=data().rules.filter((rule:any)=>rule.projectId===project.id)
        return <Fold title={project.name} meta={project.sources.length+' 条资料 · '+rules.length+' 条规则'}>
          <Text style={hint}>{'项目资料 · '+project.sources.length+' / 4'}</Text>
          <Each of={project.sources as any[]}>{source=>
            <Fold title={source().title} caption={kinds[source().kind]+(source().expiresAt?' · '+time(source().expiresAt)+' 到期':'')}>
              <Text style={note}>{source().body}</Text>
              <Confirm label="移除资料" confirm="确认移除" message="同时删除关联的任务和草稿，不影响原始个人经验。"
                  busy={busy()} action={()=>update('project-sources/'+enc(source().id))}/>
            </Fold>
          }</Each>
          <If when={enabled() && project.sources.length<4}>
            <Fold title="添加资料"><SourceEditor ctx={ctx} project={project} rules={rules} update={update} busy={busy}/></Fold>
          </If>
          <Each of={rules as any[]}>{r=>
            <Rule rule={r()} jobs={data().jobs.filter((j:any)=>j.ruleId===r().id)} enabled={enabled()} busy={busy} update={update}/>
          }</Each>
          <If when={enabled() && project.sources.length}>
            <Fold title="新建规则">
              <If when={options.length} else={<Text style={hint}>请先启用个人模型。</Text>}>
                <RuleEditor ctx={ctx} project={project} list={options} update={update} busy={busy}/>
              </If>
            </Fold>
          </If>
          <Confirm label="删除项目" confirm="确认删除" busy={busy()} message="删除项目内全部资料、规则、任务和草稿，原始个人经验及已发布的帖子会保留。"
            action={()=>update('projects/'+enc(project.id))}/>
        </Fold>
      }}</Each>
    </If>
  </View>
}
export function Projects(p:{ctx:Context,options:Model[]}) {
  return <Disclosure title="项目自动化" icon="clock">
    <ProjectList ctx={p.ctx} options={p.options}/>
  </Disclosure>
}
