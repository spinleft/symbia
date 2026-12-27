import { cleanup, computed, Scroll, signal, Text, View, windowSize, type ViewRef } from "nsh";
import type { Context } from "../core";
import { Icon, Status } from "../ui";
import { date, enc, evidence, groups, type Detail, type Discussion, type ReaderProps, type Submission } from "./model";
import { Button, card, color, Person, Round, row, small, wrap } from "./ui";
import { Guide, RelatedPanel } from "./insights";
import { Comments, Practices, Questions } from "./discussion";
import { ReaderDialog } from "./dialogs";
import { Prose } from "./prose";

type Props = {ctx:Context; id:string; query?:string};
function markState(ctx:Context,id:string,kind:string) {
  return !!ctx.state()?.marks?.some((m:any)=>m.target===id && m.kind===kind);
}
function Actions(p:ReaderProps & {mobile:boolean}) {
  const {ctx,thread} = p;
  const item = p.detail.item;
  const entries = [
    {kind:"like",icon:"heart",label:"赞同",field:"likes",active:"#af2a5b",bg:"#ffe5ee"},
    {kind:"comment",icon:"comment",label:"评论",field:"comments",active:color.primary,bg:color.light},
    {kind:"bookmark",icon:"bookmark",label:"收藏",field:"bookmarks",active:color.primary,bg:color.light},
  ] as const;
  return <View style={{...card,alignItems:"center",justifyContent:"space-around",gap:5,padding:6,borderRadius:32,
    ...(p.mobile ? {flexDirection:"row",marginHorizontal:10,marginBottom:5} :
      {position:"sticky",top:6,width:64,marginTop:6,alignSelf:"flex-start"})}}>
    <Each of={entries}>{entry=>{
      const {kind,field,icon,label,bg,active} = entry();
      const selected = () => markState(ctx,item.id,kind);
      const initial = selected();
      const busy = signal(false);
      const count = () => kind==="comment" ? thread.count() : Math.max(0,(item[field] || 0)+Number(selected())-Number(initial));
      async function press() {
        if (kind==="comment") return thread.jump();
        if (!ctx.state().user) return ctx.go("/login");
        if (busy()) return;
        busy.set(true);
        try {
          await ctx.mark(kind,item.id,!selected());
          if (kind==="bookmark") ctx.toast(selected()?"已加入我的收藏":"已取消收藏");
        } catch (e:any) {ctx.toast(e.message);} finally {busy.set(false);}
      }
      return <View role="button" testID={"reader-"+kind} accessibilityLabel={label+" "+count()}
        accessibilityState={{pressed:selected()}} disabled={busy()} onPress={press}
        style={{flexDirection:p.mobile?"row":"column",alignItems:"center",justifyContent:"center",gap:p.mobile?8:4,
          paddingVertical:10,borderRadius:24,width:p.mobile?"30%":"100%",cursor:"pointer",
          backgroundColor:selected()?bg:"transparent"}} hoverStyle={{backgroundColor:color.surface}}>
        <Icon name={icon} size={22} color={selected()?active:color.dim}/>
        <Text style={{...small,lineHeight:18,color:selected()?active:color.dim}}>{count()}</Text>
      </View>;
    }}</Each>
  </View>;
}

function Byline(p:ReaderProps) {
  const {ctx,thread} = p;
  const item = p.detail.item;
  const open = signal(false), busy = signal(false);
  const own = () => ctx.state().user?.id===item.author;
  const subscribed = () => markState(ctx,item.id,"subscribe");
  function prompt(type:Submission["type"]) {
    open.set(false);
    thread.prompt(type);
  }
  async function subscribe() {
    if (!ctx.state().user) return ctx.go("/login");
    if (busy()) return;
    busy.set(true);
    try {
      await ctx.mark("subscribe",item.id,!subscribed());
      ctx.toast(subscribed()?"已订阅帖子更新":"已取消订阅");
      open.set(false);
    } catch(e:any) {ctx.toast(e.message);} finally {busy.set(false);}
  }
  return <View style={{gap:8}}>
    <View style={{...row,gap:ctx.width()<480?5:10,marginLeft:-7}}>
      <Round label="返回" icon="back" press={ctx.back}/>
      <Person ctx={ctx} id={item.author} size={ctx.width()<=700?30:36}/>
      <Text style={{...small,flexShrink:1,numberOfLines:1}}>{date(item.createdAt)}</Text>
      <View style={{flexGrow:1}}/>
      <Round label="帖子选项" icon="more" press={()=>open.set(!open())}/>
    </View>
    <If when={open()}>
      <View style={{...wrap,padding:8,backgroundColor:color.surface,borderRadius:16}}>
        <If when={own() && !item.agent && item.status==="published"}>
          <Button label="编辑帖子" press={()=>ctx.go("/edit/"+enc(item.id))}/>
        </If>
        <Button label="引用与修订" press={()=>prompt("history")}/>
        <If when={!own()}>
          <Button label={subscribed()?"取消订阅":"订阅帖子"} disabled={busy()} press={subscribe}/>
        </If>
        <Button label="向社区提问" press={()=>prompt("ask")}/>
        <Button label="写实践反馈" press={()=>prompt("feedback")}/>
        <Button label={own()?"撤回帖子":"举报帖子"} tone="danger" press={()=>prompt(own()?"withdraw":"report")}/>
      </View>
    </If>
  </View>;
}

