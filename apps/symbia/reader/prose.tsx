import { Image, Scroll, Text, View, computed, openUrl, signal, type Signal } from "nsh";
import { Dialog, TextView, type TextViewBlock, type TextViewInline } from "nsh/base";
import type { Context } from "../core";
import { Icon } from "../ui";
import { enc, terms, type Detail, type Photo, type Term } from "./model";
import { color, padded, read, Round, row, small, subhead } from "./ui";

export async function reference(ctx:Context, url:string) {
  const post = /^\/i\/([a-zA-Z0-9_-]{1,160})(?:#([qce])-([a-zA-Z0-9_-]{1,160}))?$/.exec(url);
  if (post) {
    const key = ({q:"questionId",c:"commentId",e:"practiceId"} as Record<string,string>)[post[2]];
    ctx.go("/read/"+post[1]+(key ? "?"+key+"="+post[3] : ""));
    return;
  }
  const record = /^\/(p|answers)\/([a-zA-Z0-9_-]{1,160})$/.exec(url);
  try {
    if (record) {
      const id = record[2];
      const result = await ctx.api((record[1]==="p" ? "practices/" : "public-answers/")+id);
      const target = result.practice?.links?.[0]?.id || result.answer?.itemId;
      if (target) {
        ctx.go("/read/"+enc(target)+(record[1]==="p" ? "?practiceId=" : "?answerId=")+id);
        return;
      }
    } else if (/^https?:\/\/[^\s]+$/i.test(url) && (await openUrl(url)).opened) return;
  } catch {}
  ctx.toast("暂时无法打开这条链接。");
}

function PhotoBlock(p:{ctx:Context; photo:Photo}) {
  const src = p.ctx.url("/api/v1/images/"+enc(p.photo.id));
  const ratio = signal(16/9), zoom = signal(false), failed = signal(false);
  return <If when={!failed()}>
    <View style={{gap:6}}>
      <View role="button" accessibilityLabel="查看大图" onPress={() => zoom.set(true)}
        style={{overflow:"hidden",backgroundColor:color.surface,borderRadius:16,cursor:"zoom-in"}}>
        <Image src={src} accessibilityLabel={p.photo.caption || "正文配图"}
          style={{width:"100%",aspectRatio:ratio(),maxHeight:700,objectFit:"contain"}}
          onLoad={e => {if (e.size.height && e.size.width) ratio.set(e.size.width/e.size.height);}}
          onError={() => failed.set(true)}/>
      </View>
      <If when={p.photo.caption}><Text style={{...small,textAlign:"center"}}>{p.photo.caption}</Text></If>
      <If when={zoom()}>
        <Dialog accessibilityLabel="查看大图" animation="fade" onCancel={() => zoom.set(false)}
          backdropStyle={{backgroundColor:"#111121ed"}} style={{width:"95%",height:"92%",alignSelf:"center",margin:"auto"}}>
          <View style={{backgroundColor:"#fff",borderRadius:32,alignSelf:"flex-end"}}>
            <Round label="关闭大图" icon="close" press={() => zoom.set(false)}/>
          </View>
          <Scroll maximumZoomScale={4} centerContent style={{flex:1}} contentStyle={{flexGrow:1}}>
            <Image src={src} onPress={() => zoom.set(false)}
              style={{flex:1,width:"100%",objectFit:"contain",cursor:"zoom-out"}}/>
          </Scroll>
        </Dialog>
      </If>
    </View>
  </If>;
}

type Fragment = {text:string; term?:Term; start:number; end:number};
type Block = {image:Photo} | {block:TextViewBlock} | {parts:Fragment[]; quote:boolean};
type Selection = Signal<{part:Fragment; end:number} | null>;

export function articleBlocks(d:Detail) {
  return articleLayout(d.item.body,d.item.images,terms(d)).blocks;
}

// Share attachment placement with the private review. Only standalone tokens
// can refer to images, and only to images returned with this revision.
export function articleLayout(body:string, images:Photo[] = [], remaining:Term[] = []) {
  const source = (body || "").replace(/\r\n?/g,"\n");
  const layout = /(?:^|\n\n)\[symbia-cover\]: attachment:([01])[ \t]*\n?$/.exec(source);
  const {blocks} = TextView.parse(layout ? source.slice(0,layout.index) : source,
    {html:false,math:false,preserveLineBreaks:true});
  const tokens:Block[] = layout ? [] : images.map(image=>({image}));
  let count = 0;
  function text(content:TextViewInline[],quote:boolean) {
    if (!content.length) return;
    if (!content.every(c=>c.type==="text" || c.type==="break")) {
      const paragraph:TextViewBlock = {type:"paragraph",content};
      tokens.push({block:quote ? {type:"blockquote",children:[paragraph]} : paragraph});
      return;
    }
    const value = content.map(t=>t.type === "text" ? t.text : "\n").join("");
    const parts:Fragment[] = [];
    let offset = 0;
    while (remaining.length && count < 6) {
      let first = value.length, match = -1;
      remaining.forEach((term,i)=>{
        const start = value.indexOf(term.label,offset);
        if (start >= 0 && start < first) {first=start;match=i;}
      });
      if (match === -1) break;
      if (first>offset) parts.push({text:value.slice(offset,first),start:offset,end:first});
      const term = remaining.splice(match,1)[0];
      offset = first+term.label.length;
      parts.push({text:term.label,term,start:first,end:offset});
      count++;
    }
    if (value.length > offset) parts.push({text:value.slice(offset),start:offset,end:value.length});
    if (parts.length) tokens.push({parts,quote});
  }
  // Resolve only standalone markers inside paragraphs. Quotes and list
  // items retain their own blocks, including the position of each image.
  function expand(block:TextViewBlock):TextViewBlock[] {
    if (block.type==="blockquote") return [{...block,children:block.children.flatMap(expand)}];
    if (block.type==="list") return [{...block,items:block.items.map(item=>
      ({...item,children:item.children.flatMap(expand)}))}];
    if (block.type!=="paragraph") return [block];
    const content = block.content;
    const result:TextViewBlock[] = [];
    let start = 0;
    function flush(end:number) {
      if (start<end) result.push({type:"paragraph",content:content.slice(start,end)});
    }
    for (const [i,c] of content.entries()) {
      if (c.type!=="image" || (i && content[i-1].type!=="break") ||
          (content[i+1] && content[i+1].type!=="break")) continue;
      const match = /^attachment:([1-9]\d*)$/.exec(c.src);
      if (!match) continue;
      flush(i-1);
      const index = Number(match[1]);
      if (layout && index !== Number(layout[1]) && images[index-1])
        result.push({type:"custom",name:"photo",data:images[index-1]});
      start=i+2;
    }
    if (!start) return [block];
    flush(content.length);
    return result;
  }
  for (const block of blocks.flatMap(expand)) {
    if (block.type==="custom" && block.name==="photo") tokens.push({image:block.data as Photo});
    else if (block.type==="blockquote" && block.children.length===1 && block.children[0].type==="paragraph") {
      text(block.children[0].content,true);
    } else if (block.type==="paragraph") text(block.content,false);
    else tokens.push({block});
  }
  return {blocks:tokens,cover:layout?.[1]==="0" ? undefined : images[0]};
}

function Paragraph(p:{ctx:Context;parts:Fragment[];quote:boolean;selection:Selection}) {
  const {parts,selection} = p;
  const value = parts.map(t=>t.text).join("");
  const chosen = () => {
    const current = selection();
    return current && parts.includes(current.part) ? current : null;
  };
  const split = () => chosen()?.end ?? value.length;
  const layout = () => ({fontSize:p.ctx.width() <= 700 ? 16 : 17,lineHeight:p.ctx.width() <= 700 ? 30 : 33,
    color:p.quote ? color.dim : color.body});
  let lines:string[] = [];
  function select(part:Fragment) {
    if (chosen()?.part===part) {selection.set(null);return;}
    // A note belongs below the line containing the term. Count UTF-16 offsets
    // from actual laid-out runs. A host without line metrics breaks after it.
    let end = 0;
    const inline = parts.filter(t => t.term);
    for (const run of lines) {
      const line = run.replace(/\ufffc/g,()=>inline.shift()?.text || "");
      const at = value.indexOf(line,end);
      if (at<0) break;
      end = at+line.length;
      if (end>=part.end) break;
    }
    end = Math.max(end,part.end);
    for (const f of parts) if (f.term && f.start<end && f.end>end) end = f.start;
    selection.set({part,end});
  }
  function run(start:number,end:number) {
    return parts.filter(t=>t.start<end && t.end>start).map(t=>t.term
      ? <View role="button" copyText={t.text} testID={"reader-term-"+t.text} accessibilityLabel={t.text} onPress={() => select(t)}
          style={{cursor:"pointer",backgroundColor:chosen()?.part===t ? "#ece7ff" : "transparent"}}>
          <Text style={{...layout(),color:color.primary,textDecorationLine:"underline"}}>{t.text}</Text>
        </View>
      : t.text.slice(Math.max(start-t.start,0),end-t.start));
  }
  return <View style={p.quote ? {backgroundColor:color.surface,borderTopRightRadius:12,borderBottomRightRadius:12,
    borderLeftWidth:3,borderLeftColor:color.primary,paddingHorizontal:16,paddingVertical:9} : {}}>
    <Text style={layout()} onTextLayout={e=>{if (!chosen()) lines=e.lines.map(l=>l.text);}}>{run(0,split())}</Text>
    <If when={chosen()}>
      <View style={{...padded,backgroundColor:color.light,paddingVertical:10,marginVertical:8}} testID="reader-term">
        <View style={row}>
          <Icon name="book" color={color.primary} size={18}/>
          <Text style={{...read,color:color.primary,flex:1,fontWeight:"700"}}>{chosen()?.part.text}</Text>
          <Round icon="close" size={28} label="收起概念解释" press={()=>selection.set(null)}/>
        </View>
        <Text style={read}>{chosen()?.part.term?.description}</Text>
      </View>
      <If when={split()<value.length}><Text style={layout()}>{run(split(),value.length)}</Text></If>
    </If>
  </View>;
}

export function Prose(p:{ctx:Context;detail:Detail}) {
  const selection:Selection = signal(null);
  const blocks = computed(() => articleBlocks(p.detail));
  return <View selectable style={{gap:19}}>
    <Each of={blocks()}>{get => {
      const b = get();
      if ("image" in b) return <PhotoBlock ctx={p.ctx} photo={b.image}/>;
      if ("parts" in b) return <Paragraph ctx={p.ctx} parts={b.parts} quote={b.quote} selection={selection}/>;
      return <TextView document={{blocks:[b.block]}} selectable links="report" contextMenu={[]}
        renderCustom={node=>node.name==="photo" ? <PhotoBlock ctx={p.ctx} photo={node.data as Photo}/> : <Text/>}
        onLinkPress={e=>reference(p.ctx,e.url)} renderImage={image=><Text style={read}>{image.alt || ""}</Text>}
        styles={{root:{fontSize:p.ctx.width()<=700 ? 16 : 17,lineHeight:32,color:color.body},
          heading:{...subhead,fontSize:p.ctx.width()<=700 ? 21:23,lineHeight:32,marginTop:5},
          link:{color:color.primary},blockquote:{backgroundColor:color.surface,borderLeftColor:color.primary}}}/>;
    }}</Each>
  </View>;
}
