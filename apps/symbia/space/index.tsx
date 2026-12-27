import { Image, Scroll, signal, Text, View, type JSX, type Signal } from "nsh"
import type { Context } from "../core"
import { Avatar, Icon } from "../ui"
import landscape from "./landscape.svg"
import {
  Action, Disclosure, Empty, Search, Source, authorPath, body, card, date, dim, enc, heading, hint,
  ink, inset, lavender, marked, outcomes, primary, row, session, title,
} from "./shared"
import { byAuthor, Posts } from "./posts"
import { Drafts } from "./drafts"
import { Agent, Pending } from "./agent"
import { Experiences } from "./experiences"
import { Insights, propositionText } from "./insights"

const areas = [
  ["posts","我的帖子","edit"], ["drafts","草稿箱","page"], ["saved","我的收藏","bookmark"], ["knowledge","我的知识","books"],
  ["experiences","我的经验","book"], ["discoveries","我的发现","compass"],
  ["agent","我的 Agent","agent"], ["pending","待确认","inbox"],
]

function Badge(props:{count:number}) {
  return <View style={{backgroundColor:primary,paddingHorizontal:5,height:21,minWidth:21,
      borderRadius:12,alignItems:"center",justifyContent:"center"}}>
    <Text style={{color:"#fff",fontWeight:600,fontSize:12}}>{props.count}</Text>
  </View>
}
function Frame(props: {ctx:Context,profile:JSX.Element,children?:JSX.Element}) {
  const {ctx} = props
  const mobile = () => ctx.width() <= 880
  return <Scroll style={{flex:1}} contentStyle={{paddingTop:6,paddingBottom:36,paddingHorizontal:mobile()?11:24,
      alignItems:"center"}}>
    <View style={{width:"100%",maxWidth:mobile()?760:1180,flexDirection:mobile()?"column":"row",
        alignItems:mobile()?"stretch":"flex-start",gap:mobile()?14:Math.min(32,ctx.width()*.023)}}>
      <View style={{...card,position:mobile()?"relative":"sticky",top:0,paddingBottom:mobile()?0:13,
          width:mobile()?"100%":Math.min(292,Math.max(226,ctx.width()*.23))}}>
        {props.profile}
      </View>
      <View style={{flex:mobile()?"none":1,minWidth:0,gap:15}}>{props.children}</View>
    </View>
  </Scroll>
}

function Identity(props:{ctx:Context,user:any,tab?:string,count?:()=>number}) {
  const {ctx,tab} = props
  const own = !!tab, mobile = () => ctx.width() <= 880
  const circle = {...row,justifyContent:"center",width:35,height:35,borderRadius:20,backgroundColor:"#ffffffdf"} as const
  return <View>
    <View style={{backgroundColor:"#dfd8ff",height:mobile()?106:undefined,aspectRatio:mobile()?"auto":420/184}}>
      <Image src={landscape} style={{position:"absolute",width:"100%",height:"100%",objectFit:"cover"}}/>
      <View style={{...row,padding:13,gap:10}}>
        <View role="button" accessibilityLabel="返回" onPress={() => ctx.back()} style={circle}>
          <Icon name="back" size={19} color="#393552"/>
        </View>
        <View style={{flexGrow:1}}/>
        <If when={mobile() && own}>
          <View role="button" accessibilityLabel="我的 Agent" onPress={() => ctx.go("/me/agent")}
              style={{...circle,width:84,gap:4,backgroundColor:tab==="agent"?primary:"#ffffffdf"}}>
            <Icon name="agent" size={16} color={tab==="agent"?"#fff":primary}/>
            <Text style={{fontSize:13,fontWeight:600,color:tab==="agent"?"#fff":ink}}>Agent</Text>
          </View>
          <View role="button" accessibilityLabel="待确认" onPress={() => ctx.go("/me/pending")}
              style={{...circle,backgroundColor:tab==="pending"?primary:"#ffffffdf"}}>
            <Icon name="inbox" size={18} color={tab==="pending"?"#fff":"#393552"}/>
            <If when={!!props.count?.()}>
              <View style={{position:"absolute",top:-6,right:-7}}><Badge count={props.count!()}/></View>
            </If>
          </View>
        </If>
        <If when={own}>
          <View role="button" accessibilityLabel="设置" onPress={() => ctx.go("/settings")} style={circle}>
            <Icon name="settings" size={19} color="#393552"/>
          </View>
        </If>
      </View>
    </View>
    <View style={{alignItems:"center",flexDirection:mobile()?"row":"column",marginTop:mobile()?-31:-43,
        marginHorizontal:17,gap:mobile()?12:7,marginBottom:8}}
        onPress={own?() => ctx.go(authorPath(props.user.id)):undefined}
        accessibilityLabel={own?"查看我的公开主页":props.user.name}>
      <View style={{borderRadius:46,padding:4,backgroundColor:"#fff",boxShadow:"0 4px 14px #372e6715"}}>
        <Avatar ctx={ctx} user={props.user} size={76}/>
      </View>
      <View style={{paddingTop:mobile()?28:0,alignItems:mobile()?"flex-start":"center",flexShrink:1}}>
        <Text style={{...heading,fontSize:mobile()?20:23,numberOfLines:1}}>{props.user.name || props.user.id}</Text>
        <Text style={{...hint,fontSize:14}}>{"@"+props.user.id}</Text>
      </View>
    </View>
    <If when={props.user.bio}>
      <Text style={{...hint,marginHorizontal:20,marginBottom:6,textAlign:mobile()?"left":"center",numberOfLines:own?2:undefined}}>
        {props.user.bio}
      </Text>
    </If>
  </View>
}

