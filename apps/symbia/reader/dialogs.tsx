import { cleanup, signal, Scroll, Text, View } from "nsh";
import { Dialog, Input } from "nsh/base";
import { modelLabel } from "../domain/knowledge-status";
import { usage } from "../domain/quota";
import { date, enc, outcomes, points, submission, type ReaderProps, type Submission } from "./model";
import { Prose } from "./prose";
import { Button, card, Choices, color, field, Fold, line, padded, read, Round, row, small, subhead, wrap } from "./ui";

const titles = {
  ai:"问问个人 AI", history:"引用与修订", ask:"向社区提问", report:"举报帖子",
  withdraw:"撤回帖子？", feedback:"写实践反馈", public:"申请社区 AI 公开解答？",
};
type Props = ReaderProps & { action:Submission; close:()=>void };

function History(p:Props) {
  const {ctx,detail:d} = p;
  const incoming = signal(d.backlinks || []), cursor = signal(d.nextBacklinkCursor);
  const busy = signal(false), error = signal(false);
  async function more() {
    if (!cursor() || busy()) return;
    busy.set(true);
    error.set(false);
    try {
      const result = await ctx.api("items/"+enc(d.item.id)+"?backlinkCursor="+enc(cursor()!),undefined,{anonymous:true});
      incoming.update(rows=>rows.concat(result.backlinks || []));
      cursor.set(result.nextBacklinkCursor);
    } catch {error.set(true);} finally {busy.set(false);}
  }
  const citations = (records:any[]) => <Each of={records}>{record=>
    <View style={{gap:4}}>
      <If when={record().status !== "withdrawn"} else={<Text style={small}>来源已撤回</Text>}>
        <Text role="link" style={{...read,color:color.primary,cursor:"pointer"}}
          onPress={()=>{p.close();ctx.go("/read/"+enc(record().target));}}>{record().title}</Text>
        <Text style={small}>{record().purpose==="evidence"?"引用依据":"延伸阅读"}{record().status==="changed" ? " · 有修订" : ""}</Text>
      </If>
      <If when={record().note}><Text style={read}>{record().note}</Text></If>
    </View>}
  </Each>;
  return <View style={{gap:13}}>
    <If when={d.item.conditions}><Text style={read}>{d.item.conditions}</Text></If>
    <If when={d.links?.length}><Text style={subhead}>本帖引用</Text>{citations(d.links!)}</If>
    <If when={incoming().length}><Text style={subhead}>引用这篇帖子的文章</Text>{citations(incoming())}</If>
    <If when={cursor()}><Button label={error()?"读取失败，重新加载":"查看更多引用"} disabled={busy()} press={more}/></If>
    <If when={!incoming().length && !d.links?.length}><Text style={read}>暂时没有引用记录。</Text></If>
    <Text style={subhead}>修订记录</Text>
    <Each of={d.revisions?.length ? d.revisions : [d.item]}>{rev=>
      <If when={!["withdrawn","draft"].includes(rev().status)}>
        <View style={line}>
          <Fold muted title={"第 "+rev().version+" 版"+(rev().version===d.item.version?" · 当前":"")+"　"+date(rev().createdAt)}>
            <Text style={subhead}>{rev().title}</Text>
            <If when={rev().reason}><Text style={small}>{rev().reason}</Text></If>
            <Prose ctx={ctx} detail={{item:{...rev(),images:[]},comments:[]}}/>
            <If when={rev().conditions}><Text style={small}>{rev().conditions}</Text></If>
          </Fold>
        </View>
      </If>}
    </Each>
  </View>;
}

