import { cleanup, computed, signal, Text, View, type InputRef } from "nsh";
import { Input, TextView } from "nsh/base";
import { Icon } from "../ui";
import { answerHints } from "../domain/errors";
import { date, discussionBlocks, enc, outcomes, person, points, submission, type Question, type ReaderProps } from "./model";
import type { ReaderUpdates } from "./updates";
import { reference } from "./prose";
import { Arrow, Button, card, Choices, color, field, Fold, line, padded, Person, Quote, read, row, small, subhead, wrap } from "./ui";

const statuses: [string,string][] = [["open","待解决"],["partial","部分解决"],["resolved","已解决"]];

function Answer(p: ReaderProps & {answer:any; expand:()=>void}) {
  const {answer,ctx,thread} = p;
  const open = signal(false);
  const blocks:any[] = answer.blocks?.length ? answer.blocks : [{body:answer.answer,sources:answer.sources}];
  function source(r:any) {
    const id = r.itemId || p.detail.item.id;
    const kind = ({comment:"comment",question:"question",evidence:"practice",practice:"practice"} as Record<string,string>)[r.type];
    if (id === p.detail.item.id && kind) thread.show(kind,r.id);
    else if (id !== p.detail.item.id) ctx.go("/read/"+enc(id)+(kind ? "?"+kind+"Id="+enc(r.id) : ""));
    else p.expand();
  }
  return <View style={{...padded,backgroundColor:"#fff",padding:10}}
    ref={r=>thread.anchor("answer",answer.id,r,()=>{p.expand();open.set(true);})}>
    <Button label={ctx.state().demo?"社区 AI 解答 · 演示":"社区 AI 解答"} icon="agent" compact open={open()} press={()=>open.set(!open())}/>
    <If when={open()}>
      <Each of={blocks}>{b=>
        <View>
          <TextView markdown={b().body || ""} options={{images:false,html:false}} contextMenu={[]}
            styles={{root:read}} onLinkPress={e=>reference(ctx,e.url)}/>
          <If when={b().sources?.length}>
            <Fold title={"查看 "+b().sources.length+" 条来源"} muted>
              <Each of={b().sources as any[]}>{r=>
                <Text role="link" onPress={()=>source(r())} style={{...read,cursor:"pointer",color:color.primary}}>
                  {r().title || p.detail.item.title}
                </Text>}
              </Each>
            </Fold>
          </If>
        </View>}
      </Each>
      <If when={answer.requestedBy}>
        <Text style={small}>由 {person(ctx,answer.requestedBy).name} 申请公开解答</Text>
      </If>
    </If>
  </View>;
}

function QuestionCard(p:ReaderProps & {question:Question}) {
  const {ctx,thread,question:q} = p;
  const expanded = signal(false), busy = signal(false), status = signal(q.status);
  const followed = signal(!!ctx.state().followedQuestions?.includes(q.id)), demands = signal(q.demands || 1);
  let revision = q.revision;
  const answers = computed(()=>thread.answers().filter(a=>a.questionId===q.id));
  const replies = computed(()=>thread.comments().filter(c=>c.questionId===q.id));
  const owner = () => q.author===ctx.state().user?.id;
  async function update(next?:string) {
    if (!ctx.state().user) return ctx.go("/login");
    if (busy() || next===status()) return;
    busy.set(true);
    try {
      const path = "questions/"+enc(q.id);
      if (next) {
        await ctx.api(path+"/status",{revision,status:next});
        revision++;
        status.set(next);
        ctx.toast("问题状态已更新");
      } else {
        const response = await ctx.api(path+"/follow",{});
        demands.set(response.demands ?? demands()+1);
        followed.set(true);
        ctx.toast("有新进展时会通知你");
      }
      ctx.feedPages.invalidate();
      void ctx.refresh();
    } catch(e:any) {ctx.toast(e.message);} finally {busy.set(false);}
  }
  return <View style={padded} ref={r=>thread.anchor("question",q.id,r,()=>expanded.set(true))}>
    <View role="button" accessibilityLabel={q.body} accessibilityState={{expanded:expanded()}}
      onPress={()=>expanded.set(!expanded())} style={{...row,cursor:"pointer"}}>
      <Text style={small}>{statuses.find(s=>s[0]===status())?.[1] || "待解决"}</Text>
      <Text style={{...read,flex:1,fontWeight:600,color:color.ink}}>{q.body}</Text>
      <Arrow up={expanded()}/>
    </View>
    <If when={expanded()}>
      <View style={row}>
        <Person ctx={ctx} id={q.author} hideAvatar/>
        <Text style={small}>提问{demands()>1 ? " · "+demands()+" 人想知道" : ""}</Text>
      </View>
      <Each of={replies()}>{c=>
        <Text role="button" onPress={()=>thread.show("comment",c().id)} style={{...read,cursor:"pointer",numberOfLines:2}}>
          {person(ctx,c().author).name} · {c().body}
        </Text>}
      </Each>
      <Each of={answers()}>{a=>
        <Answer ctx={ctx} detail={p.detail} thread={thread} answer={a()} expand={()=>expanded.set(true)}/>}
      </Each>
      <View style={wrap}>
        <Button tone="soft" label="写回答" press={()=>{
          if (!ctx.state().user) return ctx.go("/login");
          thread.reply.set({label:"回答 · "+q.body,questionId:q.id});
          thread.jump();
        }}/>
        <If when={owner()} else={
          <Button label={followed()?"已关注问题":"我也想知道"} disabled={busy()||followed()} press={()=>update()}/>}>
          <Choices choices={statuses} value={status()} change={update} disabled={busy()}/>
        </If>
        <If when={!answers().length && ctx.state().answersReady}>
          <Button label="申请公开解答" press={()=>thread.prompt("public",q)}/>
        </If>
      </View>
      <If when={!answers().length && !ctx.state().answersReady && ctx.state().answersStatus}>
        <Text style={small}>{(answerHints as Record<string,string>)[ctx.state().answersStatus]}</Text>
      </If>
    </If>
  </View>;
}