function Sidebar(props: {ctx:Context,tab:string,removed:Signal<string[]>}) {
  const {ctx,tab,removed} = props
  const count = ctx.pendingCount
  const mobile = () => ctx.width()<=880, compact = () => ctx.width()<=700
  const user = signal(ctx.state().user)
  const active = session(ctx)
  ctx.api("/home/profile").then(({user:profile}) => {
    if (active() && profile?.id === user().id) user.set(profile)
  }).catch(() => {}) // The account snapshot still supplies the name and avatar.
  function total(key:string) {
    const state = ctx.state()
    if (key==="saved") return state.marks.filter((m:any) => m.kind==="bookmark").length - removed().length
    if (key==="posts") return state.ownPostCount ?? byAuthor(state.items,user().id).length
    return count()
  }
  return <View>
    <Identity ctx={ctx} user={user()} tab={tab} count={count}/>
    <View style={{...row,justifyContent:"center",gap:mobile()?9:22,marginBottom:mobile()?1:10}}>
      <Action text="我的关注" press={() => ctx.go("/people/following")}/>
      <Action text="关注者" press={() => ctx.go("/people/followers")}/>
      <If when={mobile()}>
        <Action text="草稿箱" icon="page" active={tab==="drafts"} press={()=>ctx.go("/me/drafts")}/>
      </If>
    </View>
    <View style={{flexDirection:mobile()?"row":"column",marginHorizontal:mobile()?6:14,gap:mobile()?0:4}}>
      <Each of={mobile()?areas.filter(([key])=>!["agent","pending","drafts"].includes(key)):areas}>{area =>
        <View style={{flex:mobile()?1:"none"}}>
          <If when={area()[0]==="agent"}>
            <View style={{backgroundColor:"#ebebf5",height:1,marginVertical:10,marginHorizontal:14}}/>
          </If>
          <View role="button" accessibilityLabel={area()[1]} accessibilityState={{selected:area()[0]===tab}}
              onPress={() => { if (area()[0]!==tab) ctx.go("/me/"+area()[0]) }}
              hoverStyle={{backgroundColor:"#28204f0d"}}
              style={{...row,justifyContent:mobile()?"center":"flex-start",gap:mobile()?5:12,height:46,
                paddingHorizontal:mobile()?1:17,borderRadius:mobile()?0:24,
                backgroundColor:area()[0]===tab&&!mobile()?lavender:"transparent"}}>
            <If when={!compact()}>
              <Icon name={area()[2]} size={mobile()?16:20}
                  color={area()[0]===tab||area()[0]==="agent"?primary:"#474457"}/>
            </If>
            <Text style={{fontSize:mobile()?14:15,fontWeight:area()[0]===tab?650:530,color:area()[0]===tab?primary:"#474457"}}>
              {compact()?area()[1].replace(/^我的/,""):area()[1]}
            </Text>
            <If when={!mobile()}><View style={{flexGrow:1}}/></If>
            <If when={area()[0]==="experiences"}><Icon name="lock" size={14} color={dim}/></If>
            <If when={!compact() && ["posts","saved"].includes(area()[0])}>
              <Text style={{...hint,color:area()[0]===tab?primary:dim}}>{total(area()[0])}</Text>
            </If>
            <If when={area()[0]==="pending" && count()>0}><Badge count={count()}/></If>
            <If when={mobile() && area()[0]===tab}>
              <View style={{position:"absolute",left:"13%",right:"13%",height:3,bottom:0,backgroundColor:primary,borderRadius:3}}/>
            </If>
          </View>
        </View>}
      </Each>
    </View>
  </View>
}

