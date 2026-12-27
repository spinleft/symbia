import { Text, View } from "nsh";
import { date, person } from "../reader/model";
import { color, line, read, small, subhead } from "../reader/ui";
import { surface } from "./common";
import { Actions, type Management, Row, summary } from "./admin-records";

const runStatus:Record<string,string> = {succeeded:"成功",failed:"失败",discarded:"未采用",uncertain:"结果未知",running:"运行中",cancelled:"已取消"};
const jobStatus:Record<string,string> = {pending:"排队中",running:"运行中",no_candidate:"无候选",checked:"已检查",done:"已完成",obsolete:"已过期",failed:"失败",uncertain:"结果未知"};
const purpose:Record<string,string> = {answer:"社区回答",maintenance:"讨论整理",discussion:"讨论总结",extract:"内容提取",reassess:"重新评估",first:"首次关联",extra:"补充关联",backfill:"历史整理",search:"社区搜索"};

export function Services(p:{admin:Management;data:any}) {
  const {admin,data} = p;
  const answerHint = data.answersStatus==="budget"?"社区问答剩余额度不足，请在「AI 运行」中核对总额度、问答额度和每日上限。"
    :data.answersStatus==="rate"?"社区问答请求过多，请稍后重试。"
    :data.answersStatus==="disabled"?"社区问答未开启，请核对社区模型配置和问答额度。":"";
  const flags:[string,boolean,string?][] = [
    ["GitHub 登录",data.githubReady],["社区模型",data.publicReady],
    ["当前可用的社区问答",data.answersReady,
      data.answersStatus==="budget"?"额度不足":data.answersStatus==="rate"?"请求过多":undefined],
    ["AI 讨论总结",data.discussionAnalysis],
    ["自定义个人模型",data.customModelsEnabled],["远程 MCP",!!data.mcpResource],
  ];
  return <View style={{gap:16}}>
    <View style={surface}>
      <Text style={subhead}>站点配置</Text>
      <Text style={small}>以下状态由部署配置决定，修改服务地址、模型或预算请联系站点维护者。</Text>
      <Each of={flags}>{item=>
        <Row title={item()[0]} badge={item()[2] || (item()[1]?"已开放":"未开放")} kind={item()[1]?"ready":""}/>}
      </Each>
      <If when={!!answerHint}><Text style={small}>{answerHint}</Text></If>
    </View>
    <View style={surface}>
      <Text style={subhead}>站点助手</Text>
      <If when={!data.agents?.length}><Text style={small}>尚未配置站点助手。</Text></If>
      <Each of={data.agents as any[]}>{agent=>{
        const a = agent();
        const label = a.enabled?"停用":"启用";
        return <View style={{...line,gap:5}}>
          <Row title={a.name} detail={a.owner?"所属成员 · "+person(admin.ctx,a.owner).name:"社区公共助手"}/>
          <Actions admin={admin} choices={[{label,url:"admin",payload:{action:a.enabled?"disable":"enable",target:a.id},
            warning:"将"+label+"「"+a.name+"」。此操作只更改助手的启用状态。",danger:a.enabled}]}/>
        </View>;
      }}</Each>
    </View>
  </View>;
}

