import { cleanup, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../ui";
import { Button, card, color, read, row, small, wrap } from "../reader/ui";

export const taskStatus:Record<string,string> = {
  open:"待认领",claimed:"核验中",submitted:"待审核",accepted:"已采纳",rejected:"已退回",
};
export const heading = {fontSize:21,fontWeight:650,color:color.ink,lineHeight:31} as const;
export const surface = {...card,padding:22,gap:12} as const;
export const trailing = {...wrap,justifyContent:"flex-end"} as const;

type ListOptions = {
  endpoint:(filter:string,q:string,cursor:string)=>string;
  read:(path:string,abort:AbortSignal)=>Promise<{rows:any[];nextCursor?:string|null}>;
  filter:string; local?:boolean;
};

// One request owns the list. Filtering or leaving this page cancels both
// pending debounce and earlier pages, even if they return out of order.
export function paged(options:ListOptions) {
  const rows = signal<any[]>([]), query = signal(""), filter = signal(options.filter);
  const loading = signal(false), error = signal(""), cursor = signal("");
  let controller:AbortController|undefined, timer:number|undefined, disposed = false;
  function cancel() {
    controller?.abort();
    clearTimeout(timer);
  }
  cleanup(()=>{disposed=true;cancel();});
  async function load(append=false) {
    cancel();
    if (disposed || (append && !cursor())) return;
    const current = new AbortController();
    controller = current;
    const path = options.endpoint(filter(),query().trim(),append?cursor():"");
    loading.set(true);
    error.set("");
    if (!append) {rows.set([]);cursor.set("");}
    try {
      const page = await options.read(path,current.signal);
      if (current.signal.aborted) return;
      const unique = new Map(rows().map(r=>[r.id,r]));
      for (const record of page.rows) if (!unique.has(record.id)) unique.set(record.id,record);
      rows.set([...unique.values()]);
      if (page.nextCursor!=null && String(page.nextCursor)===cursor()) {
        cursor.set("");
      } else cursor.set(String(page.nextCursor??""));
    } catch(e:any) {
      if (!current.signal.aborted) error.set(e.message || "加载失败，请重试。");
    } finally {if (!current.signal.aborted) loading.set(false);}
  }
  function select(value:string) {
    filter.set(value);
    if (!options.local) void load();
  }
  function search(value:string) {
    query.set(value);
    if (options.local) return;
    cancel();
    loading.set(true);
    error.set("");
    rows.set([]);
    cursor.set("");
    timer=setTimeout(()=>load(),220);
  }
  void load();
  return {rows,query,filter,loading,error,cursor,search,select,load};
}
export type Listing = ReturnType<typeof paged>;

export function Tools(p:{list:Listing; choices:string[][]; placeholder:string; disabled:boolean; wide:boolean}) {
  const {list} = p;
  return <View style={{...wrap,gap:12,justifyContent:"space-between",alignItems:p.wide?"center":"stretch",
    flexDirection:p.wide?"row":"column"}}>
    <View style={{...card,...wrap,gap:3,padding:4,alignSelf:"flex-start",maxWidth:"100%"}}>
      <Each of={p.choices}>{choice=>{
        const active = () => list.filter()===choice()[0];
        return <View role="button" accessibilityLabel={choice()[1]} accessibilityState={{pressed:active()}}
          disabled={p.disabled} onPress={()=>list.select(choice()[0])}
          style={{paddingHorizontal:p.wide?15:10,paddingVertical:9,borderRadius:20,cursor:"pointer",
            backgroundColor:active()?"#e7e1ff":"#fff"}} hoverStyle={{backgroundColor:color.light}}>
          <Text style={{fontSize:14,fontWeight:active()?620:500,color:active()?"#342467":color.dim}}>{choice()[1]}</Text>
        </View>;
      }}</Each>
    </View>
    <View style={{...card,...row,paddingHorizontal:16,height:44,...(p.wide?{flex:"1 1 195px",maxWidth:320}:{})}}>
      <Icon name="search" size={17}/>
      <Input accessibilityLabel={p.placeholder} placeholder={p.placeholder} value={list.query()}
        maxLength={180} readonly={p.disabled} style={{flex:1,minWidth:0,fontSize:14,color:color.ink,height:40}}
        onChange={e=>list.search(e.value)} onSubmit={()=>{if (!p.disabled) void list.load();}}/>
    </View>
  </View>;
}

export function More(p:{list:Listing;empty:string;disabled:boolean}) {
  const {list} = p;
  return <View style={{gap:10,alignItems:"center"}}>
    <If when={list.loading()}><Text role="status" style={small}>正在读取…</Text></If>
    <If when={list.error()}><Text role="alert" style={{...read,color:color.red}}>{list.error()}</Text></If>
    <If when={!list.loading() && !list.error() && p.empty}><Text style={read}>{p.empty}</Text></If>
    <If when={!list.loading() && (list.cursor() || list.error())}>
      <Button label={list.error()?"重新读取":"显示更多"} tone="soft" disabled={p.disabled}
        press={()=>list.load(!!list.cursor())}/>
    </If>
  </View>;
}

export function Badge(p:{text:string;kind?:string}) {
  const good = () => ["accepted","open","resolved","ready"].includes(p.kind || "");
  const warn = () => ["pending","banned","failed","uncertain","disputed","rejected"].includes(p.kind || "");
  return <Text style={{...small,paddingHorizontal:11,paddingVertical:3,borderRadius:16,fontWeight:550,
    backgroundColor:good()?"#e1f7ed":warn()?"#fff0dc":"#e7e1ff",
    color:good()?color.green:warn()?"#9a4a12":"#342467"}}>{p.text}</Text>;
}
