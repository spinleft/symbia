import { cleanup, computed, Image, signal, Text, View, type Signal } from "nsh"
import type { Context } from "../core"
import { Avatar, Icon } from "../ui"
import {
  Action, Empty, Picker, Search, authorPath, body, card, date, dim, enc, hint, ink, lavender,
  marked, person, primary, readPath, row, session, soft, title, words, wrap,
} from "./shared"

const orders = [
  {value:"date",title:"最新发布"}, {value:"likes",title:"最多赞同"},
  {value:"comments",title:"最多评论"}, {value:"bookmarks",title:"最多收藏"},
]
export const byAuthor = (items:any[], owner:string) =>
  items.filter(p => p.author === owner && !p.agent && (!p.status || p.status === "published"))

export function excerpt(item:any):string {
  const text = item.body || item.questions?.map((q:any) => q.body).join(" ") || ""
  return text.slice(0,600)
    .replace(/\[symbia-cover\]: attachment:[01]|!\[\]\(attachment:\d+\)/g,"")
    .replace(/^\s*(?:#{1,6}\s+|[-+*]\s+|\d+\.\s+|>\s?|\x60{3}.*$|---+$)/gm,"")
    .replace(/!?\[([^\]\n]+)\]\([^\n)]*\)/g,"$1")
    .replace(/(\*\*|\*|~~|\x60)([^*~\x60\n]+)\1/g,"$2")
    .replace(/\s+/g," ").trim().slice(0,350)
}
export function cover(ctx: Context, post:any) {
  const image = post.images?.[0]
  if (!image?.id || /(?:^|\n\n)\[symbia-cover\]: attachment:0\s*$/.test(post.body || "")) return ""
  return ctx.url("/api/v1/images/" + enc(image.id))
}

type PostListProps = {ctx:Context, section:"saved"|"posts"|"public", posts?:any[],
  removed?:Signal<string[]>, publicTab?: Signal<string>}
