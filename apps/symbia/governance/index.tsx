import { cleanup, computed, Scroll, signal, Text, View, type ScrollRef } from "nsh";
import type { Context } from "../core";
import { Icon } from "../ui";
import { enc, person } from "../reader/model";
import { Button, card, color, read, Round, row } from "../reader/ui";
import { heading, More, paged, Tools } from "./common";
import { audit, type Management, RecordCard } from "./admin-records";
import { Services, Usage } from "./dashboard";

export { Tasks } from "./tasks";

const areas = [
  ["reports","举报处理","inbox"],["content","帖子与评论","chat"],["claims","命题复核","books"],
  ["tasks","任务核验","experiment"],["members","成员管理","user"],["usage","AI 运行","pulse"],
  ["site","站点与助手","settings"],["history","操作记录","clock"],
];
const options:Record<string,string[][]> = {
  reports:[["open","待处理"],["resolved","已处理"],["all","全部"]],
  content:[["all","全部"],["discussed","有评论"],["quiet","无评论"]],
  claims:[["all","全部"],["candidate","待复核"],["disputed","有争议"],["reviewed","已核实"]],
  tasks:[["submitted","待审核"],["all","全部"],["open","待认领"],["claimed","核验中"],["accepted","已采纳"],["rejected","已退回"]],
  members:[["all","全部"],["member","成员"],["admin","管理员"],["banned","已停用"]],
  history:[["all","全部"],["content","内容"],["members","成员"],["agents","助手"]],
};
const hints:Record<string,string> = {
  members:"搜索昵称或账号", content:"搜索帖子或作者", reports:"搜索标题或举报原因",
  tasks:"搜索任务或提交人", claims:"搜索命题或原文", history:"搜索操作人、操作或对象",
};

function Records(p:{admin:Management;area:string}) {
  const {area,admin} = p;
  const {ctx} = admin;
  const local = area==="content" || area==="claims";
  const list = paged({
    filter:options[area][0][0],local,
    endpoint:(filter,q,cursor)=>{
      if (area==="claims") return "graph?cursor="+enc(cursor || "0");
      if (area==="content") return "feed?sort=latest&limit=30"+(cursor?"&cursor="+enc(cursor):"");
      const params = new URLSearchParams({filter});
      if (q) params.set("q",q);
      if (cursor) params.set("cursor",cursor);
      if (area==="tasks") return "/home/tasks?review=true&"+params;
      params.set("area",area);
      if (area==="history" && q) {
        const actions = Object.keys(audit).filter(key=>audit[key].includes(q));
        if (actions.length) params.set("actions",actions.join(","));
      }
      return "/home/admin?"+params;
    },
    read:async(path,signal)=>{
      const page = await ctx.api(path,undefined,{signal});
      if (!admin.valid()) throw new Error("账号或权限已变更，请重新登录。");
      return {rows:page.rows || page.tasks || page.claims || page.items || [],nextCursor:page.nextCursor};
    },
  });
  const shown = computed(()=>{
    if (!local) return list.rows();
    const q = list.query().trim().toLowerCase();
    return list.rows().filter(r=>{
      const status = area==="content" ? (r.comments?"discussed":"quiet") : r.status;
      if (list.filter()!=="all" && list.filter()!==status) return false;
      return !q || [r.id,r.title,r.body,r.excerpt,r.correction,r.conditions,r.author,person(ctx,r.author).name]
        .some(value=>typeof value==="string" && value.toLowerCase().includes(q));
    });
  });
  return <View style={{gap:16}}>
    <Tools list={list} choices={options[area]} placeholder={hints[area]} disabled={admin.busy()} wide={ctx.width()>810}/>
    <Each of={shown()}>{d=><RecordCard data={d()} admin={admin} area={area}/>}</Each>
    <More list={list} disabled={admin.busy()} empty={shown().length ? "" :
      list.cursor()?"已加载的记录中没有匹配结果，可继续查看更早的记录。":list.query().trim()?"当前列表没有匹配结果。":"暂无相关记录。"}/>
  </View>;
}

