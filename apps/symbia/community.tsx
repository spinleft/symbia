import { cleanup, Image, Scroll, signal, Text, View, type JSX } from 'nsh'
import { Input } from 'nsh/base'
import {native,type Context} from './core'
import {DeviceLogin} from './device'
import {forgetProfile} from './preferences/profile'
import {Head} from 'nsh/web'
import {Avatar,Button,Icon,color,center} from './ui'
import {articleProposition,type Claim} from './reader/model'
import {body,dim,heading,hint,inset,ink,outcomes,panel,primary,readPath,row,Search,session,submission,title,wrap} from './space/shared'
import logo from './icons/mark.svg'

function Page(p:{ctx:Context,title:string,extra?:JSX.Element,children:JSX.Element,narrow?:boolean}) {
  return <Scroll style={{flex:1}}>
    <View style={{alignSelf:'center',maxWidth:p.narrow?730:940,width:'100%',gap:16,paddingHorizontal:p.ctx.width()<=700?12:22,paddingTop:8,paddingBottom:60}}>
      <View style={{...row,gap:12}}>
        <View role="button" accessibilityLabel="返回" onPress={p.ctx.back} style={{...center,width:40,height:40,borderRadius:20,cursor:'pointer',backgroundColor:'#ffffff'}}>
          <Icon name="back" color={ink}/>
        </View>
        <Text style={{...heading,flex:1}}>{p.title}</Text>
        {p.extra}
      </View>
      {p.children}
    </View>
  </Scroll>
}
function Link(p:{ctx:Context,to:string,text:string}) {
  return <Text role="link" style={{...body,color:primary,cursor:'pointer',fontWeight:570}} onPress={()=>p.ctx.go(p.to)}>{p.text}</Text>
}
function Brand() {
  return <View style={{...center,height:133,borderRadius:18,backgroundColor:'#eeebff',gap:10}}>
    <Image src={logo} style={{width:53,height:53}}/>
    <Text style={{...heading,fontSize:23}}>Symbia · 共栖</Text>
  </View>
}

const topics = {
  about:[
    ['edit','写下你试过的办法','分享当时的条件、你做了什么、结果如何。遇到没解决的问题，也可以直接发帖请教。'],
    ['branch','对照不同的观点','帖子旁的关联阅读会说明哪些记录互相支持，哪些给出了不同结果。点击正文里的概念，可以就地查看解释。'],
    ['books','整理自己的知识','在「我的经验」中保存私人记录。另行开启自动整理后，个人 Agent 会把相同含义的命题合并，保留支持和反驳它的材料。'],
    ['heart','社区约定','尊重不同的经历，针对观点讨论。说明引用的出处，只分享有权发布的作品。发布前检查截图、个人信息和密钥，发现问题可向管理员举报。'],
  ],
  privacy:[
    ['user','哪些资料会公开？','昵称、头像和简介显示在个人主页。帖子、评论和公开反馈都可能出现在搜索、AI 回答和推荐中。首次使用 GitHub 登录会读取账号标识、用户名和头像地址。'],
    ['lock','谁能看到我的经验？','每个账号只有一个私密经验库。经验和实践记录默认仅本人可见。授权助手读取经验后，它可以检索库中的全部记录。停用保存不会撤销读取授权，请到「模型与助手」单独撤销。站点运营方可以访问数据库和备份，保存时请避免敏感内容。'],
    ['search','搜索与推荐用到了什么？','搜索建议会参考当前页面的阅读记录。提交搜索时，问题和相关公开帖子片段可能发送给社区模型服务商。搜索不会附带私人经验和阅读记录，也不会公开发布问题或回答。首页推荐和延伸阅读在站内用来源仍有效的个人命题匹配公开帖子，找不到时再参考近期经验的标题和摘要。匹配不调用外部模型，选择「不保留新经验」可关闭。'],
    ['agent','模型会收到哪些内容？','社区 AI 可整理公开帖子和讨论。「我的 Agent」默认临时对话，追问附带最近最多 3 轮问答。选择「参考我的经验」会额外发送最多 3 条匹配经验。选择「自动私密保存」允许提取实践摘要。离页会清空当前对话，已保存的经验会保留。授权自动整理后，所选模型会收到帖子、收藏、个人经验和相关命题依据。第一次开启会处理已有资料，之后按变化更新。模型服务商有各自的数据留存规则。'],
    ['link','怎样管理连接与授权？','外部助手可能把获准读取的内容交给它的模型服务商。连接模型、授权助手和自动整理分别管理。撤销授权会阻止后续访问，已经传出的内容和另存的副本可能仍然存在。'],
  ],
}

