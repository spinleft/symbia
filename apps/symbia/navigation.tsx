import {computed, Image, Scroll, signal, Text, View, windowSize} from 'nsh'
import {Input} from 'nsh/base'
import {native,type Context} from './core'
import {catalog} from './feed'
import {matchPosts, suggestions, notices} from './domain/search'
import {Avatar, color, center, Icon, rounded, row} from './ui'
import { Inbox } from './inbox/index'
import logo from './icons/mark.svg'

const account = [['user','个人空间','/me/posts'],['page','草稿箱','/me/drafts'],['book','我的经验','/me/experiences'],['link','连接 Agent','/connect'],
  ['settings','设置','/settings'],['pulse','社区管理','/admin'],['info','关于共栖','/about']]
const small = (ctx:Context)=>ctx.width()<=700
const gutter = (ctx:Context)=>small(ctx)?16:ctx.width()<=1110?18:Math.max(ctx.width()*.0245,(ctx.width()-1740)/2)
export const headerHeight = (ctx:Context)=> small(ctx)?122:ctx.width()<=1110?80:88
const searchWidth = (ctx:Context)=>small(ctx)?Math.max(1,ctx.width()-32):ctx.width()<=1110?ctx.width()-452:Math.min(610,ctx.width()*.43)
const offset = (ctx:Context)=>small(ctx)?16:ctx.width()<=1110?158:(ctx.width()-searchWidth(ctx))/2

