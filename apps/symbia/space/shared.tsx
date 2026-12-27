import { signal, cleanup, Text, View, type JSX, type Signal } from "nsh"
import { Input, Select } from "nsh/base"
import type { Context } from "../core"
import { Icon } from "../ui"

export const primary = "#5c48c6", lavender = "#e7e1ff", ink = "#1c1b25", dim = "#606071", soft = "#f8f8fe"
export const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const
export const wrap = { ...row, flexWrap: "wrap" } as const
export const card = {
  backgroundColor: "#fff", borderRadius: 22, borderWidth: 1, borderColor: "#e9e8f4",
  boxShadow: "0 1px 4px #261a530b", overflow: "hidden",
} as const
export const panel = { ...card, padding: 19, gap: 12 }
export const heading = { fontSize: 22, fontWeight: 700, color: ink, lineHeight: 32 }
export const title = { fontSize: 17, fontWeight: 650, color: ink, lineHeight: 26 }
export const body = { fontSize: 15, color: ink, lineHeight: 25 }
export const hint = { fontSize: 13, color: dim, lineHeight: 21 }
export const inset = { backgroundColor: soft, padding: 15, borderRadius: 15, gap: 8 }
export const outcomes: Record<string,string> = {
  success:"成功", partial:"部分成功", failure:"未成功", unverified:"尚未验证", challenge:"提出质疑", reference:"补充资料",
}
export const enc = encodeURIComponent
export const authorPath = (id: string) => "/u/" + enc(id)
export const readPath = (id: string) => "/read/" + enc(id)
export const marked = (ctx: Context, kind: string, id: string) =>
  !!ctx.state().marks?.some((m: any) => m.kind === kind && m.target === id)
export const person = (ctx: Context, id: string) =>
  ctx.state().users?.find((u: any) => u.id === id) || { id, name: id }
export const words = (query: string, values: unknown[]) => {
  const text = values.join(" ").toLowerCase()
  return query.trim().toLowerCase().split(/\s+/).every(w => text.includes(w))
}
export function date(value: string) {
  const d = new Date(value)
  if (!Number.isFinite(d.getTime())) return ""
  const minutes = Math.floor((Date.now() - d.getTime()) / 60000)
  if (minutes >= 0 && minutes < 1440) return minutes < 1 ? "刚刚" :
    minutes < 60 ? minutes + " 分钟前" : Math.floor(minutes/60) + " 小时前"
  return (d.getFullYear() === new Date().getFullYear() ? "" : d.getFullYear() + "年") +
    (d.getMonth()+1) + "月" + d.getDate() + "日"
}

// Keep work tied to the component and the account that initiated it.
export function session(ctx: Context) {
  const owner = ctx.state().user?.id
  let active = true
  cleanup(() => { active = false })
  return () => active && ctx.state().user?.id === owner
}

// Preserve idempotency on retry, issue a fresh key after a successful submission.
export function submission(ctx: Context, path: string, eventId = false) {
  let key = "", previous = ""
  return async (body: any) => {
    const encoded = JSON.stringify(body)
    if (encoded !== previous) {
      previous = encoded
      key = crypto.randomUUID()
    }
    const result = await ctx.api(path, eventId ? {...body,eventId:key} : body, { key })
    previous = ""
    return result
  }
}

export function Action(props: {
  text: string, press: () => void, icon?: string, active?: boolean, solid?: boolean,
  disabled?: boolean, danger?: boolean, label?: string
}) {
  const color = () => props.solid ? "#fff" : props.danger ? "#b32830" : props.active ? "#342467" : primary
  return <View onPress={() => props.press()} role="button" disabled={!!props.disabled}
      accessibilityLabel={props.label || props.text} hoverStyle={{opacity:.78}} activeStyle={{opacity:.62}}
      style={{...row, justifyContent:"center", minHeight:37, maxWidth:"100%", borderRadius:24, gap:6,
        paddingHorizontal:props.solid || props.active ? 16 : 7, opacity:props.disabled ? .45 : 1,
        backgroundColor:props.solid ? primary : props.active ? lavender : "transparent"}}>
    <If when={props.icon}><Icon name={props.icon!} size={17} color={color()} /></If>
    <Text style={{fontSize:14,fontWeight:600,color:color(),flexShrink:1,lineHeight:21}}>{props.text}</Text>
  </View>
}

