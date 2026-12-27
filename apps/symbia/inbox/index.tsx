import { cleanup, computed, effect, Scroll, signal, Text, View } from "nsh"
import type { Context } from "../core"
import { Icon } from "../ui"
import { Action, card, date, dim, Empty, enc, heading, hint, ink, lavender, primary, readPath, row, session, soft } from "../space/shared"

type Notice = {
  id:string, text:string, title:string, read:boolean, itemId?:string, createdAt?:string,
  answerId?:string, questionId?:string, commentId?:string, practiceId?:string, glyph?:string, destination?:string,
}
type Props = {ctx:Context,compact?:boolean}
const tabs = ["全部","未读","互动","关注","助手与系统"]

function target(n:Notice) {
  if (n.destination && /^\/(?:me|settings)\/[a-z]+$/.test(n.destination)) return n.destination
  const key = (["commentId","answerId","questionId","practiceId"] as const).find(k=>n[k])
  return n.itemId ? readPath(n.itemId) + (key ? "?"+key+"="+enc(n[key]!) : "") : ""
}

function describe(n:Notice) {
  const label = (n.text || "内容更新").split(" · ")[0]
  const badge = (kind:string,glyph:string,background="#efebff",color=primary) => ({label,kind,glyph,background,color})
  if (n.destination) return badge("助手与系统",n.glyph || "agent")
  if (/关注的作者|关注的人/.test(label)) return badge("关注","user","#e1f4f0","#137569")
  if (/反馈|实践|反例|复验/.test(label)) return badge("互动","experiment","#fff1db","#a05913")
  if (n.commentId || /评论|回复|讨论/.test(label)) return badge("互动","comment")
  if (n.questionId || /解答|回答|问题/.test(label)) return badge("互动","chat","#e1effe","#2368a1")
  return badge("关注","edit","#fbe6ee","#ad4672")
}

// Actionable reminders reflect current conditions. They never add to the unread count.
function reminders(state:any, rule:any, pending:number) {
  const list:Notice[] = []
  const add = (text:string,title:string,destination:string,glyph:string) =>
    list.push({id:destination,text,title,destination,glyph,read:true})
  if(pending) add("有 "+pending+" 项内容待确认","查看助手准备的草稿和建议","/me/pending","inbox")
  if(state.hasAttemptAlerts) add("你试过的方法有更新","查看哪些实践需要重新验证","/me/discoveries","experiment")
  if(rule?.pausedForBudget) add("知识整理已暂停","本月额度不足，查看模型与预算","/settings/agent","clock")
  else if(rule?.error==="changed" || (rule?.connectionId && !rule.enabled))
    add("自动整理需要重新授权","模型配置已变化，查看当前权限","/settings/agent","lock")
  else if(rule?.lastStatus==="failed" || rule?.lastStatus==="uncertain")
    add("上次知识整理未完成","查看整理进度和原因","/me/agent","books")
  return list
}

