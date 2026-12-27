import { signal, Text, View, type JSX } from "nsh";
import type { Context } from "../core";
import { Icon, Avatar } from "../ui";
import { enc, person } from "./model";

export const color = {
  primary:"#5c48c6", ink:"#191925", dim:"#606079", surface:"#f8f8fe", light:"#f0edff",
  well:"#ebebf5", body:"#333348", red:"#b3261e", green:"#00775c",
};
export const card = {
  backgroundColor:"#ffffff", borderRadius:25, borderColor:"#e9e9f4", borderWidth:1,
  boxShadow:"0 2px 5px #261a5309", minWidth:0,
} as const;
export const row = { flexDirection:"row", alignItems:"center", gap:9 } as const;
export const wrap = { ...row, flexWrap:"wrap", gap:6 } as const;
export const read = {color:color.body, fontSize:15, lineHeight:26} as const;
export const small = {color:color.dim, fontSize:13, lineHeight:21} as const;
export const subhead = {color:color.ink, fontSize:18, lineHeight:26, fontWeight:"700"} as const;
export const padded = {padding:16,borderRadius:16,backgroundColor:color.surface, gap:10} as const;
export const line = {borderTopWidth:1,borderTopColor:color.well,paddingTop:14} as const;
export const field = {backgroundColor:color.surface,color:color.ink,fontSize:16,paddingHorizontal:14,
  paddingVertical:10,borderWidth:1,borderColor:color.well,borderRadius:16,minWidth:0} as const;

export function Button(p:{ label:string; press:()=>void; icon?:string; tone?:"solid"|"soft"|"danger"; disabled?:boolean; open?:boolean; compact?:boolean; testID?:string }) {
  const fg = () => p.tone === "solid" ? "#ffffff" : p.tone === "danger" ? color.red : color.primary;
  return <View role="button" testID={p.testID} accessibilityLabel={p.label} disabled={p.disabled}
    accessibilityState={{expanded:p.open,disabled:!!p.disabled}} onPress={() => p.press()}
    style={{...row,gap:6,borderRadius:24,opacity:p.disabled ? .5 : 1,cursor:"pointer",maxWidth:"100%",
      paddingHorizontal:p.compact ? 5 : 14,paddingVertical:8,
      backgroundColor:p.tone === "soft" ? color.light : p.tone === "solid" ? color.primary : "transparent"}}
    hoverStyle={{backgroundColor:p.tone === "solid" ? "#45329e" : "#e7e1ff"}} activeStyle={{opacity:.75}}>
    <If when={p.icon}><Icon name={p.icon!} color={fg()} size={17} /></If>
    <Text style={{fontSize:14, fontWeight:"600",color:fg(),flexShrink:1}}>{p.label}</Text>
    <If when={p.open !== undefined}><Arrow up={!!p.open} /></If>
  </View>;
}

export function Round(p:{ label:string; icon:string; press:()=>void; disabled?:boolean; size?:number; rotate?:number }) {
  return <View role="button" accessibilityLabel={p.label} disabled={p.disabled} onPress={() => p.press()}
    style={{alignItems:"center",justifyContent:"center",borderRadius:22,width:p.size || 36,height:p.size || 36,
      rotate:p.rotate || 0,cursor:"pointer",opacity:p.disabled ? .3 : 1}}
    hoverStyle={{backgroundColor:color.light}} activeStyle={{opacity:.65}}>
    <Icon name={p.icon} size={p.size ? 18 : 22} color={color.body}/>
  </View>;
}
export function Arrow(p:{up:boolean}) {
  return <View style={{rotate:p.up ? 180 : 0}}><Icon name="down" size={16} color={color.dim}/></View>;
}
export function Person(p:{ctx:Context; id:string; size?:number; hideAvatar?:boolean; hideName?:boolean}) {
  const who = () => person(p.ctx,p.id);
  return <View accessibilityLabel={who().name+"的主页"} role="link" style={{...row, flexShrink:1,cursor:"pointer"}}
    onPress={() => { if (p.id && p.id !== "symbia") p.ctx.go("/u/"+enc(p.id)); }}>
    <If when={!p.hideAvatar}><Avatar ctx={p.ctx} user={who()} size={p.size || 36}/></If>
    <If when={!p.hideName}>
      <Text style={{numberOfLines:1,fontSize:p.hideAvatar?13:15,fontWeight:p.hideAvatar?"400":"600",flexShrink:1,
        color:p.hideAvatar?color.dim:color.ink}}>{who().name}</Text>
    </If>
  </View>;
}

export function Fold(p:{ title:string; children?:JSX.Element; muted?:boolean; icon?:string; testID?:string }) {
  const open = signal(false);
  return <View style={{gap:8}}>
    <View role="button" testID={p.testID} accessibilityLabel={p.title} accessibilityState={{expanded:open()}}
      onPress={() => open.set(!open())} style={{...row, cursor:"pointer",paddingVertical:4}}>
      <If when={p.icon}><Icon name={p.icon!} size={17} color={color.primary}/></If>
      <Text style={{...(p.muted ? small : read),color:p.muted ? color.primary : color.body,flex:1}}>{p.title}</Text>
      <Arrow up={open()}/>
    </View>
    <If when={open()}>{p.children}</If>
  </View>;
}
export function Quote(p:{text:string}) {
  return <View selectable><Text style={{...read,borderLeftWidth:3,borderLeftColor:color.primary,paddingLeft:13,color:color.dim}}>{p.text}</Text></View>;
}

export function Choices(p:{ choices:[string,string][]; value:string; change:(value:string)=>void; disabled?:boolean }) {
  const open = signal(false);
  return <View style={{maxWidth:"100%",gap:5}}>
    <Button label={p.choices.find(c => c[0] === p.value)?.[1] || "请选择"} tone="soft" disabled={p.disabled}
      press={() => open.set(!open())} open={open()}/>
    <If when={open()}>
      <View style={{...card,padding:6,borderRadius:15}}>
        <Each of={p.choices}>{c =>
          <View role="button" accessibilityLabel={c()[1]} disabled={p.disabled}
            style={{...row,padding:10,cursor:"pointer",borderRadius:12,backgroundColor:c()[0] === p.value ? color.light : "#fff"}}
            hoverStyle={{backgroundColor:color.surface}} onPress={() => {open.set(false); p.change(c()[0]);}}>
            <Text style={{...read,flexShrink:1}}>{c()[1]}</Text>
            <If when={c()[0] === p.value}><Icon name="check" color={color.primary} size={15}/></If>
          </View>}
        </Each>
      </View>
    </If>
  </View>;
}