export function Questions(p:ReaderProps) {
  return <Each of={p.thread.questions()}>{q=>
    <QuestionCard ctx={p.ctx} thread={p.thread} question={q()} detail={p.detail}/>}
  </Each>;
}

export function Practices(p:ReaderProps) {
  const {ctx,thread} = p;
  const show = signal(false);
  const claims = computed(()=>points(p.detail));
  const total = () => Math.max(thread.evidence().length, p.detail.item.reports?.total || 0);
  const summary = computed(()=>Object.keys(outcomes).flatMap(key=>{
    const n = Math.max(p.detail.item.reports?.[key] || 0,thread.evidence().filter(r=>r.outcome===key).length);
    return n ? [{key,label:outcomes[key]+" "+n}] : [];
  }));
  return <View style={{...line,gap:14}} ref={r=>thread.anchor("practices","all",r,()=>show.set(true))}>
    <View role="button" accessibilityLabel="实践反馈" accessibilityState={{expanded:show()}}
      onPress={()=>show.set(!show())} style={{...wrap,cursor:"pointer",paddingVertical:6}}>
      <Icon name="experiment" size={18} color={color.primary}/>
      <Text style={{...read,fontWeight:650,flexGrow:1}}>实践反馈 {total()}</Text>
      <View style={wrap}>
        <Each of={summary()}>{s=>
          <Text style={{...small,color:s().key==="success"?color.green:s().key==="failure"?color.red:"#965700"}}>{s().label}</Text>}
        </Each>
      </View>
      <Arrow up={show()}/>
    </View>
    <If when={show()}>
      <Button compact icon="edit" label="写实践反馈" press={()=>thread.prompt("feedback")}/>
      <If when={!thread.evidence().length}><Text style={small}>暂无公开的实践详情。</Text></If>
      <Each of={thread.evidence()}>{entry=>{
        const e = entry();
        const claim = () => claims().find(c=>c.id===e.claimId);
        return <View style={{...line,gap:8}} ref={r=>thread.anchor("practice",e.id,r,()=>show.set(true))}>
          <View style={wrap}>
            <Person ctx={ctx} id={e.author} hideAvatar/>
            <Text style={{...small,color:e.outcome==="success"?color.green:e.outcome==="failure"?color.red:"#965700"}}>{outcomes[e.outcome] || "待验证"}</Text>
            <If when={e.usedVersion && e.usedVersion!==p.detail.item.version}><Text style={small}>基于第 {e.usedVersion} 版</Text></If>
          </View>
          <If when={claim()}><Text style={small}>针对「{claim()?.text}」</Text></If>
          <Text style={read}>{e.body}</Text>
          <Each of={e.practices as any[]}>{practice=>{
            const data = practice().entry;
            return <View ref={r=>thread.anchor("practice",practice().id,r,()=>show.set(true))}>
              <Fold title="查看实践记录" muted>
                <View style={padded}>
                  <Text style={{...read,fontWeight:600}}>{data.title}</Text>
                  <Each of={[data.details?.problem,data.summary,data.conditions].filter(Boolean)}>{s=><Text style={read}>{s()}</Text>}</Each>
                  <Each of={data.details?.steps as any[]}>{(step,i)=>
                    <Text style={read}>{i()+1}. {step().action} {step().observation || ""}</Text>}
                  </Each>
                  <Each of={data.details?.limitations as string[]}>{s=><Text style={small}>局限 · {s()}</Text>}</Each>
                  <Each of={data.details?.hypotheses as any[]}>{h=>
                    <Text style={small}>{h().origin==="agent"?"AI 推测":"作者推测"} · {h().text}</Text>}
                  </Each>
                  <Each of={practice().links as any[]}>{l=>
                    <If when={l().title && l().id}><Button compact label={l().title} press={()=>ctx.go("/read/"+enc(l().id))}/></If>}
                  </Each>
                </View>
              </Fold>
            </View>;
          }}</Each>
        </View>;
      }}</Each>
    </If>
  </View>;
}