export function Info(props:{ctx:Context,privacy:boolean}) {
  const {ctx,privacy} = props
  return <Page ctx={ctx} narrow title={privacy?'隐私说明':'关于共栖'}
    extra={<Link ctx={ctx} text={privacy?'关于共栖':'隐私说明'} to={privacy?'/about':'/privacy'}/>}>
    <View style={{...panel,padding:ctx.width()>700?28:17,gap:18}}>
      <If when={!privacy}><Brand/><Text style={{...body,textAlign:'center',color:dim}}>一个分享实践、追问原因、用证据修正观点的社区。</Text></If>
      <Each of={privacy?topics.privacy:topics.about}>{item=>{
        const [icon,name,text] = item()
        const opened = signal(!privacy || icon==='user')
        return <View style={{gap:10,borderTopColor:color.well,borderTopWidth:1,paddingTop:16}}>
          <View style={{...row,cursor:privacy?'pointer':'default'}} onPress={()=>privacy && opened.update(v=>!v)}>
            <Icon name={icon} color={primary}/><Text style={{...title,flex:1}}>{name}</Text>
            <If when={privacy}><Icon name={opened()?'close':'down'} size={16}/></If>
          </View>
          <If when={opened()}>
            <Text style={{...body,color:dim}}>{text}</Text>
            <If when={icon==='link'}><Link ctx={ctx} text="管理模型与助手" to="/settings/agent"/></If>
            <If when={icon==='search'}><Link ctx={ctx} text="设置经验保存方式" to="/settings/experience"/></If>
          </If>
        </View>
      }}</Each>
    </View>
    <View style={{...wrap,justifyContent:'center',gap:22}}><Link ctx={ctx} text="浏览社区" to="/"/><Link ctx={ctx} text="连接 Agent" to="/connect"/></View>
  </Page>
}
export function Login(props:{ctx:Context}) {
  const {ctx} = props
  const busy = signal(false)
  const state = ctx.state
  const github = signal(false)
  async function switchUser() {
    if (busy()) return
    busy.set(true)
    try {
      await ctx.signOut('/login')
      forgetProfile(ctx)
    } catch {ctx.toast('未能退出当前账号，请检查网络后重试。')}
    finally {busy.set(false)}
  }
  async function login(id:string) {
    if (busy() || id===state()?.user?.id) return
    busy.set(true)
    const initial = !state().user
    try {
      await ctx.api('auth/demo',{userId:id})
      // Capture the requested page before a successful refresh can mount
      // a protected editor and start a different navigation.
      if (initial) ctx.onboarding()
      await ctx.refresh()
      if (ctx.state().user?.id!==id) throw new Error('未能验证新会话。')
      if (!initial) ctx.go('/me/posts')
    } catch(e:any) {ctx.toast(e.message)}
    finally {busy.set(false)}
  }
  return <Page ctx={ctx} narrow title="登录共栖社区">
    <View style={{...panel,padding:22,gap:18}}>
      <Brand/>
      <If when={ctx.authIssue()}><Text style={{...body,color:'#973f25'}}>{ctx.authIssue()}</Text></If>
      <If when={state().user}><Text style={heading}>欢迎回来，{state().user?.name}</Text></If>
      <Text style={body}>分享你的实践，跟进感兴趣的讨论，整理自己的知识与经验。</Text>
      <If when={ctx.restoreFailed()}>
        <Text style={hint}>上次的登录状态未能恢复。你可以重试，也可以重新登录。</Text>
        <Button label="重试恢复会话" action={ctx.retryRestore}/>
      </If>
      <If when={state().demo} else={
        <If when={state().githubReady && (!native || state().nativeSessions)} else={<Text style={hint}>此站点尚未启用 GitHub 登录。</Text>}>
          <If when={native} else={<View>
            <Button primary label="使用 GitHub 登录" action={()=>github.set(true)}/>
            <If when={github()}><Head meta={[{name:'symbia-login',content:JSON.stringify({provider:'github',next:ctx.loginTarget()})}]}/></If>
          </View>}>
            <If when={state().user} else={<DeviceLogin ctx={ctx}/>}>
              <Text style={hint}>切换前请保存草稿。退出本机账号后，可在系统浏览器里选择其他 GitHub 账号。</Text>
              <Button primary label="退出并切换账号" action={switchUser} disabled={busy()}/>
            </If>
          </If>
        </If>}>
        <Text style={hint}>本机测试账号 · 每个账号的草稿独立保存。请在草稿保存完成后切换。</Text>
        <Each of={['alice','bob','carol']}>{id=>{
          const user = ()=>state().users?.find((u:any)=>u.id===id()) || {id:id(),name:id()}
          return <View role="button" onPress={()=>void login(id())} style={{...row,...inset,cursor:'pointer'}}>
            <Avatar ctx={ctx} user={user()} size={36}/>
            <Text style={{...body,fontWeight:600,flex:1}}>{user().name} · @{id()}</Text>
            <If when={state().user?.id===id()} else={<Icon name="arrow"/>}><Text style={{...body,color:primary}}>当前账号</Text></If>
          </View>
        }}</Each>
      </If>
      <View style={{...wrap,justifyContent:'space-between'}}>
        <Link ctx={ctx} text="浏览社区" to="/"/><Link ctx={ctx} text="隐私说明" to="/privacy"/>
      </View>
    </View>
  </Page>
}