export function Space(props: {ctx:Context,tab:string}) {
  const {ctx,tab} = props
  const removed = signal<string[]>([])
  const page = areas.some(a => a[0]===tab)?tab:"posts"
  return <If when={ctx.state().user}
      else={<Empty message="登录后可查看个人内容" action="登录" press={() => ctx.go("/login")}/>}>
    <Frame ctx={ctx} profile={<Sidebar ctx={ctx} tab={page} removed={removed}/>}>
      <If when={page==="posts" || page==="saved"}>
        <Posts ctx={ctx} section={page==="saved"?"saved":"posts"} removed={removed}/>
      </If>
      <If when={page==="knowledge" || page==="discoveries"}><Insights ctx={ctx} library={page==="knowledge"}/></If>
      <If when={page==="experiences"}><Experiences ctx={ctx}/></If>
      <If when={page==="drafts"}><Drafts ctx={ctx}/></If>
      <If when={page==="agent"}><Agent ctx={ctx}/></If>
      <If when={page==="pending"}><Pending ctx={ctx}/></If>
    </Frame>
  </If>
}

function Follow(props:{ctx:Context,user:any,changed?:(delta:number)=>void}) {
  const {ctx,user,changed} = props
  const busy = signal(false), following = () => marked(ctx,"creator",user.id)
  async function change() {
    if (busy()) return
    if (!ctx.state().user) return ctx.go("/login")
    busy.set(true)
    const enabled = !following()
    try {
      await ctx.mark("creator",user.id,enabled)
      changed?.(enabled?1:-1)
      ctx.toast(enabled?"已关注":"已取消关注，可以重新关注")
    } catch (e:any) { ctx.toast(e.message) }
    finally { busy.set(false) }
  }
  return <If when={user.id===ctx.state().user?.id}
      else={<If when={user.canFollow!==false || following()}>
        <Action text={following()?user.follower?"互相关注":"已关注":"关注"} icon={following()?"check":"plus"}
          solid={!following()} active={following()} disabled={busy()} press={change}/>
      </If>}>
    <Action text="我的空间" icon="arrow" active press={() => ctx.go("/me/posts")}/>
  </If>
}

function Overview(props:{ctx:Context,data:any,posts:any[]}) {
  const {ctx,data,posts} = props
  const fans = signal(data.followers || 0)
  const total = () => posts.reduce((n,p) => n + (ctx.state().items.find((i:any) => i.id===p.id)?.likes ?? p.likes ?? 0),0)
  return <View style={{gap:12,paddingBottom:14}}>
    <Identity ctx={ctx} user={data.author}/>
    <View style={{...row,marginHorizontal:12}}>
      <Each of={["帖子","获赞","关注者"]}>{(label,i) =>
        <View style={{flex:1,alignItems:"center",gap:3,borderLeftWidth:i()?1:0,borderColor:"#efedf7"}}>
          <Text style={{...title,fontSize:19}}>{[posts.length,total(),fans()][i()]}</Text>
          <Text style={hint}>{label()}</Text>
        </View>}
      </Each>
    </View>
    <View style={{marginHorizontal:22}}>
      <Follow ctx={ctx} user={{...data.author,canFollow:data.canFollow}} changed={delta => fans.update(n => Math.max(0,n+delta))}/>
    </View>
  </View>
}

function PublicClaims(props:{ctx:Context,id:string,posts:any[]}) {
  const {ctx,id,posts} = props
  const points = signal<any[]>([]), active = session(ctx), status = signal("正在读取公开观点…")
  const failed = signal(false)
  async function load() {
    failed.set(false)
    try {
      const data = await ctx.api("/home/author?id="+enc(id)+"&insights=1")
      if (!active()) return
      const visible = (data.claims || []).filter((c:any) => posts.some(p => p.id===c.item) && propositionText(c))
      points.set(visible)
      status.set(visible.length?"AI 从公开帖子中整理，展开可核对原文和相关依据。":"暂时没有可从公开帖子中核对的观点。")
    } catch (e:any) { if (active()) { failed.set(true); status.set(e.message) } }
  }
  load()
  return <View style={{gap:14}}>
    <Text style={hint}>{status()}</Text>
    <If when={failed()}><Action text="重新加载" press={load}/></If>
    <Each of={points()}>{point =>
      <Disclosure title={propositionText(point())} meta={posts.find(p => p.id===point().item)?.title}>
        <Text style={body}>{point().excerpt}</Text>
        <Source ctx={ctx} item={point().item}/>
        <If when={point().conditions}><Text style={hint}>{point().conditions}</Text></If>
        <Each of={["support","refute"]}>{kind =>
          <Each of={(point()[kind()] || []) as any[]}>{entry =>
            <View style={inset}>
              <Text style={{...hint,color:kind()==="support"?"#177654":"#a52a36"}}>
                {kind()==="support"?"支持依据":"反驳依据"}
              </Text>
              <Text style={body}>{entry().reason || entry().excerpt}</Text>
              <If when={entry().reason && entry().excerpt}><Text style={hint}>{entry().excerpt}</Text></If>
              <Source ctx={ctx} item={entry().item} text={entry().title}/>
            </View>}
          </Each>}
        </Each>
      </Disclosure>}
    </Each>
  </View>
}