type CommentsProps = ReaderProps & {edge:number; updates:ReaderUpdates};

function DiscussionSummary(p:ReaderProps & {reveal:(id:string)=>void}) {
  const report = () => p.detail.reading?.discussion;
  const blocks = computed(()=>discussionBlocks(report(),p.thread.comments()));
  function note() {
    switch (report()?.status) {
      case "running":
      case "pending": return "正在整理最新讨论…";
      case "empty": return "目前还没有可归纳的讨论要点。";
      case "failed":
      case "uncertain": return "讨论总结暂不可用，可稍后刷新评论。";
      case "done": return blocks().length ? "" : "无法核对总结来源，请刷新评论。";
      default: return "暂无可供整理的评论。";
    }
  }
  return <View style={padded}>
    <If when={report()?.partial && (report()?.status==="empty" || blocks().length>0)}>
      <Text style={small}>本次仅整理了 {report()?.included} / {report()?.total} 条可引用评论，部分评论可能只取了片段。</Text>
    </If>
    <If when={note()}><Text style={small}>{note()}</Text></If>
    <Each of={blocks()}>{(block,i)=>
      <View style={{...(i() ? line : {}),gap:8}}>
        <Text style={read}>{block().body}</Text>
        <Each of={block().sources}>{source=>{
          const {comment,excerpt} = source();
          const name = () => person(p.ctx,comment.author).name;
          const kind = comment.parent ? "回复" : comment.questionId ? "回答" : "评论";
          return <View role="button" accessibilityLabel={"查看"+name()+"的"+kind+"原文"}
            onPress={()=>p.reveal(comment.id)}
            style={{borderLeftColor:color.primary,borderLeftWidth:2,paddingLeft:12,gap:3,cursor:"pointer"}}>
            <Text style={{...small,color:color.primary}}>{name()} · 查看{kind}原文</Text>
            <Text style={small}>{excerpt}</Text>
          </View>;
        }}</Each>
      </View>}
    </Each>
    <If when={blocks().length && report()?.model}>
      <Text style={small}>{report()?.model} · 根据公开评论整理</Text>
    </If>
  </View>;
}