function PromptForm(p:Props) {
  const {ctx,thread,detail,action} = p;
  const {item} = detail;
  const {type,question} = action;
  const connections:any[] = ctx.state().connections || [];
  const models = connections.filter(c=>c.ready && !c.interactiveOnly).flatMap(c=>(c.models || []).map((model:string)=>({
    connection:c, model, label:[model,c.name,c.host || c.provider].filter(Boolean).join(" · "),
  })));
  const model = signal("0"), ask = type==="ai", demo = !!ctx.state().demo;
  const noModel = ask && (!models.length || !ctx.state().user);
  const outcome = signal("success"), version = signal(String(item.version)), claim = signal("");
  const versions = [...new Set([item.version,...(detail.revisions || [])
    .filter(r=>r.version && !["draft","withdrawn"].includes(r.status)).map(r=>r.version)])];
  const targets = points(detail).filter(c=>c.id);
  const value = signal(""), busy = signal(false), error = signal(""), response = signal<any>(null);
  const text = {
    ask:["问题会在这篇帖子下公开，有新回答时会通知你。","你想进一步了解什么？","发布问题",500],
    report:["请说明《"+item.title+"》中需要管理员核查的内容。","举报原因","提交举报",1000],
    feedback:["这条反馈将随帖子公开，请勿包含私密信息。","你在什么情况下尝试了什么？结果如何？","公开发布",5000],
    ai:["","围绕这篇帖子提问…","发送",4000],
    withdraw:["《"+item.title+"》将从社区移除，原链接也将失效。此操作无法撤销。","","确认撤回",0],
    public:[demo?"使用演示模型生成公开解答，解答、来源和申请人将在联调站显示。":"问题和相关公开资料将发送给模型并使用社区额度。解答、来源和申请人将公开展示。","","确认申请",0],
    history:["","","",0],
  } as const;
  const [hint,placeholder,label,max] = text[type];
  const send = submission(ctx);
  const account = ctx.state().user?.id;
  let disposed = false;
  cleanup(()=>{disposed=true;});
  async function submit() {
    const body = value().trim();
    if (busy() || (max && !body)) return;
    if (account!==ctx.state().user?.id) return p.close();
    busy.set(true);
    error.set("");
    response.set(null);
    try {
      let message = "";
      if (ask) {
        const choice = models[Number(model())];
        const reply = await send("ask",{message:body,itemId:item.id,connectionId:choice.connection.id,
          model:choice.model,temporary:true,useExperiences:false,history:[],
          ...(choice.connection.settingsVersion && {settingsVersion:choice.connection.settingsVersion})});
        if (!disposed) response.set(reply);
        return;
      }
      if (type==="ask") {
        const {id} = await send("items/"+enc(item.id)+"/questions",{body,version:item.version});
        thread.questions.update(qs=>[...qs,{id,author:account,status:"open",revision:1,body}]);
        thread.show("question",id);
        message="问题已发布";
      } else if (type==="public" && question) {
        const {answer} = await send("public-answers",{questionId:question.id,version:item.version,confirmed:true});
        thread.answers.update(rows=>[answer,...rows]);
        thread.show("answer",answer.id);
        message="公开解答已发布";
      } else if (type==="feedback") {
        const payload = {itemId:item.id,body,outcome:outcome(),usedVersion:Number(version()),expectedVersion:item.version,
          ...(claim() && {claimId:claim()}), confirmed:true};
        const {id,duplicate} = await send("outcomes",payload);
        if (!duplicate) {
          thread.evidence.update(rows=>[{...payload,id,author:account,practices:[]},...rows]);
          thread.show("practice",id);
        }
        message=duplicate?"这条反馈已提交过了。":"实践反馈已发布";
      } else if (type==="report") {
        await send("reports",{itemId:item.id,reason:body});
        message="举报已提交给管理员";
      } else if (type==="withdraw") {
        await send("items/"+enc(item.id)+"/review",{status:"withdrawn",reason:"作者主动撤回"});
        message="帖子已撤回";
      }
      void ctx.refresh();
      if (!disposed) {
        p.close();
        if (type==="withdraw") ctx.go("/");
        ctx.toast(message);
      }
    } catch(e:any) {if (!disposed) error.set(e.message || "暂时无法提交，请稍后再试。");}
    finally {if (!disposed) busy.set(false);}
  }
  if (noModel) return <View style={{gap:15}}>
    <Text style={read}>{account?"请先连接个人模型并授权额度。":"登录后即可使用自己的模型提问。"}</Text>
    <Button label={account?"管理个人模型":"登录共栖"} tone="soft" press={()=>{p.close();ctx.go(account?"/settings/agent":"/login");}}/>
  </View>;
  return <View style={{gap:15}}>
    <If when={ask}>
      <Text style={read}>{item.title}</Text>
      <If when={models.length>1}>
        <Choices choices={models.map((m,i)=>[String(i),m.label])} value={model()} change={v=>model.set(v)} disabled={busy()}/>
      </If>
      <If when={models[Number(model())]?.connection.monthlyLimit!=null}>
        <Text style={small}>本月用量（上次同步） · {usage(models[Number(model())].connection)}</Text>
      </If>
      <Text style={small}>{models[Number(model())]?.connection.provider==="demo" || models[Number(model())]?.connection.id==="demo"
        ? "演示模型 · 站内模拟回答，不调用外部模型。"
        : "真实模型 · "+models[Number(model())]?.label+" 将收到你的问题、本帖片段和相关公开帖子、实践与反馈，可能产生费用。不读取个人经验或历史对话。"}</Text>
    </If>
    <If when={hint}><Text style={small}>{hint}</Text></If>
    <If when={type==="feedback"}>
      <View style={wrap}>
        <Choices choices={["success","partial","failure","challenge"].map(k=>[k,outcomes[k]])} value={outcome()}
          change={v=>outcome.set(v)} disabled={busy()}/>
        <If when={versions.length>1}>
          <Choices choices={versions.map(v=>[String(v),"参考第 "+v+" 版"])} value={version()} disabled={busy()}
            change={v=>{version.set(v); claim.set("");}}/>
        </If>
      </View>
      <If when={targets.length && Number(version())===item.version}>
        <Choices choices={[["","针对整篇帖子"],...targets.map(c=>[c.id,c.text] as [string,string])]}
          value={claim()} change={v=>claim.set(v)} disabled={busy()}/>
      </If>
    </If>
    <If when={ask}>
      <View style={wrap}>
        <Each of={["这篇帖子的核心观点是什么？","作者具体是怎么做的？","哪些结论还需要验证？"]}>{s=>
          <Button compact label={s()} tone="soft" disabled={busy()} press={()=>value.set(s())}/>}
        </Each>
      </View>
    </If>
    <If when={max>0}>
      <Input style={{...field,height:112}} multiline readonly={busy()} placeholder={placeholder} accessibilityLabel={placeholder}
        maxLength={max} value={value()} onChange={e=>value.set(e.value)}/>
    </If>
    <If when={error()}><Text style={{...small,color:color.red}}>{error()}</Text></If>
    <View style={{...row,justifyContent:"flex-end"}}>
      <Button label="取消" press={p.close}/>
      <Button tone={type==="withdraw"?"danger":"solid"} label={busy()?"正在提交…":label}
        press={submit} disabled={busy() || (max>0 && !value().trim())}/>
    </View>
    <If when={response()}>
      <View selectable style={padded}>
        <Text style={small}>{modelLabel(response())}</Text>
        <Text style={read}>{response().answer || "这次没有得到回答。"}</Text>
        <Each of={response().sources as any[]}>{(s,index)=>
          <If when={response().answer?.includes("["+(index()+1)+"]")}><Text style={small}>[{index()+1}] {s().title}</Text></If>}
        </Each>
      </View>
    </If>
  </View>;
}

export function ReaderDialog(p:Props) {
  const history = p.action.type==="history";
  return <Dialog accessibilityLabel={titles[p.action.type]} animation="fade" onCancel={p.close}
    backdropStyle={{backgroundColor:"#17142d55"}} closeOnBackdropPress
    style={{...card,margin:"auto",alignSelf:"center",width:"92%",maxWidth:history?620:495,maxHeight:"86%",padding:22,gap:14}}>
    <View style={{...row,justifyContent:"space-between"}}>
      <Text style={{...subhead,flex:1,fontSize:20}}>{titles[p.action.type]}</Text>
      <Round icon="close" label="关闭" press={p.close}/>
    </View>
    <Scroll style={{flexShrink:1}}>
      <If when={history} else={<PromptForm {...p}/>}>
        <History {...p}/>
      </If>
    </Scroll>
  </Dialog>;
}
