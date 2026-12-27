import { cleanup, computed, Image, Scroll, signal, Text, View, windowSize, type ScrollRef } from 'nsh'
import type {Context} from './core'
import {Avatar,Button,color,Icon,rounded,row,Status} from './ui'

export function excerpt(body:string) {
  return (body || '').slice(0,600).replace(/\[symbia-cover\]: attachment:[01]|!\[\]\(attachment:\d+\)/g,'')
    .replace(/^\s*(?:#{1,6}\s+|[-+*]\s+|\d+\.\s+|>\s?|\x60{3}.*$|---+$)/gm,'')
    .replace(/!?\[([^\]\n]+)\]\([^\n)]*\)/g,'$1').replace(/(\*\*|\*|~~|\x60)([^*~\x60\n]+)\1/g,'$2')
    .replace(/\s+/g,' ').trim().slice(0,350)
}
export function since(date:string) {
  const mins = Math.max(0,Math.floor((Date.now()-Date.parse(date))/60000))
  return mins < 1 ? '刚刚' : mins < 60 ? mins+' 分钟前' : mins < 1440 ? Math.floor(mins/60)+' 小时前'
    : mins < 10080 ? Math.floor(mins/1440)+' 天前' : date.slice(0,10)
}
export function catalog(state:any, now=Date.now()) {
  const people = new Map<string,any>((state?.users || []).map((u:any)=>[u.id,u]))
  return (state?.items || []).filter((p:any)=>!p.status || p.status==='published').map((p:any,position:number)=>{
    const user = people.get(p.author) || {id:p.author,name:p.author}
    const popularity = 2*(p.comments || 0)+(p.likes || 0)+(p.bookmarks || 0)+(p.questions || []).reduce((v:number,q:any)=>v+(q.demands||0),0)
    const time = Date.parse(p.createdAt)
    const cover = /(?:^|\n\n)\[symbia-cover\]: attachment:0\s*$/.test(p.body || '') ? '' : p.images?.[0]?.id
    return {...p,user,author:user.name,human:!p.agent && p.author!=='symbia',cover,popularity,time,position,
      summary:excerpt(p.body || p.questions?.map((q:any)=>q.body).join(' ')),
      score:(popularity+1)/(1+Math.max(0,now-time)/86400000)}
  }).sort((a:any,b:any)=>b.score-a.score || b.time-a.time) as any[]
}
export function ordered(posts:any[],order:string,ids:string[]) {
  if (order==='最新') return [...posts].sort((a,b)=>b.time-a.time || a.position-b.position)
  if (order==='热门') return [...posts].sort((a,b)=>b.popularity-a.popularity)
  const list = [...posts].sort((a,b)=>Number(b.human)-Number(a.human))
  const candidates = new Map(list.filter(p=>p.human).map(p=>[p.id,p]))
  const result = new Set<any>()
  const remaining = ids.values()
  for (const p of list) {
    if (result.has(p)) continue
    result.add(p)
    if (result.size%3===2) for (const id of remaining) {
      const match = candidates.get(id)
      if (match && !result.has(match)) { result.add(match); break }
    }
  }
  return [...result]
}
function clamp(n:number,min:number,max:number) { return Math.max(min,Math.min(n,max)) }
// Keep short clauses together at desktop widths, retaining the original
// title for accessibility, search and copy. Leave narrower cards free to wrap.
function headlineWidth(text:string,size:number,available:number) {
  const phrases=text.match(/^(.{5,12}[，：])(.{5,14})$/u)
  if (phrases && available>=210) {
    const units=(s:string)=>Array.from(s).reduce((n,c)=>n+(c.charCodeAt(0)<128 ? .56 : 1),0)
    const a=units(phrases[1]), b=units(phrases[2])
    if (a>=b && (a+b)*size>available && (a+.35)*size<available) return (a+.35)*size
  }
  return '100%'
}
export function grid(width:number) {
  const mobile = width<=700
  const gap = mobile ? 11 : clamp(width*.0146,16,24)
  const pad = mobile ? 11 : width<=1110 ? 18 : clamp(width*.0245,22,54)
  const span = Math.max(1,Math.min(width-2*pad,1740))
  const count = width<=350 ? 1 : mobile ? 2 : Math.max(1,Math.floor((span+gap)/(265+gap)))
  return {count,gap,span,cell:(span-(count-1)*gap)/count}
}
function Story(p:{ctx:Context,post:any,cell:number}) {
  const {ctx} = p
  const compact = ()=>p.cell<250
  const pad = ()=> compact()?11:clamp(ctx.width()*.0145,16,24)
  const title = ()=>compact()?15:clamp(p.cell*.061,17,20)
  const target = ()=>'/read/'+encodeURIComponent(p.post.id)
  const cover = signal(true)
  const ratio = signal(9/16)
  function metric(name:string,value:()=>number,kind:string) {
    const on = ()=>ctx.state().marks?.some((m:any)=>m.target===p.post.id && m.kind===kind)
    const press = ()=>kind==='comment' ? ctx.go(target()+'?comments=1') :
      !ctx.state().user ? ctx.go('/login') : ctx.mark(kind,p.post.id,!on()).catch(e=>ctx.toast(e.message))
    return <View role="button" onPress={press} hitSlop={5}
      accessibilityLabel={({like:'赞同',comment:'评论',bookmark:'收藏'} as Record<string,string>)[kind]+' '+value()}
      style={{...row,gap:4,cursor:'pointer'}} activeStyle={{opacity:.6}}>
      <Icon name={name} size={compact()?15:17} color={on()?color.primary:color.dim}/>
      <Text style={{fontSize:compact()?12:13,color:on()?color.primary:color.dim}}>{value()}</Text>
    </View>
  }
  return <View style={{...rounded,overflow:'hidden',width:p.cell,borderRadius:compact()?17:22,flexShrink:0}}
    hoverStyle={{boxShadow:'0 4px 16px #261a531a'}}>
    <If when={p.post.cover && cover()}>
      <View onPress={()=>ctx.go(target())} style={{cursor:'pointer',backgroundColor:color.well}}>
        <Image src={ctx.url('/api/v1/images/'+encodeURIComponent(p.post.cover))}
          onLoad={e=>ratio.set(clamp(e.size.height/e.size.width,.42,1.18))} onError={()=>cover.set(false)}
          style={{width:'100%',height:Math.round(p.cell*ratio()),objectFit:'cover'}}/>
      </View>
    </If>
    <View style={{padding:pad(),gap:compact()?8:11}}>
      <View style={{...row,gap:compact()?5:8}}>
        <View style={{...row,gap:compact()?5:8,cursor:'pointer',flexShrink:1}} onPress={()=>ctx.go('/u/'+encodeURIComponent(p.post.user.id))}>
          <Avatar ctx={ctx} user={p.post.user} size={compact()?21:27}/>
          <Text style={{fontWeight:560,fontSize:compact()?12:14,color:'#423f50',numberOfLines:1,flexShrink:1}}>{p.post.user.name}</Text>
        </View>
        <Text style={{fontSize:compact()?11:13,color:color.dim,numberOfLines:1}}>{(compact()?'':'·  ')+since(p.post.createdAt)}</Text>
      </View>
      <View role="link" onPress={()=>ctx.go(target())} style={{gap:compact()?7:10,cursor:'pointer'}}>
        <Text style={{fontSize:title(),lineHeight:Math.round(title()*1.48),fontWeight:650,color:color.ink,numberOfLines:3,
          maxWidth:headlineWidth(p.post.title,title(),p.cell-2*pad()-2)}}>{p.post.title}</Text>
        <If when={(!p.post.cover || !cover()) && p.post.summary}>
          <Text style={{fontSize:compact()?13:14.5,lineHeight:compact()?21:25,color:color.dim,numberOfLines:5}}>{p.post.summary}</Text>
        </If>
      </View>
      <View style={{...row,marginTop:5,gap:compact()?13:15}}>
        {metric('heart',()=>p.post.likes,'like')}
        {metric('comment',()=>p.post.comments,'comment')}
        <View style={{flex:1}}/>
        <If when={!compact()}>{metric('bookmark',()=>p.post.bookmarks,'bookmark')}</If>
      </View>
    </View>
  </View>
}
const footer = [['社区资料','/browse/questions'],['关于共栖','/about'],['连接 Agent','/connect'],['隐私','/privacy']]
export function Feed(props:{ctx:Context}) {
  const {ctx} = props
  const layout = computed(()=>grid(ctx.width()))
  const posts = computed(()=>ordered(catalog(ctx.state()),ctx.order(),ctx.suggested()))
  const pages=ctx.feedPages, measured=pages.heights
  const refreshing = signal(false)
  const start = {y:ctx.feedPosition.y}
  const scrollY=signal(start.y)
  let scroller:ScrollRef|undefined
  async function more() {
    const count=posts().length
    await pages.load()
    if (!scroller || posts().length<=count) return
    // Some hosts follow the end of a Scroll when its content grows. Keep
    // the last reading position so a full batch doesn't scroll past unseen.
    const y=ctx.feedPosition.y
    requestAnimationFrame(()=>scroller?.scrollTo({y,animated:false}))
  }
  // Keep source order and use each card's measured height; changing columns
  // does not require matching a whole row to the tallest card.
  const positions = computed(()=>{
    const {count,cell,gap} = layout()
    const bottoms = Array<number>(count).fill(0)
    const cells = posts().map(post=>{
      const column = bottoms.indexOf(Math.min(...bottoms))
      const top = bottoms[column]
      const height=measured()[post.id] || (post.cover ? 154+cell*9/16 : cell<250 ? 182 : 243)
      bottoms[column] += gap + height
      return {post,left:column*(cell+gap),top,height}
    })
    return {cells,height:Math.max(...bottoms)}
  })
  // Keep an extra screen of cards on either side. Mounting every card and
  // every image would make the cost of scrolling grow with the archive.
  const visible=computed(()=>{
    const {height,cells}=positions()
    const viewport=windowSize().height
    const y=Math.min(scrollY(),height)
    return cells.filter(entry=>entry.top+entry.height>=y-viewport && entry.top<=y+2*viewport)
  })
  // A single layout pass may report hundreds of measured heights. Commit
  // them together instead of rebuilding the entire grid for every card.
  let pending:Record<string,number>|undefined
  cleanup(()=>{pending=undefined;scroller=undefined})
  function resize(id:string,h:number) {
    const height = Math.ceil(h)
    if (!height || (pending?.[id] ?? measured()[id])===height) return
    if (!pending) {
      pending={}
      requestAnimationFrame(()=>{
        if (pending) measured.update(old=>({...old,...pending}))
        pending=undefined
      })
    }
    pending[id]=height
  }
  return <Scroll testID="feed" ref={ref=>scroller=ref} style={{flex:1}} contentOffset={start} onScroll={e=>{
      ctx.feedPosition.y=Math.max(0,e.offset.y)
      if (Math.abs(scrollY()-ctx.feedPosition.y)>windowSize().height/3) scrollY.set(ctx.feedPosition.y)
    }} scrollEventThrottle={50}
      refreshing={refreshing()} onRefresh={()=>{refreshing.set(true);pages.invalidate();void ctx.refresh().finally(()=>refreshing.set(false))}}>
    <View style={{alignItems:'center',paddingTop:6}}>
      <If when={!posts().length}><Status text="暂无公开内容" label="写第一篇帖子" action={()=>ctx.go('/new')}/></If>
      <View style={{width:layout().span,height:positions().height}}>
        <Each of={visible()} key={x=>x.post.id}>{entry=>
          <View testID={'story-'+entry().post.id} onLayout={e=>resize(entry().post.id,e.bounds.size.height)}
            style={{position:'absolute',left:entry().left,top:entry().top,width:layout().cell}}>
            <Story ctx={ctx} post={entry().post} cell={layout().cell}/>
          </View>}
        </Each>
      </View>
      <If when={pages.more() || posts().length>=150}>
        <View style={{gap:9,alignItems:'center',padding:14}}>
          <Text style={{color:color.dim,fontSize:13}}>
            {pages.more()?'已加载 '+posts().length+' 篇'+(ctx.order()==='最新'?'':' · 按已加载的帖子排序'):'已浏览到底，共 '+posts().length+' 篇'}
          </Text>
          <If when={pages.problem()}><Text style={{color:'#97521c',fontSize:14}}>{pages.problem()}</Text></If>
          <If when={pages.more()}>
            <Button label={pages.busy()?'正在加载…':pages.problem()?'重试加载':'加载更多帖子'} disabled={pages.busy()} action={more}/>
          </If>
        </View>
      </If>
      <View style={{...row,justifyContent:'center',flexWrap:'wrap',gap:20,paddingTop:12,paddingBottom:32}}>
        <Each of={footer}>{link=><Text onPress={()=>ctx.go(link()[1])} style={{color:color.dim,fontSize:13,cursor:'pointer'}}>{link()[0]}</Text>}</Each>
      </View>
    </View>
  </Scroll>
}
