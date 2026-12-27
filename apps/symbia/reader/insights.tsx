import { computed, Image, Scroll, signal, Text, View, type ScrollRef } from "nsh";
import { Icon } from "../ui";
import { enc, groups, points, relationKinds, summary, type ReaderProps, type Related } from "./model";
import { Button, card, color, Fold, line, padded, Person, Quote, read, Round, row, small, subhead, wrap } from "./ui";

export function Guide(p:ReaderProps) {
  const show = signal(false);
  const brief = computed(() => summary(p.detail));
  const entries = computed(() => points(p.detail));
  const status = () => p.detail.reading?.status;
  const title = () => entries().length ? (brief() ? "AI 摘要与要点" : "AI 要点") : "AI 摘要";
  return <View style={{gap:12}}>
    <View style={wrap}>
      <If when={brief() || entries().length}>
        <Button testID="reader-guide" icon="agent" label={title()} open={show()} tone="soft" press={()=>show.set(!show())}/>
      </If>
      <If when={!brief() && !entries().length && status() && status()!=="done"}>
        <Text style={small}>{status()==="pending" || status()==="running" ? "AI 正在分析正文…" : "AI 分析暂不可用"}</Text>
      </If>
      <Button label={p.ctx.state().demo ? "问问 AI · 演示" : "问问 AI"} icon="chat" press={()=>p.thread.prompt("ai")}/>
    </View>
    <If when={show()}>
      <View selectable style={{...padded,padding:18}}>
        <If when={brief()}><Text style={read}>{brief()}</Text></If>
        <Each of={entries()}>{entry =>
          <View style={{...line,paddingTop:7}}>
            <Fold title={(entry().status==="disputed" ? "有争议 · " : "")+entry().text}>
              <Quote text={entry().excerpt}/>
              <If when={entry().conditions && !entry().text.includes(entry().conditions!)}>
                <Text style={small}>{entry().conditions}</Text>
              </If>
            </Fold>
          </View>}
        </Each>
        <If when={p.detail.reading?.model}>
          <Text style={small}>{p.detail.reading?.model} · 根据第 {p.detail.item.version} 版正文整理</Text>
        </If>
      </View>
    </If>
  </View>;
}

function RelatedArticle(p:ReaderProps & {match:Related}) {
  const {ctx,match} = p;
  const post = () => p.detail.related?.find(item=>item.id===match.id && item.author) ||
    ctx.state().items?.find((item:any)=>item.id===match.id);
  const image = () => /(?:^|\n\n)\[symbia-cover\]: attachment:0\s*$/.test(post()?.body || "") ? null : post()?.images?.[0];
  return <View style={{gap:4}}>
    <View role="link" accessibilityLabel={match.title} style={{gap:8,cursor:"pointer"}} onPress={()=>ctx.go("/read/"+enc(match.id))}>
      <View style={row}>
        <Text style={{...read,fontSize:16,lineHeight:25,fontWeight:"650",color:color.ink,flex:1}}>{match.title}</Text>
        <If when={image()?.id}>
          <Image src={ctx.url("/api/v1/images/"+enc(image().id))} style={{width:56,height:56,borderRadius:12,objectFit:"cover"}}/>
        </If>
      </View>
      <If when={match.reason}><Text style={{...small,fontSize:14,lineHeight:24}}>{match.reason}</Text></If>
    </View>
    <If when={match.there || match.conditions || match.disputed || match.uncertainty}>
      <Fold title={match.there ? "对照两篇原文" : match.disputed ? "存在争议" : "查看补充说明"} muted>
        <If when={match.there}>
          <Text style={small}>本文　{match.here}</Text>
          <Text style={small}>关联帖　{match.there}</Text>
        </If>
        <If when={match.conditions}><Text style={small}>{match.conditions}</Text></If>
        <If when={match.uncertainty || match.disputed}>
          <Text style={small}>{match.uncertainty || "这条关联存在争议，请对照双方原文。"}</Text>
        </If>
      </Fold>
    </If>
  </View>;
}

function Group(p:ReaderProps & {items:Related[]; first:boolean}) {
  const {items} = p;
  const [label,icon,tint] = relationKinds[items[0].kind];
  const index = signal(0), width = signal(0);
  const author = () => p.detail.related?.find(item=>item.id===items[index()].id)?.author ||
    p.ctx.state().items?.find((item:any)=>item.id===items[index()].id)?.author;
  let strip:ScrollRef;
  function slide(next:number) {
    index.set(Math.min(Math.max(next,0),items.length-1));
    strip?.scrollTo({x:index()*width(),animated:true});
  }
  return <View style={{...(p.first ? {} : line),gap:7}}>
    <View style={{...row,gap:5,minHeight:29}}>
      <Icon name={icon} size={16} color={tint}/>
      <Text style={{...small,color:tint,fontWeight:"600"}}>{label}</Text>
      <View style={{flex:1,minWidth:0,marginLeft:4}}>
        <If when={author()}><Person ctx={p.ctx} id={author()} hideAvatar/></If>
      </View>
      <If when={items.length>1}>
        <Round icon="down" rotate={90} size={27} label={"上一篇关联帖子（"+label+"）"} disabled={index()===0} press={()=>slide(index()-1)}/>
        <Text style={small}>{index()+1} / {items.length}</Text>
        <Round icon="down" rotate={-90} size={27} label={"下一篇关联帖子（"+label+"）"} disabled={index()===items.length-1} press={()=>slide(index()+1)}/>
      </If>
    </View>
    <If when={items.length===1} else={
      <View onLayout={e=>{
        const next = e.bounds.size.width;
        if (next > 0 && next!==width()) {
          width.set(next);
          if (index()) strip?.scrollTo({x:index()*next,animated:false});
        }
      }}>
        <Scroll ref={r=>strip=r} horizontal pagingEnabled scrollbar={false}
          onScrollEnd={e=>{if (width()) index.set(Math.max(0,Math.min(items.length-1,Math.round(e.offset.x/width()))));}}
          contentStyle={{flexDirection:"row",alignItems:"flex-start"}}>
          <Each of={items}>{item =>
            <View style={{width:width() || 250,paddingRight:2}}>
              <RelatedArticle ctx={p.ctx} detail={p.detail} thread={p.thread} match={item()}/>
            </View>}
          </Each>
        </Scroll>
      </View>}>
      <RelatedArticle ctx={p.ctx} detail={p.detail} thread={p.thread} match={items[0]}/>
    </If>
  </View>;
}

export function RelatedPanel(p:ReaderProps) {
  const sections = computed(()=>groups(p.detail));
  return <View style={{...card,padding:20,gap:15}}>
    <View style={row}><Icon name="branch" size={20} color={color.primary}/><Text style={subhead}>关联帖子</Text></View>
    <If when={p.detail.reading?.relatedPending}><Text style={small}>正在查找关联帖子…</Text></If>
    <Each of={sections()}>{(group,index) =>
      <Group ctx={p.ctx} detail={p.detail} thread={p.thread} items={group()} first={index()===0}/>}
    </Each>
  </View>;
}
