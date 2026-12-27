import {signal, Text, View, type JSX, type Signal} from 'nsh'
import {Input} from 'nsh/base'
import {Icon} from '../ui'
import {Action, dim, hint, ink, lavender, primary, row, soft, wrap} from '../space/shared'

export const note = {...hint, fontSize:14, lineHeight:23}
export const warning = {...note, color:'#934215'}
export const edge = {borderTopWidth:1, borderTopColor:'#ebebf5', paddingTop:14}
export const actions = {...wrap, justifyContent:'flex-end'} as const

export function Field(p:{
  label:string, value:Signal<string>, multiline?:boolean, limit?:number, password?:boolean,
  disabled?:boolean, placeholder?:string, error?:string, change?:()=>void
}) {
  return <View style={{gap:7}}>
    <View style={{...row,justifyContent:'space-between'}}>
      <Text style={{fontSize:15,fontWeight:580,color:ink}}>{p.label}</Text>
      <If when={p.limit && !p.password}>
        <Text style={hint}>{Array.from(p.value()).length + ' / ' + p.limit}</Text>
      </If>
    </View>
    <View style={{borderRadius:15,borderWidth:1,borderColor:p.error?'#b2272c':'#e6e4f0',backgroundColor:soft}}
        focusWithinStyle={{borderColor:primary,backgroundColor:'#fff'}}>
      <Input value={p.value()} accessibilityLabel={p.label} maxLength={p.limit} readonly={p.disabled}
          masked={p.password} multiline={p.multiline} autoComplete="off" autoCorrect={false}
          autoCapitalize="none" placeholder={p.placeholder}
          style={{height:p.multiline?108:48,fontSize:16,color:ink,paddingHorizontal:15,paddingVertical:10,placeholderColor:'#767387'}}
          onChange={e=>{p.value.set(e.value);p.change?.()}}/>
    </View>
    <If when={p.error}><Text style={{...hint,color:'#b2272c'}}>{p.error}</Text></If>
  </View>
}

export function Choice(p:{label:string, help?:string, selected:boolean, toggle:()=>void, radio?:boolean, disabled?:boolean}) {
  return <View role={p.radio?'radio':'checkbox'} accessibilityLabel={p.label}
      accessibilityState={{checked:p.selected}} disabled={p.disabled} onPress={()=>p.toggle()}
      style={{...row,gap:12,paddingHorizontal:12,paddingVertical:12,borderRadius:16,alignItems:'flex-start',
        backgroundColor:p.selected?'#f1eeff':'transparent'}} hoverStyle={{backgroundColor:lavender}}>
    <View style={{width:19,height:19,marginTop:2,borderWidth:1.6,borderColor:p.selected?primary:dim,
        alignItems:'center',justifyContent:'center',backgroundColor:p.selected && !p.radio?primary:'transparent',
        borderRadius:p.radio?10:5}}>
      <If when={p.selected}>
        <If when={p.radio} else={<Icon name="check" color="#fff" size={16}/>}>
          <View style={{width:10,height:10,borderRadius:6,backgroundColor:primary}}/>
        </If>
      </If>
    </View>
    <View style={{flex:1,gap:3}}>
      <Text style={{fontSize:15,fontWeight:580,lineHeight:23,color:p.selected?'#342467':ink}}>{p.label}</Text>
      <If when={p.help}><Text style={note}>{p.help}</Text></If>
    </View>
  </View>
}

export function Fold(p:{title:string, caption?:string, meta?:string, children:JSX.Element}) {
  const open = signal(false)
  return <View style={{...edge,gap:12}}>
    <View role="button" accessibilityLabel={p.title} accessibilityState={{expanded:open()}}
        onPress={()=>open.update(v=>!v)} style={{...row,minHeight:36}}>
      <View style={{flex:1,gap:4}}>
        <Text style={{fontWeight:600,fontSize:15,color:ink}}>{p.title}</Text>
        <If when={p.caption}><Text style={hint}>{p.caption}</Text></If>
      </View>
      <If when={p.meta}><Text style={hint}>{p.meta}</Text></If>
      <View style={{transform:[{rotate:open()?'180deg':'0deg'}]}}><Icon name="down" size={16}/></View>
    </View>
    <If when={open()}>{p.children}</If>
  </View>
}

export function Confirm(p:{label:string, confirm:string, message:string, action:()=>void, busy:boolean}) {
  const confirming = signal(false)
  return <View style={{gap:8}}>
    <If when={confirming()}
        else={<View style={actions}><Action text={p.label} danger disabled={p.busy} press={()=>confirming.set(true)}/></View>}>
      <Text style={warning}>{p.message}</Text>
      <View style={actions}>
        <Action text="取消" press={()=>confirming.set(false)} disabled={p.busy}/>
        <Action text={p.confirm} danger disabled={p.busy} press={()=>p.action()}/>
      </View>
    </If>
  </View>
}