function List(p:Props) {
  const {ctx,compact} = p
  const active = session(ctx), controller = new AbortController(), options = {signal:controller.signal}
  cleanup(()=>controller.abort())
  const small = () => compact || ctx.width()<510
  const rule = signal<any>(null), tab = signal("全部"), busy = signal(false)
  if(!compact) void ctx.api("/home/knowledge-rule",undefined,options).then(data=>{
    if(active()) rule.set(data)
  }).catch(()=>{})
  const unread = () => tab()==="未读"
  const latest = ():Notice[] => ctx.state().notifications || []
  const count = () => ctx.state().notificationUnread ?? latest().filter(n=>!n.read).length

  // The backend paginates unread and complete history separately. Merge read
  // acknowledgements across lists by ID, including requests already in flight.
  const page = () => ({
    next:signal<string | null>(ctx.state().noticeCursor), more:signal<Notice[]>([]),
    loading:signal(false), failed:signal(false),
  })
  const history = page(), unseen = page()
  // New notices can move the last row of the first page. Old cursors
  // would skip the displaced rows or keep a withdrawn notification visible.
  let anchor = ctx.state().noticeCursor
  effect(()=>{
    const cursor = ctx.state()?.noticeCursor
    if (cursor===anchor) return
    anchor = cursor
    for (const list of [history,unseen]) {
      list.next.set(cursor)
      list.more.set([])
      list.failed.set(false)
    }
  })
  const current = () => unread() ? unseen : history
  const knownRead = signal(new Set<string>())
  // The bell and full list can be open together. A read-all receipt in
  // either one also acknowledges older pages in the other one.
  const seen = (n:Notice) => n.read || knownRead().has(n.id) || count()===0
  const entries = computed(()=>{
    const found = new Map<string,Notice>()
    for(const n of [...latest(),...current().more(),...reminders(ctx.state(),rule(),ctx.pendingCount())]) {
      if(tab()==="全部" || (unread() ? !seen(n) : describe(n).kind===tab())) {
        if(!found.has(n.id)) found.set(n.id,n)
      }
    }
    return compact ? Array.from(found.values()).slice(0,4) : Array.from(found.values())
  })
  const moreAvailable = () => !compact && current().next() && tab()!=="助手与系统" &&
    (!unread() || count()>entries().length)
  async function loadMore() {
    const next = current(), before = next.next()
    if(!active() || !before || next.loading())return
    next.loading.set(true)
    next.failed.set(false)
    try {
      const data = await ctx.api("/home/inbox?before="+enc(before)+"&unread="+(next===unseen),undefined,options)
      if(!active() || next.next()!==before)return
      const rows:Notice[] = data.notifications
      knownRead.update(old=>new Set([...old,...rows.filter(n=>n.read).map(n=>n.id)]))
      next.more.update(old=>[...old,...rows])
      next.next.set(data.noticeCursor)
    } catch {
      if(active()) next.failed.set(true)
    } finally {
      if(active()) next.loading.set(false)
    }
  }
  function select(value:string) {
    tab.set(value)
    if(value==="未读" && !entries().length && count()>0) void loadMore()
  }
  async function mark(item?:Notice) {
    if(!active() || busy() || (item ? seen(item) : !count())) return
    busy.set(true)
    try {
      const data = item ? await ctx.api("/home/inbox",{id:item.id},options)
        : await ctx.api("notifications/read",{},options)
      if(!active())return
      if(item) knownRead.update(old=>new Set([...old,item.id]))
      const remaining = item ? data.unread ?? Math.max(0,count()-1) : 0
      ctx.state.update(old=>({...old,notificationUnread:remaining,
        notifications:latest().map(n=>!item || item.id===n.id ? {...n,read:true} : n)}))
    } catch(e:any) {
      if(active())ctx.toast(e.message || "暂时无法更新已读状态")
    } finally {
      if(active())busy.set(false)
    }
  }
  async function visit(item:Notice) {
    if(!active() || busy())return
    if(!seen(item))await mark(item)
    if(!active())return
    const path=target(item)
    if(path)ctx.go(path)
    else ctx.toast("这条消息的原文暂不可用。")
  }
  return <View style={{gap:12}}>
    <View style={row}>
      <If when={!compact}>
        <View role="button" accessibilityLabel="返回" style={{padding:7,cursor:"pointer"}} onPress={ctx.back}>
          <Icon name="back" size={20} color={ink}/>
        </View>
      </If>
      <Text style={{...heading,fontSize:small()?17:21,flex:1}}>消息通知</Text>
      <Action icon="check" text="全部已读" press={()=>mark()} disabled={busy()||!count()}/>
    </View>
    <If when={!compact}>
      <View style={{...row,flexWrap:"wrap",gap:small()?3:6}}>
        <Each of={tabs}>{term=>
          <View role="button" accessibilityLabel={term()} accessibilityState={{selected:term()===tab()}}
              onPress={()=>select(term())} hoverStyle={{backgroundColor:soft}}
              style={{paddingHorizontal:small()?9:16,paddingVertical:9,cursor:"pointer",borderRadius:24,
                backgroundColor:term()===tab()?lavender:"transparent"}}>
            <Text style={{fontSize:14,fontWeight:550,color:term()===tab()?"#342467":dim}}>{term()}</Text>
          </View>}
        </Each>
      </View>
    </If>
    <View>
      <Each of={entries()}>{entry=>{
        const meta = ()=>describe(entry())
        return <View style={{...row,paddingLeft:small()?5:14,gap:5,borderRadius:16}} hoverStyle={{backgroundColor:soft}}>
          <View role="link" accessibilityLabel={meta().label+"，"+entry().title} onPress={()=>visit(entry())}
              style={{...row,gap:small()?10:15,flex:1,paddingVertical:compact?13:18,cursor:"pointer"}}>
            <View style={{borderRadius:24,width:small()?37:44,height:small()?37:44,alignItems:"center",
                justifyContent:"center",backgroundColor:meta().background}}>
              <Icon name={meta().glyph} size={small()?19:21} color={meta().color}/>
            </View>
            <View style={{flex:1,gap:3}}>
              <View style={row}>
                <Text style={{flex:1,fontSize:compact?14:16,lineHeight:23,fontWeight:seen(entry())?515:650,
                    color:seen(entry())?"#454257":ink}}>{meta().label}</Text>
                <If when={entry().createdAt}><Text style={hint}>{date(entry().createdAt!)}</Text></If>
              </View>
              <Text style={{color:dim,fontSize:compact?13:14,lineHeight:22,numberOfLines:compact?1:undefined}}>{entry().title}</Text>
            </View>
            <If when={entry().destination}><Icon name="arrow" size={18} color={dim}/></If>
          </View>
          <If when={!seen(entry())}>
            <View role="button" accessibilityLabel={"标为已读，"+meta().label} onPress={()=>mark(entry())}
                disabled={busy()} hoverStyle={{backgroundColor:lavender}}
                style={{height:36,width:36,justifyContent:"center",alignItems:"center",borderRadius:22,cursor:"pointer"}}>
              <View style={{height:9,width:9,borderRadius:5,backgroundColor:primary}}/>
            </View>
          </If>
        </View>
      }}</Each>
      <If when={!entries().length && !moreAvailable()}>
        <View style={{alignItems:"center",gap:10,paddingVertical:38}}>
          <Icon name={unread()?"check":"bell"} size={23} color={primary}/>
          <Text style={{...hint,fontSize:14}}>{unread()?"没有未读消息了":"暂无消息"}</Text>
        </View>
      </If>
      <If when={moreAvailable()}>
        <View style={{alignItems:"center",paddingTop:10}}>
          <Action text={current().loading()?"读取中…":current().failed()?"读取失败，点击重试":
            unread()?"加载更早的未读消息":"加载更早的消息"} disabled={current().loading()} press={loadMore} active/>
        </View>
      </If>
    </View>
    <If when={compact}>
      <Action icon="arrow" text="查看全部消息" press={()=>ctx.go("/notifications")}/>
    </If>
  </View>
}

export function Inbox(p:Props) {
  const {ctx,compact} = p
  return <If when={ctx.state().user} else={<Empty message="请先登录" action="登录" press={()=>ctx.go("/login")}/>}>
    <Each of={[ctx.state().user.id]}>{()=>
      <Scroll style={{flex:1}} contentStyle={{alignItems:"center",padding:compact?0:ctx.width()<510?9:15}}>
        <View style={{...card,width:"100%",maxWidth:compact?422:820,padding:compact?14:ctx.width()<510?12:22}}>
          <List ctx={ctx} compact={compact}/>
        </View>
      </Scroll>}
    </Each>
  </If>
}