export function Usage(p:{data:any}) {
  const {data:d} = p;
  const local = d.localSearchModel;
  const analysis = local && (d.localPostAnalysis || d.discussionAnalysis);
  const workloads = [d.localPostAnalysis && "帖子分析", d.discussionAnalysis && "讨论总结"].filter(Boolean).join("、");
  type Amount = number | "unlimited";
  const format = (value:Amount,unit=d.budgetUnit) => value==="unlimited"?"无限制":value==null?"未提供":Number(value).toLocaleString("zh-CN",{maximumFractionDigits:8})+
    (unit==="tokens"?" Token":unit==="usd"?" 美元":" "+(unit || ""));
  const ceiling = (value:Amount) => value===0?"0（未开启）":format(value);
  const limits:[string,number,Amount][] = [["总额度",d.spent,d.budget],[local?"搜索额度":"问答额度",d.answerSpent,d.answerBudget]];
  const stages = (Object.entries(d.stageBudgets || {}) as [string,Amount][])
    .filter(([name])=>!local || (name==="discussion" ? d.discussionAnalysis : d.localPostAnalysis));
  return <View style={{gap:16}}>
    <View style={surface}>
      <Text style={subhead}>{local&&!analysis?"本月社区搜索用量":"本月社区模型用量"}</Text>
      <Text style={small}>{analysis ? local+" · "+workloads+"与社区搜索共用额度，包含尚未结算的用量。个人提问和写作另计。"
        : local?local+" · 含已结算和待结算的搜索用量。个人提问与写作单独计费，后台任务使用演示模型。"
        : "含已结算和待结算的用量，问答额度计入总额度。"}</Text>
      <Each of={limits}>{limit=>{
        const [label,current,total] = limit();
        const percent = typeof total==="number" && total>0 && current!=null ? Math.max(0,Math.min(100,current*100/total)) : null;
        return <View style={{gap:6}}>
          <Text style={read}>{label}　{format(current)} / {ceiling(total)}</Text>
          <If when={percent!=null}>
            <View role="progressbar" accessibilityLabel={label} style={{height:8,backgroundColor:color.light,borderRadius:6}}>
              <View style={{width:percent+"%" as `${number}%`,height:8,backgroundColor:color.primary,borderRadius:6}}/>
            </View>
          </If>
        </View>;
      }}</Each>
      <If when={analysis}><Text style={small}>后台分析 {format(Math.max(0,d.spent-d.answerSpent))} · 社区搜索 {format(d.answerSpent)}</Text></If>
      <Text style={small}>每日上限 {ceiling(d.dailyBudget)} · 每位作者每日上限 {ceiling(d.authorDailyBudget)}</Text>
      <If when={!!local}><Text style={small}>所有本机搜索共用一份作者额度。</Text></If>
      <If when={stages.length>0}>
        <Text style={subhead}>后台任务月额度</Text>
        <Each of={stages}>{entry=>
          <Text style={small}>{purpose[entry()[0]] || entry()[0]} · {ceiling(entry()[1])}</Text>}
        </Each>
      </If>
      <Text style={small}>各项上限同时生效。无限制的项目仍统计用量，并受请求频率限制。</Text>
    </View>
    <If when={d.discussionAnalysis}>
      <View style={surface}>
        <Text style={subhead}>讨论总结队列</Text>
        <Each of={(d.discussionQueue || []) as any[]}>{entry=>
          <Row title={jobStatus[entry().status] || entry().status} badge={String(entry().count)} kind={entry().status}/>}
        </Each>
        <If when={!d.discussionQueue?.length}><Text style={small}>暂无讨论。</Text></If>
      </View>
    </If>
    <View style={surface}>
      <Text style={subhead}>知识提取队列</Text>
      <Each of={d.queue as any[]}>{entry=>
        <Row title={jobStatus[entry().status] || entry().status} badge={String(entry().count)} kind={entry().status}/>}
      </Each>
      <If when={!d.queue?.length}><Text style={small}>暂无任务。</Text></If>
      <Each of={Object.entries(d.backlog || {}) as [string,any][]}>{item=>
        <Text style={small}>{purpose[item()[0]] || item()[0]} · 等待 {item()[1].waiting} 项，最长 {Math.ceil(item()[1].oldestSeconds/60)} 分钟</Text>}
      </Each>
    </View>
    <View style={surface}>
      <Text style={subhead}>最近的调用</Text>
      <Each of={d.runs as any[]}>{run=>{
        const r = run();
        const usage = r.amount!=null ? format(r.amount,r.unit) : r.billing==="reserved" && r.reserved!=null && "预留 "+format(r.reserved,r.unit);
        return <View style={line}>
          <Row title={summary(purpose[r.workload] || purpose[r.purpose] || r.purpose,r.model)}
            detail={summary(date(r.createdAt),r.provider,usage,r.durationMs!=null && r.durationMs+" 毫秒",r.failureCode)}
            badge={runStatus[r.runStatus] || r.runStatus} kind={r.runStatus}/>
        </View>;
      }}</Each>
      <If when={!d.runs?.length}><Text style={small}>暂无调用记录。</Text></If>
    </View>
  </View>;
}