export function Search(props: { query: Signal<string>, label: string, onSearch?: () => void }) {
  const {query,label,onSearch} = props
  function update(value: string) { query.set(value); onSearch?.() }
  return <View style={{...card,...row,height:43,paddingHorizontal:13,minWidth:88,flex:1,maxWidth:390}}
      focusWithinStyle={{borderColor:primary}}>
    <Icon name="search" color={dim} size={18}/>
    <Input value={query()} onChange={e => update(e.value)} maxLength={240}
      placeholder={label} accessibilityLabel={label} autoCorrect={false}
      style={{height:40, flex:1, fontSize:14, color:ink, placeholderColor:"#767387"}}/>
    <If when={!!query()}>
      <View onPress={() => update("")} role="button" accessibilityLabel="清空搜索" style={{padding:3}}>
        <Icon name="close" size={15} color={dim}/>
      </View>
    </If>
  </View>
}

export function Picker(props: {
  value: Signal<string>, items: {value:string, title:string}[], label:string,
  icon?:string, compact?:boolean, disabled?:boolean, changed?:() => void
}) {
  return <Select items={props.items} value={props.value()} accessibilityLabel={props.label} disabled={props.disabled}
    align="end" popupStyle={{...card,borderRadius:18,padding:5,minWidth:154}}
    itemClass="rounded-xl selected:bg-[#e7e1ff] focus:bg-[#f0edff]" itemStyle={{padding:11,fontSize:14,color:ink}}
    onChange={e => { if(e.value != null) {props.value.set(e.value); props.changed?.()} }}
    trigger={<View style={{...row, maxWidth:"100%", height:40,paddingHorizontal:7,borderRadius:22,gap:5}}
        hoverStyle={{backgroundColor:"#28204f0d"}}>
      <If when={props.icon}><Icon name={props.icon!} size={18} color={dim}/></If>
      <If when={!props.compact}>
        <Text style={{...hint,fontWeight:600,flexShrink:1,numberOfLines:1,color:"#474457"}}>
          {props.items.find(i => i.value === props.value())?.title || props.label}
        </Text>
        <Icon name="down" size={14} color={dim}/>
      </If>
    </View>}/>
}

export function Empty(props:{message:string, action?: string, press?: () => void}) {
  return <View style={{alignItems:"center",paddingVertical:36,gap:8}}>
    <Text style={{...body,color:dim,textAlign:"center"}}>{props.message}</Text>
    <If when={props.action}><Action text={props.action!} press={() => props.press?.()}/></If>
  </View>
}

export function Disclosure(props:{
  title:string, meta?:string, description?:string, color?:string, icon?:string, children?:JSX.Element,
}) {
  const open = signal(false)
  return <View style={card}>
    <View style={{...row,padding:19,gap:13}} onPress={() => open.update(v => !v)}
        role="button" accessibilityLabel={props.title} accessibilityState={{expanded:open()}}
        hoverStyle={{backgroundColor:"#6048c505"}}>
      <If when={props.icon}><Icon name={props.icon!} size={21} color={props.color || primary}/></If>
      <View style={{flex:1,gap:5}}>
        <If when={props.meta}><Text style={{...hint,color:props.color || dim}}>{props.meta}</Text></If>
        <Text style={title}>{props.title}</Text>
        <If when={props.description}>
          <Text style={{...body,color:open() ? ink : dim,numberOfLines:open()?undefined:3}}>{props.description}</Text>
        </If>
      </View>
      <View style={{transform:[{rotate:open() ? "180deg" : "0deg"}]}}>
        <Icon name="down" size={18} color={open() ? primary : dim}/>
      </View>
    </View>
    <If when={open()}><View style={{paddingHorizontal:19,paddingBottom:19,gap:10}}>{props.children}</View></If>
  </View>
}

export function Source(props:{ctx:Context, item:string, text?:string, query?:string}) {
  return <View style={{...row,minHeight:33}} role="link"
      onPress={() => props.ctx.go(readPath(props.item) + (props.query || ""))} hoverStyle={{opacity:.7}}>
    <Icon name="page" size={16} color={primary}/>
    <Text style={{...hint, color:primary, fontWeight:550, flexShrink:1}}>{props.text || "查看原帖"}</Text>
    <Icon name="arrow" size={15} color={primary}/>
  </View>
}
