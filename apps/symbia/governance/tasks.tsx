import { cleanup, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { Context } from "../core";
import { Icon } from "../ui";
import { date, enc, person, submission } from "../reader/model";
import { Button, color, field, Fold, line, read, Round, row, small, subhead, wrap } from "../reader/ui";
import { Badge, heading, More, paged, surface, taskStatus, Tools, trailing } from "./common";

type Task = {
  id:string; title:string; itemId:string; itemTitle?:string; owner?:string; status:string; createdAt:string;
  result?:string; challenge?:boolean; source?:string;
};
type Draft = {result:string; challenge:boolean; source:string};
const tabs = [["all","全部"],["open","待认领"],["mine","我的任务"],["accepted","已采纳"]];
const notices = {claim:"已认领，可在「我的任务」中继续。",release:"已取消认领",submit:"已提交，等待管理员审核。"};

export function Tasks(p:{ctx:Context}) {
  const {ctx} = p;
  const account = ctx.state().user;
  const user = !account?.banned && account;
  const locked = signal(false);
  const drafts = new Map<string,Draft>();
  const actions = new Map<string,ReturnType<typeof submission>>();
  let disposed = false;
  cleanup(()=>{disposed=true;});
  const list = paged({
    filter:"all",
    endpoint:(filter,q,cursor)=>{
      const params = new URLSearchParams({filter});
      if (q) params.set("q",q);
      if (cursor) params.set("cursor",cursor);
      return "/home/tasks?"+params;
    },
    read:async(path,abort)=>{
      const page = await ctx.api(path,undefined,{anonymous:!user,signal:abort});
      return {rows:page.tasks,nextCursor:page.nextCursor};
    },
  });
  function TaskCard(props:{task:Task}) {
    const {task} = props;
    const mine = !!user && task.owner===user.id;
    const draft = drafts.get(task.id) || {result:"",challenge:false,source:""};
    const result = signal(draft.result), source = signal(draft.source), challenge = signal(draft.challenge);
    const edit = signal(""), error = signal("");
    const busy = () => locked() || list.loading();
    function update() {
      drafts.set(task.id,{result:result(),challenge:challenge(),source:source()});
    }
    function mode(value="") {error.set("");edit.set(value);}
    async function change(action:keyof typeof notices,body:Record<string,unknown>={}) {
      if (busy() || disposed) return;
      if (!user) return ctx.go("/login");
      if (user.id !== ctx.state().user?.id || ctx.state().user?.banned) return ctx.toast("登录状态已变化，请刷新页面。");
      error.set("");
      locked.set(true);
      const send = actions.get(task.id) || submission(ctx);
      actions.set(task.id,send);
      try {
        await send("tasks/"+enc(task.id)+"/"+action,body);
        if (disposed) return;
        actions.delete(task.id);
        drafts.delete(task.id);
        ctx.toast(notices[action]);
        if (action==="claim" && list.filter()==="open") list.filter.set("mine");
        await list.load();
        if (list.error()) list.error.set("操作已提交，请刷新核对任务状态。"+list.error());
        void ctx.refresh();
      } catch(e:any) {if (!disposed) error.set(e.message || "提交失败，请重试。");}
      finally {if (!disposed) locked.set(false);}
    }
    return <View style={{...surface,padding:ctx.width()<660?19:27}}>
      <View style={wrap}>
        <Badge text={mine && task.status==="claimed"?"我已认领":taskStatus[task.status] || task.status} kind={task.status}/>
        <If when={task.owner}><Text style={small}>{mine?"我":person(ctx,task.owner!).name}</Text></If>
        <View style={{flex:1}}/><Text style={small}>{date(task.createdAt)}</Text>
      </View>
      <Text style={{...subhead,fontSize:ctx.width()<660?17:20}}>{task.title}</Text>
      <View style={{...row,cursor:"pointer"}} role="link" onPress={()=>ctx.go("/read/"+enc(task.itemId))}>
        <Icon name="book" size={17} color={color.primary}/>
        <Text style={{...read,fontSize:14,color:color.primary,flexShrink:1}}>{task.itemTitle || "查看原帖"}</Text>
        <Icon name="arrow" size={16} color={color.primary}/>
      </View>
      <If when={(mine || task.status==="accepted") && task.result}>
        <View style={line}>
          <Fold muted title={task.status==="accepted"?"查看核验结果":"查看我的提交"}>
            <Text style={read}>{task.result}</Text>
            <If when={task.challenge}><Text style={small}>提供了反例</Text></If>
            <If when={task.source}><Text style={small}>依据 · {task.source}</Text></If>
          </Fold>
        </View>
      </If>
      <If when={!account?.banned && task.status==="open"}>
        <View style={trailing}><Button tone="solid" label={user?"认领任务":"登录后认领"} press={()=>change("claim")} disabled={busy()}/></View>
      </If>
      <If when={mine && task.status==="claimed"}>
        <If when={!edit()}>
          <View style={trailing}>
            <Button label="取消认领" tone="soft" press={()=>mode("release")} disabled={busy()}/>
            <Button label="填写核验结果" tone="solid" press={()=>mode("submit")} disabled={busy()}/>
          </View>
        </If>
        <If when={edit()==="release"}>
          <Text style={read}>取消后将清空本页的未提交内容，其他人可以重新认领。</Text>
          <View style={trailing}>
            <Button label="保留任务" tone="soft" press={()=>mode()} disabled={busy()}/>
            <Button label="确认取消认领" tone="danger" press={()=>change("release")} disabled={busy()}/>
          </View>
        </If>
        <If when={edit()==="submit"}>
          <View style={{...line,gap:9}}>
            <Text style={read}>核验结果</Text>
            <Input multiline maxLength={12000} readonly={busy()} accessibilityLabel="核验结果" value={result()}
              placeholder="你查到了什么，或在什么条件下观察到了什么？" style={{...field,height:112}}
              onChange={e=>{result.set(e.value);update();}}/>
            <Text style={read}>依据（可选）</Text>
            <Input maxLength={512} readonly={busy()} accessibilityLabel="依据" value={source()} placeholder="例如，资料名称与页码"
              style={{...field,height:44}} onChange={e=>{source.set(e.value);update();}}/>
            <View role="checkbox" accessibilityState={{checked:challenge()}} disabled={busy()}
              style={{...row,cursor:"pointer",paddingVertical:7}} onPress={()=>{challenge.set(!challenge());update();}}>
              <View style={{width:19,height:19,borderRadius:4,borderWidth:1,borderColor:color.primary,
                backgroundColor:challenge()?color.primary:"#fff"}}>
                <If when={challenge()}><Icon name="check" color="#fff" size={17}/></If>
              </View>
              <Text style={{...read,flex:1}}>结果与原帖结论不同，可以作为反例</Text>
            </View>
            <Text style={small}>提交后无法修改。管理员采纳后，结果会署名公开。填写依据或提供反例时，还会记入实践反馈。</Text>
            <View style={trailing}>
              <Button label="收起" tone="soft" press={()=>mode()} disabled={busy()}/>
              <Button label="提交审核" tone="solid" disabled={busy()||!result().trim()}
                press={()=>change("submit",{result:result().trim(),challenge:challenge(),...(source().trim()&&{source:source().trim()})})}/>
            </View>
          </View>
        </If>
      </If>
      <If when={error()}><Text role="alert" style={{...read,color:color.red}}>{error()}</Text></If>
    </View>;
  }
  return <Scroll style={{flex:1}} contentStyle={{alignItems:"center",padding:ctx.width()<660?10:22,paddingBottom:44}}>
    <View style={{width:"100%",maxWidth:890,gap:16}}>
      <View style={row}>
        <Round label="返回" icon="back" press={ctx.back}/>
        <Text role="header" style={{...heading,flex:1}}>社区任务</Text>
        <Button label="刷新" icon="refresh" tone="soft" disabled={locked()||list.loading()} press={()=>list.load()}/>
      </View>
      <Text style={{...read,color:color.dim,fontSize:14}}>认领一个问题，查阅原帖或亲自尝试。核验结果经管理员采纳后，会以你的名义公开为评论。</Text>
      <Tools list={list} placeholder="搜索任务或原帖" choices={tabs.filter(t=>user || t[0]!=="mine")} disabled={locked()} wide={ctx.width()>660}/>
      <Each of={list.rows()}>{task=><TaskCard task={task()}/>}</Each>
      <More list={list} disabled={locked()} empty={list.rows().length ? "" : list.query().trim() ? "没有匹配的任务。" : "这里暂时没有任务。"}/>
    </View>
  </Scroll>;
}