function PostCard(props:PostListProps & {post:any,list:Signal<boolean>}) {
  const {ctx,post,section,list,removed} = props
  const self = section === "posts", saved = section === "saved"
  const writer = person(ctx,post.author)
  const picture = signal(cover(ctx,post))
  const blurb = excerpt(post)
  const open = () => ctx.go(readPath(post.id))
  const viewAuthor = () => { if(post.author !== "symbia") ctx.go(authorPath(post.author)) }
  const small = () => list() || ctx.width() < 730
  const hidden = () => !!removed?.().includes(post.id)
  const like = () => marked(ctx,"like",post.id)
  const bookmark = () => !hidden() && marked(ctx,"bookmark",post.id)
  const busy = signal(false)
  function count(kind:string) {
    const item = ctx.state().items.find((i:any) => post.id === i.id)
    return item?.[kind] ?? post[kind] ?? 0
  }
  async function mark(kind:string) {
    if (busy()) return
    if (!ctx.state().user) return ctx.go("/login")
    if (kind === "bookmark" && saved && removed) {
      const restore = hidden()
      removed.update(ids => restore ? ids.filter(id => id !== post.id) : [...ids,post.id])
      ctx.toast(restore ? "已恢复收藏" : "离开本页后移除，可点击「恢复收藏」撤销")
      return
    }
    busy.set(true)
    try { await ctx.mark(kind, post.id, !marked(ctx,kind,post.id)) }
    catch (err:any) { ctx.toast(err.message) }
    finally { busy.set(false) }
  }
  return <View style={card} hoverStyle={{boxShadow:"0 4px 12px #29234613"}}>
    <View style={{flexGrow:1,flexDirection:list()?"row-reverse":"column"}}>
      <If when={picture()}>
        <View role="link" accessibilityLabel={post.title} onPress={open}
            style={{width:list()?"26%":"100%",aspectRatio:list()?1.24:16/8.6,alignSelf:"flex-start",
              maxHeight:list()?155:undefined,marginRight:list()?15:0,marginTop:list()?15:0,
              overflow:"hidden",borderRadius:list()?14:0,backgroundColor:soft}}>
          <Image src={picture()} onError={() => picture.set("")}
            style={{width:"100%",height:"100%",objectFit:"cover"}}/>
        </View>
      </If>
      <View style={{flexGrow:1,flexShrink:1,minWidth:0,padding:small()?16:21,paddingBottom:4,gap:8}}>
        <If when={saved}>
          <View role="link" onPress={viewAuthor} accessibilityLabel={writer.name+"的主页"}
              style={{...row,alignSelf:"flex-start"}}>
            <Avatar ctx={ctx} user={writer} size={24}/>
            <Text style={hint}>{writer.name}</Text>
          </View>
        </If>
        <View role="link" onPress={open} accessibilityLabel={post.title} style={{gap:8,flexGrow:1}}>
          <Text style={{...title,fontSize:small()?17:19,lineHeight:small()?26:29}}>{post.title}</Text>
          <If when={blurb}>
            <Text style={{...body,color:dim,fontSize:small()?14:15,numberOfLines:picture()||list()?2:3}}>
              {blurb}
            </Text>
          </If>
        </View>
      </View>
    </View>
    <View style={{...wrap,paddingHorizontal:small()?14:20,paddingVertical:9,gap:ctx.width()<1010?7:13}}>
      <Text style={hint}>{date(post.createdAt)}</Text>
      <If when={self}>
        <Action icon="edit" text="编辑" label={"编辑《"+post.title+"》"} press={() => ctx.go("/edit/"+enc(post.id))}/>
      </If>
      <View style={{flexGrow:1}}/>
      <View role="button" accessibilityLabel={"赞同 "+count("likes")} accessibilityState={{pressed:like()}}
          onPress={() => mark("like")} style={{...row,gap:4,minHeight:34}}>
        <Icon name="heart" size={17} color={like()?"#be3b5c":dim}/>
        <Text style={{...hint,color:like()?"#be3b5c":dim}}>{count("likes")}</Text>
      </View>
      <View role="link" accessibilityLabel={"评论 "+count("comments")} onPress={open} style={{...row,gap:4,minHeight:34}}>
        <Icon name="comment" size={17} color={dim}/>
        <Text style={hint}>{count("comments")}</Text>
      </View>
      <View role="button" accessibilityLabel={hidden()?"恢复收藏":"收藏 "+count("bookmarks")}
          accessibilityState={{pressed:bookmark()}} onPress={() => mark("bookmark")} style={{...row,gap:4,minHeight:34}}>
        <Icon name="bookmark" size={17} color={bookmark()?primary:dim}/>
        <Text style={{...hint,color:bookmark()||hidden()?primary:dim}}>{hidden()?"恢复收藏":count("bookmarks")}</Text>
      </View>
    </View>
  </View>
}