function Article(p:Props & {detail:Detail}) {
  const {ctx,query} = p;
  const {item} = p.detail;
  const mobile = () => ctx.width()<=700;
  const edge = () => mobile()?19:Math.max(24,Math.min(ctx.width()*.03,42));
  const linked = computed(()=>!!p.detail.reading?.relatedPending || groups(p.detail).length>0);
  const side = () => ctx.width()>950 && linked();
  const dialog = signal<Submission|null>(null);
  const anchors = new Map<string,{ref:ViewRef;expand?:()=>void}>();
  let alive = true;
  cleanup(()=>{alive=false;});
  const thread:Discussion = {
    comments:signal([...(p.detail.comments || [])].reverse()),
    count:signal(item.comments || p.detail.comments?.length || 0),
    questions:signal(item.questions || []),
    answers:signal(p.detail.answers || []), evidence:signal(evidence(p.detail)), reply:signal(null),
    jump:()=>{}, anchor:(type,id,ref,expand)=>{anchors.set(type+":"+id,{ref,expand});},
    show:(type,id)=>{
      requestAnimationFrame(()=>{
        if (!alive) return;
        if (type==="practice") anchors.get("practices:all")?.expand?.();
        if (type==="answer") {
          const answer = thread.answers().find(a=>a.id===id);
          if (answer) anchors.get("question:"+answer.questionId)?.expand?.();
        }
        requestAnimationFrame(()=>{
          if (!alive) return;
          const item = anchors.get(type+":"+id);
          if (!item) return ctx.toast("该内容已更新或暂不可见");
          item.expand?.();
          item.ref.reveal({vertical:"start"});
        });
      });
    },
    prompt:(type,question)=>{
      if (!ctx.state().user && type!=="history" && type!=="ai") return ctx.go("/login");
      dialog.set({type,question});
    },
  };
  if (query) {
    const q = new URLSearchParams(query);
    if (q.get("comments")) thread.show("thread",item.id);
    for (const type of ["comment","question","answer","practice"]) {
      const id = q.get(type+"Id");
      if (id) {thread.show(type,id);break;}
    }
  }
  return <View style={{flex:1,backgroundColor:color.surface}}>
    <Scroll testID="reader-scroll" style={{flex:1}}
      contentStyle={{alignItems:"center",paddingHorizontal:mobile()?8:26,paddingBottom:32,paddingTop:6}}>
      <View style={{width:"100%",maxWidth:side()?1204:864,flexDirection:"row",alignItems:"flex-start",gap:20}}>
        <If when={!mobile()}><Actions ctx={ctx} detail={p.detail} thread={thread} mobile={false}/></If>
        <View style={{flex:1,minWidth:0,gap:mobile()?14:20}}>
          <View style={{...card,paddingHorizontal:edge(),paddingTop:mobile()?10:22,paddingBottom:mobile()?20:30,
            borderRadius:mobile()?20:25,gap:mobile()?14:19}}>
            <Byline ctx={ctx} detail={p.detail} thread={thread}/>
            <Text role="header" style={{fontWeight:700,fontSize:mobile()?23:Math.min(32,Math.max(25,ctx.width()*.0235)),
              lineHeight:mobile()?33:43,color:color.ink,letterSpacing:-.5}}>{item.title}</Text>
            <Guide ctx={ctx} detail={p.detail} thread={thread}/>
            <Prose ctx={ctx} detail={p.detail}/>
            <Questions ctx={ctx} detail={p.detail} thread={thread}/>
            <Practices ctx={ctx} detail={p.detail} thread={thread}/>
          </View>
          <Comments ctx={ctx} detail={p.detail} thread={thread} edge={edge()}/>
          <If when={!side() && linked()}><RelatedPanel ctx={ctx} detail={p.detail} thread={thread}/></If>
        </View>
        <If when={side()}>
          <Scroll style={{position:"sticky",top:6,width:"28%",marginTop:6,maxHeight:Math.max(280,windowSize().height-125)}}>
            <RelatedPanel ctx={ctx} detail={p.detail} thread={thread}/>
          </Scroll>
        </If>
      </View>
    </Scroll>
    <If when={mobile()}><Actions ctx={ctx} detail={p.detail} thread={thread} mobile/></If>
    <If when={dialog()}>{d=>
      <ReaderDialog action={d()} ctx={ctx} detail={p.detail} thread={thread} close={()=>dialog.set(null)}/>}
    </If>
  </View>;
}

export function Reader(p:Props) {
  const {ctx,id} = p;
  const detail = signal<Detail|null>(null), error = signal("");
  const controller = new AbortController();
  let timer:number|undefined, checks = 0;
  cleanup(()=>{clearTimeout(timer);controller.abort();});
  async function load() {
    error.set("");
    try {
      const data:Detail = await ctx.api("items/"+enc(id),undefined,{anonymous:true,signal:controller.signal});
      if (controller.signal.aborted) return;
      if (data.item.id!==id || (detail() && data.item.version!==detail()!.item.version)) {
        return ctx.toast("帖子已更新，请重新打开查看。");
      }
      detail.set(data);
    } catch(e:any) {
      if (controller.signal.aborted) return;
      if (!detail()) error.set(e.message || "暂时无法加载帖子。");
    }
    const r = detail()?.reading;
    if (r && (r.status==="pending" || r.status==="running" || r.relatedPending)) {
      if (++checks<=24) timer=setTimeout(load,Math.min(8000,checks*2000));
      else ctx.toast("整理仍在进行，可稍后刷新查看。");
    }
  }
  void load();
  return <If when={detail()} else={
    <View style={{flex:1}}>
      <View style={{margin:12,alignSelf:"flex-start"}}><Round label="返回" icon="back" press={ctx.back}/></View>
      <Status text={error() || "正在加载帖子…"} action={error() ? load : undefined}/>
    </View>}>
    {d=><Article ctx={ctx} id={id} detail={d()} query={p.query}/>}
  </If>;
}
