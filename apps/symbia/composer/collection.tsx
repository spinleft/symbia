import {cleanup, computed, Image, Scroll, signal, Text, View, windowSize, type ScrollRef} from 'nsh'
import {Input, Tooltip, type RichEditorSession, type RichNodeJSON} from 'nsh/base'
import {Icon} from '../ui'
import {Action, authorPath, dim, hint, ink, primary, row, session, soft, title, words} from '../space/shared'
import {ToolButton} from './toolbar'
import {collectedPost, type Collected} from './storage-data'
import {referenceChanges} from './document'
import {checkedEdit} from './agent-edits'
import type {PanelProps} from './agent'

const capacity=100

export function insertReference(editor:RichEditorSession,post:Collected,exclude?:string,validate?:(doc:RichNodeJSON)=>void) {
  if(post.id===exclude) throw new Error('不能引用当前正在编辑的帖子。')
  if(post.updated) throw new Error('请确认收集箱中的最新版本。')
  const {id,title,version}=post
  if(!Number.isSafeInteger(version)||version<1) throw new Error('引用版本不可用，请重新收集帖子。')
  checkedEdit(editor,copy=>{
    if(!copy.insertContent({type:'reference',attrs:{id,title,version}})) throw new Error('请把光标放在可以插入引用的位置。')
    referenceChanges(copy.doc)
  },validate)
}

export function candidates(posts:Collected[],exclude?:string,owner?:string,q='') {
  const shown=new Set<string>()
  return posts.filter(post=>{
    const {id,authorId,version,author,title,summary}=post
    if(!id||id===exclude||shown.has(id)||!Number.isSafeInteger(version)||version<1) return false
    if(owner!=null&&owner!==authorId || !words(q,[title,author,summary])) return false
    shown.add(id)
    return true
  })
}

export function collectionAction(items:Collected[],post:Collected) {
  const old=items.find(item=>item.id===post.id)
  if(old) return post.version>(old.collectedVersion||old.version)&&post.version>=old.version?'更新收集箱':'已加入'
  return items.length>=capacity?'收集箱已满':'加入收集箱'
}

function Entry(props:{p:PanelProps,item:Collected,result?:boolean,insert:()=>void,pick:()=>void}) {
  const p=props.p,item=()=>props.item
  const action=computed(()=>collectionAction(p.items(),item()))
  const blocked=()=>p.disabled()||action()==='已加入'||action()==='收集箱已满'
  const failed=signal(false)
  return <View style={{...row,gap:4,paddingVertical:9,borderBottomWidth:1,borderColor:'#eeedf6'}}>
    <If when={!props.result&&item().cover&&!failed()}>
      <Image src={item().cover!} onError={()=>failed.set(true)}
        style={{width:44,height:44,borderRadius:10,marginRight:4,objectFit:'cover'}}/>
    </If>
    <View style={{flex:1,minWidth:0,gap:2}} tooltip={<Tooltip style={{backgroundColor:ink,padding:8,maxWidth:280}}><Text style={{color:'#fff'}}>{[item().title,item().summary].filter(Boolean).join('\n')}</Text></Tooltip>}>
      <Text style={{color:ink,fontSize:14,fontWeight:600,lineHeight:21,numberOfLines:2}}>{item().title}</Text>
      <View role="button" accessibilityLabel={item().author+'的主页'} disabled={!item().authorId}
          onPress={()=>{if(item().authorId)p.ctx.go(authorPath(item().authorId!))}}>
        <Text style={{...hint,numberOfLines:1}}>{item().author}{item().updated?' · 原帖有更新':''}</Text>
      </View>
    </View>
    <If when={props.result} else={<View style={{...row,gap:0}}>
      <Action text={item().updated?'更新':'插入'} disabled={p.disabled()}
        label={(item().updated?'更新版本 · ':'插入正文 · ')+item().title} press={props.insert}/>
      <ToolButton label={'从收集箱移除 · '+item().title} icon="close" disabled={p.disabled()}
        press={()=>p.setItems(p.items().filter(post=>post.id!==item().id))}/>
    </View>}>
      <If when={action()==='更新收集箱'} else={
        <ToolButton icon={action()==='已加入'?'check':'plus'} label={action()+' · '+item().title}
          disabled={blocked()} press={props.pick}/>}>
        <Action text="更新" label={'更新收集箱 · '+item().title} disabled={blocked()} press={props.pick}/>
      </If>
    </If>
  </View>
}