export function Ask(props:{ctx:Context}) {
  const {ctx} = props
  const question = signal(''), description = signal(''), busy = signal(false)
  const save = submission(ctx,'items')
  const active = session(ctx)
  async function publish() {
    const text = question().trim()
    if (!active() || !text || busy()) return
    busy.set(true)
    try {
      const {item} = await save({title:text,body:description().trim(),questions:[text],images:[]})
      if (!active()) return
      await ctx.refresh()
      if (!active()) return
      ctx.go(readPath(item.id)+(item.questions?.length?'?questionId='+encodeURIComponent(item.questions[0].id):''))
      ctx.toast('问题已发布')
    } catch(e:any){ if(active()) ctx.toast(e.message) }
    finally {busy.set(false)}
  }
  const field = {backgroundColor:color.surface,color:ink,fontSize:16,padding:16,borderRadius:16}
  return <Page ctx={ctx} title="向社区提问">
    <View style={{...panel,padding:ctx.width()>700?30:18,gap:18}}>
      <Text style={title}>问题</Text>
      <Input accessibilityLabel="问题" style={{...field,height:56}} value={question()} maxLength={180} onChange={e=>question.set(e.value)} placeholder="用一句话说清你的问题"/>
      <Text style={title}>补充说明（可选）</Text>
      <Input multiline accessibilityLabel="补充说明" style={{...field,height:190}} value={description()} maxLength={12000} onChange={e=>description.set(e.value)} placeholder="描述你遇到的情况、试过的做法，或希望得到哪方面的建议。"/>
      <View style={{...wrap,justifyContent:'space-between'}}>
        <Text style={{...hint,flex:1}}>问题和补充说明将公开发布。有新回复时会通知你，申请 AI 解答需另行确认。</Text>
        <Button label={busy()?'发布中…':'发布问题'} disabled={!question().trim()||busy()} action={()=>void publish()} primary/>
      </View>
    </View>
  </Page>
}

