import { Image, Text, View } from 'nsh'
import type { Context } from './core'
import { icons } from './icons'

export const color = { primary:'#5c48c6', ink:'#1c1b25', dim:'#606071', well:'#ebebf5', surface:'#f8f8fe', lavender:'#e7e1ff', accent:'#342467' }
export const row = {flexDirection:'row',alignItems:'center'} as const
export const center = {alignItems:'center',justifyContent:'center'} as const
export const shadow = '0 1px 5px #261a5310'
export const rounded = {borderRadius:22, backgroundColor:'#ffffff', borderWidth:1,borderColor:'#2114380e',boxShadow:shadow} as const
export function Icon(p:{name:string,size?:number,color?:string}) {
  return <Image src={icons[p.name] || icons.info} style={{width:p.size || 20,height:p.size || 20,
    flexShrink:0,objectFit:'contain',tintColor:p.color || color.dim}}/>
}
export function Avatar(p:{ctx:Context,user:any,size?:number}) {
  const size = ()=>p.size || 27
  const hue = ()=>((p.user?.id || p.user?.name || '').codePointAt(0) || 0)*137%360
  return <View style={{...center,width:size(),height:size(),borderRadius:size()/2,overflow:'hidden',flexShrink:0,
    backgroundColor:'hsl('+hue()+',70%,90%)'}}>
    <Text style={{fontSize:Math.max(11,Math.round(size()*.46)),fontWeight:650,color:'hsl('+hue()+',48%,33%)'}}>{Array.from(String(p.user?.name || p.user?.id || ''))[0]}</Text>
    <If when={p.user?.avatar}><Image src={p.ctx.url(p.user.avatar)} style={{position:'absolute',left:0,top:0,width:size(),height:size(),objectFit:'cover'}}/></If>
  </View>
}
export function Button(p:{label:string,icon?:string,primary?:boolean,action:()=>void,small?:boolean,disabled?:boolean}) {
  const fg = ()=>p.primary ? '#ffffff' : color.primary
  return <View role="button" accessibilityLabel={p.label} onPress={()=>{ if (!p.disabled) p.action() }}
    style={{...row,justifyContent:'center',gap:6,paddingHorizontal:p.small?13:18,height:p.small?36:42,borderRadius:32,
      backgroundColor:p.primary ? color.primary : '#efecff',opacity:p.disabled ? .45 : 1,cursor:'pointer'}}
    hoverStyle={{backgroundColor:p.primary?'#533dbb':color.lavender}} activeStyle={{opacity:.8}}>
    <If when={p.icon}><Icon name={p.icon!} color={fg()} size={18}/></If>
    <Text style={{color:fg(),fontWeight:600,fontSize:p.small?14:15}}>{p.label}</Text>
  </View>
}
export function Status(p:{text:string,action?:()=>void,label?:string}) {
  return <View style={{...center,flex:1,gap:16,padding:28}}>
    <Text style={{color:color.dim,fontSize:16,textAlign:'center'}}>{p.text}</Text>
    <If when={p.action}><Button label={p.label || '重新加载'} action={p.action!}/></If>
  </View>
}
