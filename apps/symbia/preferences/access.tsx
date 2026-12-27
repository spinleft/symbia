import {Clipboard, cleanup, signal, Text, View} from 'nsh'
import type {Context} from '../core'
import {Icon} from '../ui'
import {Action, enc, hint, ink, panel, primary, row, session, title, wrap} from '../space/shared'
import {Choice, Confirm, Field, Fold, actions, edge, note, warning} from './forms'

const permissions:Record<string,string> = {
  read:'读取公开内容',tasks:'读取任务','draft:create':'提交私密草稿',
  'experience:read':'读取私密经验','experience:write':'写入私密经验',
  'attempt:read':'读取尝试记录','attempt:write':'管理尝试记录',
}

function Permissions(props:{ctx:Context,grant:any}) {
  const {ctx,grant}=props
  return <View style={{gap:6}}>
    <Text style={{...note,color:ink}}>{grant.scopes.map((k:string)=>permissions[k]||k).join('、')}</Text>
    <Text style={hint}>{[
      grant.expiresAt?new Date(grant.expiresAt).toLocaleString('zh-CN')+' 到期':'',
      grant.id?'授权编号 '+grant.id.slice(-8):''].filter(Boolean).join(' · ')}</Text>
    <If when={grant.scopes.includes('experience:read')}>
      <Text style={warning}>可以检索你的全部个人经验，包括以后保存的记录。停用保存不会撤销读取权限。</Text>
    </If>
    <If when={grant.scopes.includes('experience:write') && ctx.state().experienceMode==='private'}>
      <Text style={note}>此助手可向「我的经验」写入记录。写入权限本身不包含读取权限。</Text>
    </If>
    <If when={grant.scopes.includes('experience:write') && ctx.state().experienceMode!=='private'}>
      <Text style={warning}>写入权限将在开启「自动私密保存」后生效。</Text>
      <Action text="经验保存设置" press={()=>ctx.go('/settings/experience')}/>
    </If>
  </View>
}
function GrantEditor(props:{ctx:Context,save:(body:any)=>void,busy:()=>boolean}) {
  const {ctx,save,busy}=props
  const editor=signal(false), review=signal(false)
  const name=signal(''), scopes=signal<string[]>([])
  const valid=()=>!!name().trim() && scopes().length>0
  const grant=()=>({name:name().trim(),scopes:scopes()})
  return <View style={{...edge,gap:10}}>
    <View style={wrap}>
      <Text style={{...hint,flexGrow:1}}>{ctx.state().mcpResource?'支持 MCP 的助手可从客户端发起授权。':'查看本地客户端的连接方法。'}</Text>
      <Action text="打开接入向导" icon="arrow" press={()=>ctx.go('/connect')}/>
    </View>
    <View style={{alignItems:'flex-start'}}>
      <Action text={editor()?'收起令牌设置':'创建访问令牌'} icon="down" disabled={busy()} press={()=>editor.update(v=>!v)}/>
    </View>
    <If when={editor()}>
      <If when={!review()} else={
        <View style={{gap:10}}>
          <Text style={title}>{name().trim()}</Text>
          <Permissions ctx={ctx} grant={grant()}/>
          <Text style={warning}>持有令牌的人可以使用以上权限。请只交给你信任的助手。</Text>
          <View style={actions}>
            <Action text="返回修改" disabled={busy()} press={()=>review.set(false)}/>
            <Action text="确认创建令牌" disabled={busy()||!valid()} solid press={()=>save(grant())}/>
          </View>
        </View>
      }>
        <Field label="设备或助手名称" value={name} limit={60} placeholder="例如，笔记助手"/>
        <Text style={note}>选择权限</Text>
        <View>
          <Each of={Object.keys(permissions)}>{key=>
            <Choice label={permissions[key()]} selected={scopes().includes(key())}
                toggle={()=>scopes.update(rows=>rows.includes(key())?rows.filter(k=>k!==key()):[...rows,key()])}/>
          }</Each>
        </View>
        <Text style={hint}>读取权限覆盖全部个人经验，请按需选择。草稿须由你确认后发布。</Text>
        <View style={actions}>
          <Action text="核对权限" solid disabled={!valid()} press={()=>review.set(true)}/>
        </View>
      </If>
    </If>
  </View>
}

export function Access(props:{ctx:Context}) {
  const {ctx}=props
  const active=session(ctx),open=signal(false),busy=signal(false)
  // The one-time credential must never enter application state, route paths, logs or retry caches.
  const token=signal('')
  cleanup(()=>token.set(''))
  async function change(body:any,id?:string) {
    if (!active() || busy() || token()) return
    if (id!==undefined && (!id || id==='.' || id==='..' || /[\\/\x00-\x1f]/.test(id))) return ctx.toast('授权标识无效。')
    busy.set(true)
    try {
      if (id!==undefined) await ctx.api('tokens/'+enc(id),undefined,{method:'DELETE'})
      else {
        const result=await ctx.api('tokens',body)
        if (active()) token.set(result.token)
      }
      if (!active()) return
      open.set(false)
      await ctx.refresh()
      if (id && active()) ctx.toast('已撤销授权')
    } catch (e:any) { if (active()) ctx.toast(e.message) }
    finally { busy.set(false) }
  }
  async function copy() {
    if (!token()) return
    try {
      const status=await Clipboard.writeText(token())
      if (active()) ctx.toast(status==='written'?'令牌已复制':'请手动复制')
    } catch { if(active()) ctx.toast('请手动复制') }
  }
  return <View style={panel}>
    <View style={{...wrap,justifyContent:'space-between'}}>
      <View style={row}><Icon name="lock" color={primary}/><Text style={title}>助手授权</Text></View>
      <If when={!token()}>
        <Action text={open()?'收起':'添加助手'} icon={open()?'close':'plus'} disabled={busy()} press={()=>open.update(v=>!v)}/>
      </If>
    </View>
    <Text style={note}>指定外部助手可以访问的内容，随时查看或撤销授权。</Text>
    <If when={token()} else={
      <View style={{gap:10}}>
        <If when={open()}><GrantEditor ctx={ctx} save={body=>change(body)} busy={busy}/></If>
        <Each of={(ctx.state().tokens || []) as any[]}>{grant=>
          <Fold title={grant().name} caption={grant().kind==='oauth'?'OAuth 授权':'访问令牌'} meta={grant().scopes.length+' 项权限'}>
            <Permissions ctx={ctx} grant={grant()}/>
            <Confirm label="撤销授权" confirm="确认撤销" message="撤销后，此助手将无法再使用这项授权。"
                action={()=>change(null,grant().id)} busy={busy()}/>
          </Fold>
        }</Each>
      </View>
    }>
      <Text style={title}>访问令牌仅显示一次</Text>
      <Text style={warning}>请保存在助手的密钥管理器中，勿在聊天或帖子里分享。</Text>
      <Text style={{...note,color:ink,userSelect:'text'}}>{token()}</Text>
      <View style={actions}>
        <Action text="复制令牌" icon="copy" press={copy}/>
        <Action text="完成" solid press={()=>token.set('')}/>
      </View>
    </If>
  </View>
}
