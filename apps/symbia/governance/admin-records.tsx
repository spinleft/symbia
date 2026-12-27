import { cleanup, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { Context } from "../core";
import { date, enc, person, submission } from "../reader/model";
import { Button, color, field, Fold, line, padded, Quote, read, row, small, subhead, wrap } from "../reader/ui";
import { Badge, surface, taskStatus, trailing } from "./common";

const status:Record<string,string> = {candidate:"待复核",reviewed:"已核实",disputed:"有争议",superseded:"已失效"};
export const audit:Record<string,string> = {
  promote:"设为管理员",ban:"停用账号",unban:"恢复账号",resolve:"处理举报",enable:"启用助手",
  disable:"停用助手",accept:"采纳核验",reject:"退回核验","review:withdrawn":"撤回帖子","review:published":"修订帖子",
  "review-claim":"复核命题",claim:"认领任务",submit:"提交核验",release:"释放任务",create:"发布帖子",
  "correct-claim":"纠正命题","split-concept":"拆分概念","question-status":"更新问题状态","withdraw-answer":"撤回回答",
};
export type Management = {
  ctx:Context; owner:string; valid:()=>boolean; busy:()=>boolean; lock:(busy:boolean)=>void; reload:()=>Promise<void>;
};
export type Action = {label:string; warning:string; url:string; payload:any; reason?:string; danger?:boolean};
export const summary = (...args:any[])=>args.filter(Boolean).join(" · ");

export function Actions(p:{admin:Management;choices:Action[]}) {
  const {admin} = p;
  const selected = signal<Action|null>(null), reason = signal(""), error = signal("");
  const send = submission(admin.ctx);
  function choose(next:Action|null) {
    selected.set(next);
    reason.set("");
    error.set("");
  }
  async function confirm() {
    const action = selected();
    if (!action || admin.busy() || !admin.valid()) return;
    if (action.reason && !reason().trim()) return;
    error.set("");
    admin.lock(true);
    try {
      const payload = action.reason ? {...action.payload,reason:reason().trim()} : action.payload;
      await send(action.url,payload);
      if (!admin.valid()) return;
      choose(null);
      admin.ctx.toast("管理操作已提交");
      await admin.reload();
    } catch(e:any) {error.set(e.message || "提交失败，请重试。");} finally {admin.lock(false);}
  }
  return <If when={selected()} else={
    <View style={trailing}>
      <Each of={p.choices}>{choice=>
        <Button label={choice().label} press={()=>choose(choice())} disabled={admin.busy()}
          tone={choice().danger?"danger":"soft"}/>}
      </Each>
    </View>}>
    {action=>
      <View style={padded}>
        <Text style={read}>{action().warning}</Text>
        <If when={action().reason}>
          <Input accessibilityLabel={action().reason} placeholder={"请填写"+action().reason} readonly={admin.busy()}
            value={reason()} onChange={e=>reason.set(e.value)} style={{...field,height:88,backgroundColor:"#fff"}}
            multiline maxLength={1000}/>
        </If>
        <If when={error()}><Text role="alert" style={{...small,color:color.red}}>{error()}</Text></If>
        <View style={trailing}>
          <Button label="取消" disabled={admin.busy()} press={()=>choose(null)}/>
          <Button label={"确认"+action().label} disabled={admin.busy() || (!!action().reason&&!reason().trim())}
            tone={action().danger?"danger":"solid"} press={confirm}/>
        </View>
      </View>}
  </If>;
}

export function Row(p:{title:string;detail?:string;badge?:string;kind?:string}) {
  return <View style={{...row,justifyContent:"space-between"}}>
    <View style={{flex:1,gap:3}}>
      <Text style={{...subhead,fontSize:16,fontWeight:600}}>{p.title}</Text>
      <If when={p.detail}><Text style={small}>{p.detail}</Text></If>
    </View>
    <If when={p.badge}><Badge text={p.badge!} kind={p.kind}/></If>
  </View>;
}

function Thread(p:{ctx:Context;id:string}) {
  const comments = signal<any[]>([]), note = signal("正在读取…");
  const abort = new AbortController();
  cleanup(()=>abort.abort());
  p.ctx.api("items/"+enc(p.id),undefined,{anonymous:true,signal:abort.signal}).then(response=>{
    comments.set(response.comments || []);
    note.set(comments().length ? "" : "暂无评论。");
  }).catch(()=>note.set("无法读取，请收起后重试。"));
  return <View style={{gap:12}}>
    <If when={note()}><Text style={small}>{note()}</Text></If>
    <Each of={comments()}>{c=>
      <View style={{...line,gap:5}}>
        <Text style={small}>{summary(person(p.ctx,c().author).name,date(c().createdAt))}</Text>
        <Text style={read}>{c().body}</Text>
      </View>}
    </Each>
  </View>;
}

function withdraw(id:string):Action {
  return {label:"撤回帖子",danger:true,reason:"撤回原因",url:"items/"+enc(id)+"/review",payload:{status:"withdrawn"},
    warning:"撤回后帖子将不再公开，配图会被删除，未完成的核验任务将关闭。此操作无法撤销。"};
}

export function RecordCard(p:{admin:Management;area:string;data:any}) {
  const {admin,area,data:d} = p;
  const {ctx,owner} = admin;
  const name = (id:string) => id ? person(ctx,id).name : "未署名";
  const post = (id:string,label="查看原帖") =>
    <View style={wrap}><Button compact label={label} icon="arrow" press={()=>ctx.go("/read/"+enc(id))}/></View>;
  if (area==="content") return <View style={surface}>
    <Row title={d.title} detail={summary(name(d.author),date(d.createdAt),"第 "+d.version+" 版")}/>
    {post(d.id,"查看帖子")}
    <Fold muted title={"查看评论（"+d.comments+"）"}><Thread id={d.id} ctx={ctx}/></Fold>
    <Actions admin={admin} choices={[withdraw(d.id)]}/>
  </View>;
  if (area==="reports") {
    const open = d.status==="open";
    const actions:Action[] = [{label:"标为已处理",url:"admin",payload:{action:"resolve",target:d.id},
      warning:"这条举报将移入已处理，帖子和作者状态保持不变。"}];
    if (d.available) actions.push(withdraw(d.itemId));
    return <View style={surface}>
      <Row title={d.title || "原帖已不可用"} detail={d.authorName || (d.author && name(d.author))}
        kind={open?"pending":"resolved"} badge={open?"待处理":"已处理"}/>
      <Quote text={d.reason}/>
      <If when={d.available}>{post(d.itemId,"查看原帖与讨论")}</If>
      <If when={open}><Actions admin={admin} choices={actions}/></If>
    </View>;
  }
  if (area==="tasks") {
    const url = "tasks/"+enc(d.id)+"/review";
    return <View style={surface}>
      <Row title={d.title} detail={summary(d.ownerName || (d.owner&&name(d.owner)),date(d.createdAt))}
        badge={taskStatus[d.status]||d.status} kind={d.status}/>
      <If when={d.result}><Quote text={d.result}/></If>
      <If when={d.challenge}><Text style={small}>提供了反例</Text></If>
      <If when={d.source}><Text style={small}>依据 · {d.source}</Text></If>
      {post(d.itemId)}
      <If when={d.status==="submitted"}>
        <If when={d.owner!==owner} else={<Text style={small}>你提交的核验需要其他管理员审核。</Text>}>
          <Actions admin={admin} choices={[
            {label:"采纳",url,payload:{accept:true},warning:d.challenge||d.source?
              "核验结果将以提交者的名义公开为评论，并写入实践反馈。":"核验结果将以提交者的名义公开为评论。"},
            {label:"退回",url,payload:{accept:false},danger:true,warning:"此核验将被退回，提交内容不会公开。"},
          ]}/>
        </If>
      </If>
    </View>;
  }
  if (area==="members") {
    const self = owner===d.id, moderator = d.role==="admin";
    const command = (action:string,warning:string,danger=false) =>
      ({label:audit[action],warning,danger,url:"admin",payload:{action,target:d.id}});
    return <View style={surface}>
      <Row title={d.name} detail={"@"+d.id+(self?" · 当前账号":"")}
        badge={d.banned?"已停用":moderator?"管理员":"成员"} kind={d.banned?"banned":""}/>
      <If when={!self && !moderator && d.id!=="symbia"}>
        <Actions admin={admin} choices={d.banned ? [command("unban","该成员将恢复社区访问权限。")] : [
          command("promote","此成员将获得审核内容、停用账号和授予管理权限的能力。此处无法撤销管理员身份。"),
          command("ban","此成员将无法继续发帖或使用个人服务。已发布的内容仍保留。",true),
        ]}/>
      </If>
    </View>;
  }
  if (area==="claims") {
    const choices = [
      ["reviewed","核实","标为已核实，保留原有措辞和依据。"],
      ["disputed","标记争议","将此命题标为有争议，提醒读者谨慎使用。"],
      ["superseded","标为失效","命题将从公开图谱中移除，相关引用可能失效。"],
    ].filter(([key])=>key!==d.status).map(([key,label,warning])=>({
      label,warning,reason:"复核理由",danger:key==="superseded",url:"claims/"+enc(d.id)+"/review",payload:{version:d.version,status:key},
    }));
    return <View style={surface}>
      <Row title={d.body} detail={summary(name(d.author),d.title)} badge={status[d.status]||d.status} kind={d.status}/>
      <If when={d.excerpt}><Quote text={d.excerpt}/></If>
      <If when={d.correction}><Text style={small}>作者纠正 · {d.correction}</Text></If>
      <If when={d.item}>{post(d.item,"查阅原文")}</If>
      <Actions admin={admin} choices={choices}/>
    </View>;
  }
  return <View style={surface}>
    <Row title={summary(d.actorName||name(d.actor),audit[d.action] || d.action)} detail={summary(date(d.createdAt),d.targetName || d.target)}/>
  </View>;
}