export function Admin(p:{ctx:Context}) {
  const {ctx} = p;
  const owner = ctx.state().user?.id;
  const wide = () => ctx.width()>810;
  const authorized = (user:any) => !!owner && user?.id===owner && user.role==="admin" && !user.banned;
  const busy = signal(false), notice = signal(""), data = signal<any>(null), area = signal("reports");
  const controller = new AbortController();
  cleanup(()=>controller.abort());
  const valid = () => !controller.signal.aborted && authorized(ctx.state()?.user);
  const active = computed(()=>areas.find(a=>a[0]===area())!);
  let scroller:ScrollRef;
  async function reload() {
    if (!valid()) return;
    busy.set(true);
    notice.set("正在读取…");
    data.set(null);
    const get = (path:string) => ctx.api(path,undefined,{signal:controller.signal});
    try {
      const [dashboard,state,reports,review] = await Promise.all([
        get("admin"),get("state"),get("/home/admin?area=reports&filter=open"),get("/home/tasks?review=true&filter=submitted"),
      ]);
      if (!valid()) return;
      if (!authorized(state.user)) throw new Error("账号或权限已变更，请重新登录。");
      const {agents,githubReady,publicReady,answersReady,answersStatus,mcpResource,customModelsEnabled,localSearchModel,localPostAnalysis} = state;
      data.set({...dashboard,agents,githubReady,publicReady,answersReady,answersStatus,mcpResource,customModelsEnabled,localSearchModel,
        localPostAnalysis,discussionAnalysis:state.discussionAnalysis,reportsPending:reports.pending,tasksPending:review.pending});
      notice.set("");
    } catch(e:any) {
      if (valid()) notice.set(e.message || "暂时无法读取，请刷新页面。");
    } finally {busy.set(false);}
  }
  const admin:Management = {ctx,owner,valid,busy,lock:b=>busy.set(b),reload:async()=>{
    void ctx.refresh();
    await reload();
  }};
  void reload();
  const buttons = () => <Each of={areas}>{entry=>{
    const [id,label,icon] = entry();
    const count = () => id==="reports"?data()?.reportsPending:id==="tasks"?data()?.tasksPending:0;
    const selected = () => area()===id;
    return <View role="button" accessibilityLabel={label} accessibilityState={{pressed:selected()}}
      disabled={busy()} onPress={()=>{area.set(id);scroller.scrollTo({y:0});}}
      style={{...row,paddingHorizontal:wide()?16:12,height:wide()?46:40,borderRadius:24,cursor:"pointer",
        backgroundColor:selected()?"#e7e1ff":"transparent",marginTop:wide()&&id==="members"?12:0}}
      hoverStyle={{backgroundColor:color.light}}>
      <Icon name={icon} color={selected()?color.primary:color.dim} size={19}/>
      <Text style={{...read,fontWeight:selected()?620:520,color:selected()?"#342467":color.body}}>{label}</Text>
      <If when={count()>0}>
        <Text style={{fontSize:12,paddingHorizontal:7,lineHeight:21,marginLeft:"auto",borderRadius:12,
          backgroundColor:color.primary,color:"#fff"}}>{count()}</Text>
      </If>
    </View>;
  }}</Each>;
  return <If when={valid()} else={
    <View style={{...row,flex:1,justifyContent:"center"}}>
      <Round icon="back" label="返回" press={ctx.back}/><Text style={heading}>仅社区管理员可以访问此页</Text>
    </View>}>
    <Scroll style={{flex:1}} ref={r=>scroller=r}
      contentStyle={{alignItems:"center",padding:wide()?20:10,paddingBottom:40}}>
      <View style={{width:"100%",maxWidth:1090,flexDirection:wide()?"row":"column",gap:wide()?26:15,alignItems:wide()?"flex-start":"stretch"}}>
        <View style={{...card,padding:wide()?14:10,gap:10,width:wide()?242:"100%",
          position:wide()?"sticky":"relative",top:0}}>
          <View style={row}><Round icon="back" label="返回" press={ctx.back}/><Text role="header" style={heading}>社区管理</Text></View>
          <If when={wide()} else={
            <Scroll horizontal scrollbar={false} contentStyle={{flexDirection:"row",gap:5}}>{buttons()}</Scroll>}>
            <View style={{gap:4}}>{buttons()}</View>
          </If>
        </View>
        <View style={{flex:wide()?1:"none",minWidth:0,gap:16}}>
          <View style={{...row,justifyContent:"space-between"}}>
            <Text style={heading}>{active()[1]}</Text>
            <Button label="刷新" tone="soft" icon="refresh" disabled={busy()} press={reload}/>
          </View>
          <If when={notice()}><Text role="status" style={read}>{notice()}</Text></If>
          <Each of={data() ? [data()] : []}>{dashboard=>
            <Each of={[area()]}>{key=>{
              if (key()==="usage") return <Usage data={dashboard()}/>;
              if (key()==="site") return <Services data={dashboard()} admin={admin}/>;
              return <Records admin={admin} area={key()}/>;
            }}</Each>}
          </Each>
        </View>
      </View>
    </Scroll>
  </If>;
}