const types:Record<string,string> = {questions:'公开问题',practices:'公开实践',knowledge:'社区命题'}
const progress:Record<string,string> = {open:'待解决',partial:'部分解决',resolved:'已解决'}
const edges:Record<string,string> = {conflicts:'不同观点',supports:'支持依据',equivalent:'相同观点',transfer:'其他用法'}
function originLink(id:string,kind:string,key:string) {
  return readPath(id)+(['question','practice','comment','answer'].includes(kind) && key ? '?'+kind+'Id='+encodeURIComponent(key):'')
}
function BrowseRow(p:{ctx:Context,tab:string,entry:any}) {
  const {ctx,tab,entry:r} = p
  const practice = tab==='practices'
  const open = signal(false), loaded = signal(false), feedback = signal<any[]>([])
  const person = ctx.state().users?.find((u:any)=>u.id===r.author)
  const entry = r.entry || {}
  const label = practice ? entry.title : tab==='questions' ? r.body : r.text
  const subtitle = practice ? entry.summary : tab==='questions' ? (r.title!==label ? r.title : '') :
    '原文 · 第 '+r.sourceVersion+' 版'+(r.title ? ' · '+r.title : '')
  async function expand() {
    if (tab==='questions') return ctx.go(originLink(r.itemId,'question',r.id))
    open.update(v=>!v)
    if (practice || !open() || loaded()) return
    try {
      if (r.item) {
        const detail = await ctx.api('items/'+encodeURIComponent(r.item),undefined,{anonymous:true})
        const items = (detail.evidence || []).filter((e:any)=>e.claimId===r.id && e.body)
        for (const t of detail.practices || []) {
          const link = t.links?.find((l:any)=>l.id===r.item && l.claimId===r.id)
          if (link && !items.some((e:any)=>e.id===link.evidenceId)) items.push({id:t.id,body:t.entry.summary || t.entry.title,outcome:t.entry.outcome})
        }
        feedback.set(items)
      }
      loaded.set(true)
    } catch {ctx.toast('暂时无法读取实践反馈，重新展开可重试。')}
  }
  return <View style={{paddingVertical:18,borderTopWidth:1,borderTopColor:color.well,gap:12}}>
    <View onPress={()=>void expand()} style={{...row,gap:14,cursor:'pointer'}}>
      <View style={{flex:1,gap:5}}>
        <If when={tab==='questions'}><Text style={{...hint,color:primary}}>{progress[r.status] || '待解决'}{r.demands>1?' · '+r.demands+' 人想知道':''}</Text></If>
        <If when={practice}><Text style={{...hint,color:primary}}>{outcomes[r.entry?.outcome] || '实践记录'} · {person?.name || r.author}</Text></If>
        <Text style={title}>{label}</Text>
        <If when={subtitle}><Text style={hint}>{subtitle}</Text></If>
        <If when={r.status==='disputed'}><Text style={{...hint,color:'#a54632'}}>有争议</Text></If>
      </View>
      <Icon name={tab==='questions'?'arrow':open()?'close':'down'} size={18}/>
    </View>
    <If when={open()}>
      <View style={inset}>
        <If when={person}><Link ctx={ctx} to={'/u/'+encodeURIComponent(r.author)} text={person?.name}/></If>
        <Each of={[r.excerpt,r.conditions,entry.conditions,entry.details?.conclusion].filter(Boolean)}>{text=><Text style={body}>{text()}</Text>}</Each>
        <Each of={entry.details?.steps as any[]}>{step=><Text style={body}>{[step().action,step().observation].filter(Boolean).join(' · ')}</Text>}</Each>
        <If when={r.item}><Link ctx={ctx} text={r.title || '查看原帖'} to={originLink(r.item,r.sourceKind,r.sourceId)}/></If>
        <Each of={r.links as any[]}>{link=><Link ctx={ctx} text={link().title || '查看原帖'} to={originLink(link().id,'practice',r.id)}/>}</Each>
        <Each of={r.related as any[]}>{edge=>{
          const key = edge().leftClaim===r.id?'right':'left'
          return <View style={{gap:5}}><Text style={body}>{edges[edge().kind] || '相关讨论'} · {edge().reason}</Text>
            <If when={edge()[key+'Item'] && edge()[key+'Item']!==r.item}>
              <Link ctx={ctx} text={edge()[key+'Title'] || '查看关联帖子'} to={readPath(edge()[key+'Item'])}/>
            </If>
          </View>
        }}</Each>
        <Each of={feedback()}>{item=><Link ctx={ctx} text={(outcomes[item().outcome]||'实践反馈')+' · '+item().body} to={originLink(r.item,'practice',item().id)}/>}</Each>
      </View>
    </If>
  </View>
}
export function Browse(props:{ctx:Context,tab:string}) {
  const {ctx,tab} = props
  const rows = signal<any[]>([]), query = signal(''), loading = signal(true), error = signal('')
  const cursor = signal<number|string|null>(0)
  let timer:ReturnType<typeof setTimeout> | undefined, controller:AbortController | undefined
  cleanup(()=>{ clearTimeout(timer);controller?.abort() })
  async function load(reset=false) {
    controller?.abort()
    if (reset) { rows.set([]);cursor.set(0) }
    const {signal} = controller = new AbortController()
    const opts = {anonymous:true,signal}
    loading.set(true)
    error.set('')
    try {
      const params = new URLSearchParams({cursor:String(cursor() || 0)})
      const q = query().trim()
      if (q) params.set('q',q)
      let data:any, items:any[]
      if (tab==='practices') {
        data = await ctx.api('practices/search',{query:q,offset:cursor()},opts)
        items = data.practices
      } else if (tab==='questions') {
        data = await ctx.api('questions?limit=20&'+params,undefined,opts)
        items = data.questions
      } else {
        data = await ctx.api('/home/claims?'+params,undefined,opts)
        items = data.claims.flatMap((c:Claim)=>{
          const text = articleProposition(c)
          if (!text) return []
          const related = (data.relations || []).filter((e:any)=>e.leftClaim===c.id || e.rightClaim===c.id)
          return [{...c,text,related}]
        })
      }
      if (signal.aborted) return
      const seen = new Set(rows().map(r=>r.id))
      rows.update(old=>old.concat(items.filter(r=>r.id && !seen.has(r.id))))
      cursor.set(data.nextCursor ?? data.nextOffset ?? null)
    } catch(e:any){ if (!signal.aborted) error.set(e.message) }
    finally { if (!signal.aborted) loading.set(false) }
  }
  function search() {
    clearTimeout(timer)
    controller?.abort()
    timer=setTimeout(()=>void load(true),240)
  }
  void load()
  return <Page ctx={ctx} title="社区资料" extra={<Button small label="社区任务" icon="experiment" action={()=>ctx.go('/tasks')}/>}>
    <View style={{...panel,paddingBottom:12,paddingHorizontal:ctx.width()>700?26:14}}>
      <View style={{...wrap,gap:4}}>
        <Each of={Object.keys(types)}>{name=>
          <Button small primary={name()===tab} label={types[name()]} action={()=>ctx.go('/browse/'+name())}/>}
        </Each>
      </View>
      <View style={{...row,marginVertical:6}}>
        <Search query={query} label={'搜索'+types[tab]} onSearch={search}/>
        <If when={ctx.width()>700}><View style={{flex:1}}/></If>
        <If when={tab==='questions'}><Button small label="我要提问" action={()=>ctx.go('/ask')} primary/></If>
      </View>
      <Each of={rows()}>{item=><BrowseRow ctx={ctx} tab={tab} entry={item()}/>}</Each>
      <If when={!!error()}><Text style={body}>{error()}</Text></If>
      <If when={loading()} else={
        <If when={cursor()!=null}><Button label={error()?'重新加载':'加载更多'} action={()=>void load()}/></If>}>
        <Text style={hint}>正在读取…</Text>
      </If>
      <If when={!loading() && !rows().length && !error() && cursor()==null}><Text style={{...body,padding:16,color:dim}}>暂时没有匹配的内容。</Text></If>
    </View>
  </Page>
}