function MenuItem(p:{label:string,icon:string,action:()=>void,selected?:boolean}) {
  return <View onPress={p.action} role="button" accessibilityLabel={p.label} hoverStyle={{backgroundColor:'#f4f2ff'}}
    style={{...row,gap:12,borderRadius:14,paddingHorizontal:14,height:44,cursor:'pointer',backgroundColor:p.selected?color.lavender:'#ffffff'}}>
    <Icon name={p.icon} size={18} color={p.selected?color.primary:color.dim}/>
    <Text style={{fontSize:15,color:color.ink,flex:1,numberOfLines:1}}>{p.label}</Text>
  </View>
}
export function Header(props:{ctx:Context}) {
  const {ctx} = props
  const posts = computed(()=>catalog(ctx.state()))
  const picks = computed(()=>suggestions(posts(),ctx.recent().map(id=>posts().find(p=>p.id===id)).filter(Boolean)))
  const shuffled = signal(0)
  const current = computed(()=>picks().length?[...picks().slice(shuffled()),...picks().slice(0,shuffled())]:[])
  const mobile = ()=>small(ctx)
  const placeholder = computed(()=>{
    const text = current()[0] || '搜索社区内容'
    const limit = Math.max(6, Math.floor((searchWidth(ctx)-117)/15))
    const characters = Array.from(text)
    return characters.length > limit ? characters.slice(0,limit-1).join('') + '…' : text
  })
  const unread = ()=>ctx.state()?.notificationUnread ?? ctx.state()?.notifications?.filter((n:any)=>!n.read).length ?? 0
  const home = ()=>ctx.page().path==='/'
  const toggle = (what:string)=>ctx.menu.update(s=>s===what?'':what)
  const menu = ()=>ctx.menu()
  const search = ()=>menu()==='search'
  const values = computed(()=>ctx.query().trim() ? matchPosts(ctx.query(),posts()).slice(0,5) : [])
  const submit = async (raw:string)=>{
    const q = raw.trim() || current()[0]
    if (!q) { ctx.menu.set('search'); return }
    ctx.query.set(q)
    const matches = matchPosts(q,posts())
    const pending = {status:'loading',items:matches,blocks:[],q}
    ctx.result.set(pending)
    ctx.go('/search')
    try {
      const data = await ctx.api('/home/answer',{q},{anonymous:true})
      if (ctx.result()===pending) ctx.result.set({...data,q})
    } catch (err:any) {
      if (ctx.result()===pending) ctx.result.set({status:err?.reason || 'offline',q,items:matches,blocks:[]})
    }
  }
  const inputTop = ()=>mobile()?64:(headerHeight(ctx)-52)/2
  const orderRight = ()=>gutter(ctx)+(mobile()?164:ctx.width()<=1110?182:206)
  return <View style={{height:headerHeight(ctx),zIndex:10,flexShrink:0}}>
    <If when={!!menu()}>
      <View onPress={()=>ctx.menu.set('')} style={{position:'absolute',left:0,top:0,width:ctx.width(),height:windowSize().height}}/>
    </If>
    <View style={{...row,height:mobile()?60:headerHeight(ctx),paddingHorizontal:gutter(ctx),justifyContent:'space-between'}}>
      <View accessibilityLabel="共栖 Symbia 首页" role="link" style={{...row,gap:mobile()?6:10,cursor:'pointer'}}
        onPress={()=>{ctx.go('/');ctx.query.set('');void ctx.refresh()}}>
        <Image src={logo} style={{width:mobile()?31:40,height:mobile()?31:40}}/>
        <If when={ctx.width()>382 || !home()}>
          <Text style={{fontSize:mobile()?21:25,fontWeight:650,letterSpacing:-.9,color:'#171623'}}>Symbia</Text>
        </If>
      </View>
      <View style={{...row,gap:mobile()?9:ctx.width()<=1110?12:16}}>
        <If when={home()}>
          <View role="button" accessibilityLabel="帖子排序" onPress={()=>toggle('order')} style={{...row,gap:5,cursor:'pointer',height:38}}>
            <Icon name="sort" size={19}/><Text style={{color:'#423f50',fontWeight:600,fontSize:14}}>{ctx.order()}</Text>
            <Icon name="down" size={13}/>
          </View>
        </If>
        <If when={!/^\/(new|edit|draft)\b/.test(ctx.page().path)}><View role="button" onPress={()=>ctx.go('/new')} hoverStyle={{backgroundColor:'#533dbb'}}
          style={{...row,cursor:'pointer',gap:5,height:mobile()?36:44,backgroundColor:color.primary,borderRadius:26,paddingHorizontal:mobile()?12:18}}>
          <Icon name="plus" size={20} color="#ffffff"/>
          <Text style={{fontSize:mobile()?14:15,fontWeight:600,color:'#ffffff'}}>发布</Text>
        </View></If>
        <View role="button" accessibilityLabel="消息通知" style={{...center,height:36,width:25,cursor:'pointer'}} onPress={()=>small(ctx)?ctx.go('/notifications'):toggle('bell')}>
          <Icon name="bell" size={21} color="#423f50"/>
          <If when={unread()>0}>
            <View style={{...center,position:'absolute',right:-7,top:0,backgroundColor:color.primary,borderRadius:11,minWidth:16,height:16}}>
              <Text style={{fontSize:10,fontWeight:650,color:'#ffffff'}}>{unread()}</Text>
            </View>
          </If>
        </View>
        <View role="button" accessibilityLabel="个人空间" onPress={()=>toggle('profile')}
          style={{...center,backgroundColor:color.lavender,cursor:'pointer',width:mobile()?36:42,height:mobile()?36:42,borderRadius:24}}>
          <If when={ctx.state()?.user?.avatar} else={<Icon name="user" size={22} color="#45337b"/>}>
            <Avatar ctx={ctx} user={ctx.state().user} size={mobile()?36:42}/>
          </If>
        </View>
      </View>
    </View>
    <View style={{...row,position:'absolute',left:offset(ctx),top:inputTop(),width:searchWidth(ctx),height:mobile()?46:52,borderRadius:28,
      backgroundColor:search()?'#ffffff':color.well,borderWidth:2,borderColor:search()?color.primary:color.well,paddingLeft:18,paddingRight:10,gap:11}}>
      <Icon name="search" size={21} color="#4c4c5d"/>
      <Input testID="search" accessibilityLabel="搜索社区内容" autoCorrect={false} maxLength={240}
        placeholder={placeholder()} value={ctx.query()}
        onFocus={()=>ctx.menu.set('search')} onChange={e=>{ctx.menu.set('search');ctx.query.set(e.value)}}
        onSubmit={e=>void submit(e.text)} returnKeyType="search"
        style={{color:color.ink,placeholderColor:'#646374',flex:1,fontSize:15,height:40}}/>
      <View role="button" accessibilityLabel="搜索" onPress={()=>void submit(ctx.query())} style={{...center,cursor:'pointer',width:36,height:36}}>
        <Icon name="agent" color={color.primary} size={22}/>
      </View>
    </View>
    <If when={menu()==='profile' || menu()==='order'}>
      <View style={{...rounded,position:'absolute',right:menu()==='order'?orderRight():gutter(ctx),top:mobile()?56:headerHeight(ctx)-12,
        padding:8,width:menu()==='order'?136:192,boxShadow:'0 6px 24px #29234626'}}>
        <If when={menu()==='profile'} else={
          <Each of={['推荐','最新','热门']}>{label=>
            <MenuItem icon={ctx.order()===label()?'check':'sort'} label={label()} selected={ctx.order()===label()}
              action={()=>{ctx.order.set(label());ctx.menu.set('')}}/>}
          </Each>}>
          <If when={ctx.state()?.demo && ctx.state()?.user}><MenuItem icon="user" label="切换测试账号" action={()=>ctx.go('/login')}/></If>
          <If when={native && ctx.state()?.nativeSessions && ctx.state()?.githubReady && ctx.state()?.user}>
            <MenuItem icon="user" label="切换账号" action={()=>ctx.go('/login')}/>
          </If>
          <If when={!ctx.state()?.user}><MenuItem icon="user" label="登录" action={()=>ctx.go('/login')}/></If>
          <Each of={account.filter(a=>a[2]!=='/admin'||ctx.state()?.user?.role==='admin')}>{a=>
            <MenuItem icon={a()[0]} label={a()[1]} action={()=>ctx.go(a()[2])}/>}
          </Each>
        </If>
      </View>
    </If>
    <If when={menu()==='bell'}>
      <View style={{position:'absolute',right:gutter(ctx)+42,top:headerHeight(ctx)-10,width:420,height:Math.max(200,Math.min(540,windowSize().height-headerHeight(ctx)-18))}}>
        <Inbox ctx={ctx} compact/>
      </View>
    </If>
    <If when={search()}>
      <View style={{...rounded,position:'absolute',left:offset(ctx),top:headerHeight(ctx)-9,width:searchWidth(ctx),padding:12,boxShadow:'0 6px 24px #29234626'}}>
        <View style={{...row,paddingLeft:12,paddingRight:6,gap:14,height:36}}>
          <Text style={{color:color.primary,fontSize:14,fontWeight:600,flex:1}}>{ctx.query()?'让 AI 结合社区帖子回答':'猜你想搜'}</Text>
          <If when={!ctx.query() && current().length>4}><Text onPress={()=>shuffled.update(v=>(v+4)%current().length)} style={{color:color.dim,cursor:'pointer',fontSize:13}}>换一批</Text></If>
          <View accessibilityLabel="收起搜索" onPress={()=>{ctx.menu.set('');ctx.query.set('')}} style={{padding:6,cursor:'pointer'}}><Icon name="close"/></View>
        </View>
        <If when={ctx.query().trim()} else={
          <View>
            <Each of={current().slice(0,4)}>{q=><MenuItem icon="trend" label={q()} action={()=>void submit(q())}/>}</Each>
            <MenuItem icon="books" label="浏览社区资料" action={()=>ctx.go('/browse/questions')}/>
          </View>}>
          <MenuItem icon="agent" label={ctx.query()} action={()=>void submit(ctx.query())} selected/>
          <Each of={values() as any[]}>{hit=><MenuItem label={hit().title} icon="search" action={()=>ctx.go('/read/'+encodeURIComponent(hit().id))}/>}</Each>
        </If>
        <If when={ctx.state()?.localSearchModel}><Text style={{fontSize:12,color:color.dim,padding:10}}>社区搜索使用 {ctx.state()?.localSearchModel}，仅发送问题和相关公开帖子摘录。</Text></If>
      </View>
    </If>
  </View>
}