export function Comments(p:CommentsProps) {
  const {ctx,thread,updates} = p;
  const draft = signal(""), sending = signal(false), highlighted = signal("");
  const report = () => p.detail.reading?.discussion;
  const enabled = () => !!thread.count() && !!(report() || (ctx.state()?.discussionAnalysis && updates.notice()));
  let reset:number|undefined, disposed = false;
  cleanup(()=>{disposed=true;clearTimeout(reset);});
  function reveal(id:string) {
    highlighted.set(id);
    thread.show("comment",id);
    clearTimeout(reset);
    reset=setTimeout(()=>highlighted.set(""),3000);
  }
  const post = submission(ctx);
  const user = () => ctx.state().user;
  const inputHeight = signal(46);
  let input:InputRef;
  thread.jump = () => {
    // A long, expanded summary can put the composer several screens down.
    thread.show(user() && updates.expanded() ? "reply" : "thread",p.detail.item.id);
    input?.focus();
  };
  async function submit() {
    const body = draft().trim();
    if (!body || sending() || !user()) return;
    const author = user().id;
    const {parent,questionId} = thread.reply() || {};
    if (parent && !thread.comments().some(c=>c.id===parent)) return ctx.toast("原评论已不可见，请重新选择回复对象。");
    sending.set(true);
    try {
      const {id} = await post("items/"+enc(p.detail.item.id)+"/comments",{body,parent,questionId});
      if (disposed || user()?.id!==author) return;
      updates.posted({id,author,parent,body,questionId,createdAt:new Date().toISOString()});
      thread.reply.set(null);
      draft.set("");
      ctx.toast(questionId ? "回答已发布" : "评论已发布");
      ctx.feedPages.invalidate();
      void ctx.refresh();
    } catch(e:any) {if (!disposed) ctx.toast(e.message);} finally {sending.set(false);}
  }
  return <View style={{...card,paddingHorizontal:p.edge,paddingVertical:25,gap:18}}
    ref={r=>thread.anchor("thread",p.detail.item.id,r)}>
    <View style={wrap}>
      <Text style={subhead}>评论 {thread.count()}</Text>
      <Button label="提问" press={()=>thread.prompt("ask")}/>
      <View style={{flexGrow:1}}/>
      <Button compact icon="refresh" label="刷新评论" disabled={updates.busy()} press={updates.refresh}/>
    </View>
    <If when={enabled()}>
      <View style={wrap}>
        <Button tone="soft" icon="agent" label="AI 讨论总结" open={updates.expanded()} press={updates.toggle}/>
        <If when={!updates.expanded() && !updates.notice() && (report()?.status==="pending" || report()?.status==="running")}>
          <Text style={small}>正在整理最新讨论…</Text>
        </If>
      </View>
      <If when={updates.expanded() && !updates.notice()}>
        <DiscussionSummary ctx={ctx} thread={thread} detail={p.detail} reveal={reveal}/>
      </If>
    </If>
    <If when={updates.notice()}><Text style={small}>{updates.notice()}</Text></If>
    <If when={user()} else={<Button label="登录后参与讨论" press={()=>ctx.go("/login")}/>}>
      <If when={thread.reply()}>
        <Button label={thread.reply()?.label || ""} icon="close" disabled={sending()} press={()=>thread.reply.set(null)}/>
      </If>
      <View style={row} ref={r=>thread.anchor("reply",p.detail.item.id,r)}>
        <Person ctx={ctx} id={user().id} hideName/>
        <Input ref={r=>input=r} accessibilityLabel="评论内容" testID="reader-input" multiline maxLength={12000}
          readonly={sending()} value={draft()} onChange={e=>draft.set(e.value)}
          onContentSizeChange={e=>inputHeight.set(Math.min(190,Math.max(46,e.size.height+22)))}
          placeholder={(thread.reply()?.label || "写下你的想法")+"…"}
          style={{...field,flex:1,height:inputHeight(),borderRadius:21}}/>
        <View role="button" accessibilityLabel="发送评论" disabled={!draft().trim() || sending()} onPress={submit}
          style={{height:44,width:44,borderRadius:23,alignItems:"center",justifyContent:"center",cursor:"pointer",
            backgroundColor:draft().trim() ? color.primary : color.well}}>
          <Icon name="send" color={draft().trim() ? "#fff" : color.dim} size={22}/>
        </View>
      </View>
    </If>
    <Each of={thread.comments()} key={c=>c.id}>{comment=>{
      const question = () => thread.questions().find(q=>q.id===comment().questionId);
      const parent = () => thread.comments().find(r=>r.id===comment().parent);
      return <View testID={"reader-comment-"+comment().id}
        style={{gap:4,borderRadius:12,backgroundColor:highlighted()===comment().id?color.light:"#fff"}}
        ref={r=>thread.anchor("comment",comment().id,r)}>
        <View style={row}>
          <Person ctx={ctx} id={comment().author} size={32}/>
          <Text style={{...small,flexGrow:1}}>{date(comment().createdAt)}</Text>
          <If when={user()}>
            <Button label="回复" compact disabled={sending()} press={()=>{
              thread.reply.set({parent:comment().id,questionId:comment().questionId,label:"回复 "+person(ctx,comment().author).name});
              thread.jump();
            }}/>
          </If>
        </View>
        <View selectable style={{paddingLeft:41,gap:5}}>
          <If when={question()}>
            <Text role="button" onPress={()=>thread.show("question",comment().questionId!)}
              style={{...small,color:color.primary,cursor:"pointer"}}>回答 · {question()?.body}</Text>
          </If>
          <If when={parent()}>
            <View role="button" accessibilityLabel="查看原评论" style={{cursor:"pointer"}} onPress={()=>reveal(comment().parent!)}>
              <Quote text={person(ctx,parent()!.author).name+"　"+parent()!.body}/>
            </View>
          </If>
          <Text style={read}>{comment().body}</Text>
        </View>
      </View>;
    }}</Each>
  </View>;
}