export function Posts(props:PostListProps) {
  const {ctx,section,publicTab,removed} = props
  const saved = section === "saved", state = ctx.state(), active = session(ctx)
  const own = () => byAuthor(state.items,state.user.id)
  const initial = saved ? new Set<string>(state.marks.filter((m:any) => m.kind === "bookmark").map((m:any) => m.target)) : null
  const posts = signal<any[]>(props.posts || (initial ? state.items.filter((p:any) => initial.has(p.id)) : own()))
  const query = signal(""), list = signal(false), order = signal("date"), limit = signal(24)
  const waiting = signal(false), problem = signal("")
  async function loadMissing() {
    if (publicTab) return
    waiting.set(true)
    problem.set("")
    try {
      if (initial) {
        const missing = [...initial].filter(id => !posts().some(p => p.id === id))
        for (let i=0; i<missing.length && active(); i+=5) {
          const batch = await Promise.allSettled(missing.slice(i,i+5).map(id => ctx.api("items/"+enc(id))))
          if (!active()) return
          const ready = batch.flatMap(res => res.status === "fulfilled" && res.value.item ? [res.value.item] : [])
          posts.update(rows => rows.concat(ready))
        }
      } else if (state.ownPostCount != null && posts().length !== state.ownPostCount) {
        const history = await ctx.api("/home/author?id="+enc(state.user.id)+"&insights=0")
        if (active()) posts.set(byAuthor(history.items,state.user.id))
      }
    } catch (err:any) { if (active()) problem.set(err.message) }
    finally { if (active()) waiting.set(false) }
  }
  loadMissing()
  cleanup(() => {
    // A filter, sort or layout change must not commit saved-list removals.
    if (!saved || !removed || ctx.state().user?.id !== state.user.id) return
    for (const id of removed()) {
      if (marked(ctx,"bookmark",id))
        ctx.mark("bookmark",id,false).catch(() => ctx.toast("有收藏未能移除，请刷新后重试。"))
    }
  })
  const visible = computed(() => {
    const key = order()
    const sortValue = (p:any) => ctx.state().items.find((i:any) => i.id===p.id)?.[key] ?? p[key] ?? 0
    return posts().filter(p => words(query(),[p.title,p.body,person(ctx,p.author).name]))
      .sort((a,b) => (key === "date"?0:sortValue(b)-sortValue(a)) || Date.parse(b.createdAt)-Date.parse(a.createdAt))
  })
  const compact = () => ctx.width()<700
  const restart = () => limit.set(24)
  return <View style={{gap:compact()?13:18}}>
    <View style={{...row,gap:compact()?5:10,flexWrap:"wrap"}}>
      <If when={publicTab} else={<Search query={query} label={saved?"搜索收藏的帖子或作者":"搜索我的帖子"} onSearch={restart}/>}>
        <View style={{...row,gap:compact()?12:23}}>
          <Each of={[["posts","帖子"],["trials","公开实践"],["points","观点与依据"]]}>{entry =>
            <View onPress={() => publicTab!.set(entry()[0])} role="button" accessibilityLabel={entry()[1]}
                style={{...row,gap:5,height:42,borderBottomWidth:3,
                  borderColor:publicTab!()===entry()[0]?primary:"transparent"}}>
              <If when={entry()[0] === "points"}><Icon name="agent" size={16} color={primary}/></If>
              <Text style={{fontSize:compact()?14:16,fontWeight:600,color:publicTab!()===entry()[0]?primary:dim}}>{entry()[1]}</Text>
            </View>}
          </Each>
        </View>
      </If>
      <If when={!publicTab || publicTab()==="posts"}>
        <View style={{flexGrow:publicTab||!compact()?1:0}}/>
        <Picker items={orders} value={order} label="帖子排序" icon="sort" changed={restart}
          compact={ctx.width()<382 || (!!publicTab && ctx.width()<540)}/>
        <View style={{...row,...card,gap:2,padding:3}}>
          <Each of={["卡片视图","列表视图"]}>{(label,i) =>
            <View role="button" onPress={() => list.set(i()===1)} accessibilityLabel={label()}
                accessibilityState={{pressed:list()===(i()===1)}}
                style={{width:compact()?31:41,height:34,alignItems:"center",justifyContent:"center",borderRadius:22,
                  backgroundColor:list()===(i()===1)?lavender:"transparent"}}>
              <Icon name={i()===1?"bullet-list":"grid"} size={18} color={list()===(i()===1)?primary:dim}/>
            </View>}
          </Each>
        </View>
      </If>
    </View>
    <If when={!publicTab || publicTab()==="posts"}>
      <View style={{display:"grid",gridTemplateColumns:list()||ctx.width()<616?"minmax(0,1fr)":"repeat(2,minmax(0,1fr))",gap:compact()?13:18}}>
        <Each of={visible().slice(0,limit())}>{post =>
          <PostCard ctx={ctx} section={section} post={post()} list={list} removed={removed}/>}
        </Each>
      </View>
      <If when={visible().length>limit()}><Action text="加载更多" press={() => limit.update(n => n+24)}/></If>
      <If when={problem()}><Empty message={problem()} action="重试" press={loadMissing}/></If>
      <If when={!visible().length && !waiting() && !problem()}>
        <Empty message={query()?"没有找到匹配的帖子":saved?"还没有可查看的收藏":"还没有发布帖子"}
          action={publicTab?undefined:query()?"清空搜索":saved?"浏览社区":"写帖子"}
          press={() => query()?query.set(""):ctx.go(saved?"/":"/new")}/>
      </If>
    </If>
  </View>
}