export function Results(props:{ctx:Context}) {
  const {ctx} = props
  const result = ()=>ctx.result() || {}
  const items = ()=>result().items || []
  return <Scroll style={{flex:1}}>
    <View style={{width:'100%',maxWidth:900,alignSelf:'center',padding:16,gap:16}}>
      <View style={{...row,gap:16}}>
        <View role="button" accessibilityLabel="返回" onPress={ctx.back} style={{cursor:'pointer'}}><Icon name="back"/></View>
        <Text style={{fontSize:22,fontWeight:650,color:color.ink,flex:1}}>{result().q || '搜索社区内容'}</Text>
      </View>
      <View style={{...rounded,padding:22,gap:14}}>
        <View style={{...row,gap:8}}><Icon name="agent" color={color.primary}/><Text style={{color:color.primary,fontSize:17,fontWeight:600}}>社区 AI 回答</Text></View>
        <If when={!result().blocks?.length}><Text style={{color:color.dim,fontSize:15}}>{(notices as Record<string,string>)[result().status==='limited' && result().limitReason ? result().limitReason : result().status] || '在上方输入问题，查找相关帖子。'}</Text></If>
        <Each of={result().blocks as any[]}>{block=><View style={{gap:6}}>
          <Text style={{color:color.ink,fontSize:16,lineHeight:28}}>{block().body}</Text>
          <Each of={block().citations as number[]}>{n=>
            <If when={items()[n()-1]}><Text style={{fontSize:14,color:color.primary,cursor:'pointer'}} onPress={()=>ctx.go('/read/'+encodeURIComponent(items()[n()-1].id))}>{n()}. {items()[n()-1]?.title}</Text></If>}
          </Each>
        </View>}</Each>
      </View>
      <Text style={{color:color.ink,fontSize:18,fontWeight:600}}>相关帖子 {items().length}</Text>
      <Each of={items() as any[]}>{item=>
        <View onPress={()=>ctx.go('/read/'+encodeURIComponent(item().id))} style={{...rounded,padding:22,gap:8,cursor:'pointer'}}>
          <Text style={{fontSize:18,color:color.ink,fontWeight:600}}>{item().title}</Text>
          <Text style={{fontSize:15,color:color.dim,lineHeight:25,numberOfLines:3}}>{item().excerpt}</Text>
          <If when={item().advisory}><Text style={{color:'#97521c'}}>{item().advisory}</Text></If>
        </View>}
      </Each>
    </View>
  </Scroll>
}