export function CollectionPanel(p:PanelProps) {
  const {ctx}=p,active=session(ctx),owner=ctx.state().user?.id
  const mine=signal(false),query=signal(''),results=signal<Collected[]>([]),open=signal(false)
  const next=signal(''),busy=signal(false),status=signal('')
  let request:AbortController|undefined,submitted='',list:ScrollRef,box:ScrollRef,scrollToNew=false
  cleanup(()=>request?.abort())
  function close() {
    request?.abort()
    query.set('')
    submitted=''
    open.set(false)
    busy.set(false)
    next.set('')
    results.set([])
  }

  function posts(items:any[],q='') {
    const entries=items.filter(item=>item&&!item.agent&&item.author!=='symbia'&&item.human!==false)
      .map(item=>collectedPost(ctx,item))
    return candidates(entries,p.exclude,mine()?owner:undefined,q)
  }

  // Never transmit partially typed search words. The server replaces the
  // local snapshot on submission, even when every prior match was withdrawn.
  function browse(value:string,submit=false) {
    request?.abort()
    busy.set(false)
    query.set(value)
    open.set(true)
    next.set('')
    list?.scrollTo({y:0,animated:false})
    const q=value.trim()
    results.set(posts(ctx.state().items||[],q))
    status.set('按回车搜索更多帖子')
    if(submit||!q) {
      submitted=q
      void search()
    }
  }
  function scope(personal:boolean) {
    mine.set(personal)
    browse(query(),query().trim()===submitted)
  }
  async function search(before?:string) {
    if(!active()||mine()&&!owner) return
    const q=query().trim(),params=new URLSearchParams({q})
    if(mine()) params.set('author',owner)
    if(before) params.set('before',before)
    request?.abort()
    request=new AbortController()
    const signal=request.signal
    busy.set(true)
    status.set(before?'正在加载…':'正在搜索…')
    try {
      const data=await ctx.api('/home/collection?'+params.toString(),undefined,{anonymous:true,signal})
      if(signal.aborted||!active()) return
      const found=posts(data.items)
      results.set(before?candidates([...results(),...found]):found)
      next.set(data.next||'')
      status.set(results().length?(q?'搜索结果':'最近的帖子'):(q?'没有找到相关帖子':'暂无可收集的帖子'))
    } catch {
      if(signal.aborted||!active()) return
      status.set(before?'加载失败，请重试':'搜索失败，暂时只显示本页结果')
    } finally {if(!signal.aborted&&active())busy.set(false)}
  }

  function pick(post:Collected) {
    if(p.disabled()||!active()) return
    const action=collectionAction(p.items(),post)
    if(action==='加入收集箱') {
      scrollToNew=true
      p.setItems([...p.items(),post])
    } else if(action==='更新收集箱') {
      const {updated,collectedVersion,...latest}=post
      p.setItems(p.items().map(item=>item.id===post.id?latest:item))
      p.notify('收集箱已更新，正文中已有引用保持不变。')
    }
  }
  function insert(post:Collected) {
    if(p.disabled()||!active()) return
    if(post.updated) return pick(post)
    try {
      insertReference(p.editor,post,p.exclude,p.validate)
      close()
      p.focus()
    } catch(error:any) {p.notify(error.message)}
  }

  return <View style={{flex:1,minHeight:0,paddingHorizontal:14,paddingBottom:9,gap:4}}
      captureKeys={['Escape']} onKeyDown={e=>{
        if(e.key==='Escape'&&!e.isComposing){if(open())close();else p.close()}
      }}>
    <View style={{...row,minHeight:46}}>
      <Icon name="book" size={19} color={primary}/>
      <Text style={{...title,flex:1}}>帖子收集箱</Text>
      <Text style={hint}>{p.items().length} / {capacity} 篇</Text>
      <If when={ctx.width()<900 || windowSize().height<715}>
        <ToolButton label="收起帖子收集箱" icon="close" press={()=>{close();p.close()}}/>
      </If>
    </View>
    <View style={row}>
      <Action text="社区帖子" active={!mine()} press={()=>scope(false)}/>
      <Action text="我的帖子" active={mine()} press={()=>scope(true)}/>
    </View>
    <View style={{...row,borderRadius:22,paddingHorizontal:9,height:40,backgroundColor:soft}}>
      <Icon name="search" color={dim} size={17}/>
      <Input value={query()} accessibilityLabel="搜索收集箱帖子" placeholder="搜索标题、作者或关键词"
        onFocus={()=>{if(!open())browse(query())}} onChange={e=>{submitted='';browse(e.value)}}
        onSubmit={()=>browse(query(),true)} autoCorrect={false} maxLength={240}
        style={{height:39,flex:1,color:ink,fontSize:14}}/>
      <ToolButton label="搜索帖子" icon="arrow" press={()=>browse(query(),true)}/>
    </View>
    <If when={p.items().length>=capacity}><Text style={hint}>收集箱已满，移除一篇后可继续加入。</Text></If>
    <If when={open()}>
      <View style={{...row,justifyContent:'space-between'}}>
        <Text style={{...hint,flex:1}}>{status()}</Text>
        <Action text="收起" label="收起搜索结果" press={close}/>
      </View>
      <Scroll ref={r=>list=r} style={{flex:1,minHeight:0}}>
        <Each of={results()}>{post=><Entry p={p} item={post()} result pick={()=>pick(post())} insert={()=>insert(post())}/>}</Each>
        <If when={next()}><Action text="加载更多" disabled={busy()} press={()=>search(next())}/></If>
      </Scroll>
    </If>
    <If when={p.items().length} else={<If when={!open()}>
      <Text style={{...hint,paddingVertical:18,textAlign:'center'}}>收集想引用的帖子，随时插入正文。</Text>
    </If>}>
      <Scroll ref={r=>box=r} style={{flex:1,minHeight:0,borderTopWidth:open()?1:0,borderColor:'#ded9f7'}}>
        <View onLayout={()=>{if(scrollToNew){scrollToNew=false;box?.scrollToEnd({animated:false})}}}>
          <Each of={p.items()}>{post=><Entry p={p} item={post()} pick={()=>pick(post())} insert={()=>insert(post())}/>}</Each>
        </View>
      </Scroll>
    </If>
  </View>
}