export function Author(props:{ctx:Context,id:string}) {
  const {ctx,id} = props
  const active = session(ctx), data = signal<any>(null), problem = signal(""), tab = signal("posts")
  async function load() {
    problem.set("")
    try {
      const result = await ctx.api("/home/author?id="+enc(id)+"&insights=0")
      if (active()) data.set({...result,posts:byAuthor(result.items,id)})
    } catch (err:any) { if(active()) problem.set(err.message) }
  }
  load()
  return <If when={data()} else={<Empty message={problem()||"正在读取个人主页…"} action={problem()?"重试":undefined} press={load}/>}>
    <Frame ctx={ctx} profile={<Overview ctx={ctx} data={data()} posts={data().posts}/>}>
      <Posts ctx={ctx} section="public" publicTab={tab} posts={data().posts}/>
      <If when={tab()==="trials"}>
        <If when={!data().practices?.length}><Empty message="还没有公开的实践记录。"/></If>
        <Each of={data().practices as any[]}>{trial =>
          <Disclosure title={trial().title || "实践记录"} description={trial().summary}
              meta={[outcomes[trial().outcome],date(trial().createdAt)].filter(Boolean).join(" · ")}>
            <If when={trial().conditions}><Text style={body}>{trial().conditions}</Text></If>
            <If when={trial().item}><Source ctx={ctx} item={trial().item} text={trial().itemTitle}/></If>
          </Disclosure>}
        </Each>
      </If>
      <If when={tab()==="points"}><PublicClaims ctx={ctx} id={id} posts={data().posts}/></If>
    </Frame>
  </If>
}

export function People(props:{ctx:Context,tab:string}) {
  const {ctx,tab} = props
  const active = session(ctx), people = signal<any[]>([]), query = signal(""), problem = signal(""), ready = signal(false)
  const visible = () => people().filter(p => (tab==="followers"?p.follower:p.following) &&
    (p.name+" @"+p.id).toLowerCase().includes(query().trim().toLowerCase()))
  async function load() {
    problem.set("")
    try {
      const data = await ctx.api("/home/people")
      if(active()) { people.set(data.people); ready.set(true) }
    } catch (err:any) { if(active()) problem.set(err.message) }
  }
  if (ctx.state().user) load()
  return <If when={ctx.state().user} else={<Empty message="请先登录" action="登录" press={() => ctx.go("/login")}/>}>
    <Scroll style={{flex:1}} contentStyle={{alignItems:"center",padding:14}}>
      <View style={{...card,padding:18,gap:15,width:"100%",maxWidth:820}}>
        <View style={row}>
          <View role="button" accessibilityLabel="返回" onPress={() => ctx.back()} style={{padding:5}}>
            <Icon name="back" size={19} color={ink}/>
          </View>
          <Text style={{...heading,fontSize:18}}>我的关注</Text>
          <View style={{flexGrow:1}}/>
          <Search query={query} label="搜索昵称或账号"/>
        </View>
        <View style={row}>
          <Action text={"我关注的 "+ctx.state().marks.filter((m:any) => m.kind==="creator").length}
              active={tab==="following"} press={() => ctx.go("/people/following")}/>
          <Action text={"关注我的 "+people().filter(p => p.follower).length}
              active={tab==="followers"} press={() => ctx.go("/people/followers")}/>
        </View>
        <If when={problem()}><Empty message={problem()} action="重试" press={load}/></If>
        <If when={ready() && !visible().length}>
          <Empty message={query()?"没有找到匹配的用户":tab==="followers"?"暂时还没有人关注你":"你还没有关注任何人"}/>
        </If>
        <Each of={visible()}>{p =>
          <View style={{...row,borderTopWidth:1,borderColor:"#ebebf5",paddingTop:14}}>
            <View style={{...row,flex:1,gap:12}} onPress={() => { if (p().canFollow) ctx.go(authorPath(p().id)) }}>
              <Avatar ctx={ctx} user={p()} size={46}/>
              <View style={{flex:1}}>
                <Text style={title}>{p().name}</Text>
                <Text style={hint}>{"@"+p().id}</Text>
                <If when={p().bio}><Text style={hint}>{p().bio}</Text></If>
              </View>
            </View>
            <Follow ctx={ctx} user={p()}/>
          </View>}
        </Each>
      </View>
    </Scroll>
  </If>
}
