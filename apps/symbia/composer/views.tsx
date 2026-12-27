import {cleanup,Image,signal,Text,View} from 'nsh'
import {Dialog,Input,type RichNodeViewProps} from 'nsh/base'
import type {Context} from '../core'
import {Avatar,Button,color,Icon,row,rounded} from '../ui'
import type {Photo} from './document'
import {ToolButton,type Prompt} from './toolbar'

export function Fields(p:{prompt:Prompt,close:()=>void}) {
  const spec=p.prompt
  const values=(spec.fields || []).map(f=>signal(f.value))
  const error=signal('')
  function dismiss(){p.close();spec.dismiss?.()}
  function submit(){
    const problem=spec.apply(values.map(v=>v().trim()))
    if (problem) error.set(problem)
    else p.close()
  }
  return <Dialog accessibilityLabel={spec.title} animation="fade" onCancel={dismiss}
      backdropStyle={{backgroundColor:'#17142d55'}}
      style={{...rounded,margin:'auto',alignSelf:'center',width:'92%',maxWidth:435,padding:23,gap:14}}>
    <Text style={{fontSize:19,fontWeight:700,color:color.ink}}>{spec.title}</Text>
    <If when={spec.description}><Text style={{fontSize:15,lineHeight:24,color:color.dim}}>{spec.description}</Text></If>
    <Each of={spec.fields||[]}>{(f,i)=><View style={{gap:6}}>
      <Text style={{fontSize:14,color:color.dim}}>{f().label}</Text>
      <Input value={values[i()]()} onChange={e=>values[i()].set(e.value)} maxLength={f().max}
        accessibilityLabel={f().label} placeholder={f().hint}
        style={{height:44,borderRadius:12,backgroundColor:color.surface,paddingHorizontal:12,fontSize:15,color:color.ink}}/>
    </View>}</Each>
    <If when={error()}><Text style={{color:'#ac3028',fontSize:14}}>{error()}</Text></If>
    <View style={{...row,justifyContent:'flex-end',gap:12}}>
      <Button label={spec.cancel||'取消'} action={dismiss}/>
      <Button primary label={spec.ok} action={submit}/>
    </View>
  </Dialog>
}

// Local data URLs can be large. Keep one object URL per mounted image and
// release it when a cover changes or its document closes.
export function PhotoImage(p:{src:string,height:number,cover?:boolean}) {
  function Resource({src}:{src:string}) {
    let uri=src
    if (src.startsWith('data:image/')) {
      const end=src.indexOf(';base64,')
      uri=URL.createObjectURL(new Blob([Buffer.from(src.slice(end+8),'base64')],{type:src.slice(5,end)}))
      cleanup(()=>URL.revokeObjectURL(uri))
    }
    const failed=signal(false)
    return <If when={!failed()} else={<Text style={{color:'#ac3028',fontSize:14,padding:12}}>图片加载失败</Text>}>
      <Image src={uri} onError={()=>failed.set(true)}
        style={{width:'100%',height:p.height,objectFit:p.cover?'cover':'contain',borderRadius:12}}/>
    </If>
  }
  return <Each of={[p.src]}>{src=><Resource src={src()}/>}</Each>
}

export function ReferenceNode(p:RichNodeViewProps) {
  return <View style={{borderRadius:5,paddingHorizontal:3,backgroundColor:p.selected?color.lavender:'#f1effe'}}>
    <Text style={{fontSize:16,color:color.primary,lineHeight:25}}>{p.node.attrs.title}</Text>
  </View>
}

export function PhotoNode(p:RichNodeViewProps,opts:{
  disabled:()=>boolean,preview:()=>boolean,prompt:(prompt:Prompt)=>void,zoom:(src:string)=>void,width:()=>number
}) {
  const ratio=signal(9/16)
  const height=()=>Math.max(90,Math.min(440,(opts.width()-6)*ratio()))
  const initial=p.node.attrs.url
  let active=true
  cleanup(()=>{active=false})
  void Image.getSize(initial).then(size=>{
    if(active && size.width && size.height)ratio.set(size.height/size.width)
  }).catch(()=>{})
  function caption(){
    if (opts.disabled()) return
    opts.prompt({title:'图片说明',ok:'保存',fields:[
      {label:'图注',value:p.node.attrs.caption||'',hint:'写一句图片说明（可选）',max:180}],
      apply:([text])=>{if (active && p.getPos()!=null) p.updateAttributes({caption:text})}})
  }
  return <View style={{width:'100%',gap:5,paddingVertical:6}}>
    <View role="button" accessibilityLabel="查看大图" onPress={()=>opts.zoom(p.node.attrs.url)}
        style={{width:'100%',backgroundColor:color.surface,borderRadius:14,borderWidth:2,
          borderColor:p.selected?color.primary:'transparent',overflow:'hidden'}}>
      <PhotoImage src={p.node.attrs.url} height={height()}/>
    </View>
    <View style={{...row,justifyContent:'center',gap:6}}>
      <If when={!opts.preview() || p.node.attrs.caption}>
        <Text style={{flex:1,textAlign:'center',fontSize:13,color:color.dim}}>{p.node.attrs.caption || '添加图片说明'}</Text>
      </If>
      <If when={!opts.preview()}>
        <ToolButton label="图片说明" icon="edit" disabled={opts.disabled()} press={caption}/>
        <ToolButton label="删除图片" icon="trash" disabled={opts.disabled()} press={()=>p.deleteNode()}/>
      </If>
    </View>
  </View>
}

export function CardPreview(p:{ctx:Context,title:()=>string,excerpt:()=>string,cover:()=>Photo|null,
    disabled:()=>boolean,pick:()=>void,remove:()=>void,zoom:(url:string)=>void,close?:()=>void,compact:()=>boolean}) {
  return <View style={{...rounded,padding:16,gap:12}}>
    <View style={{...row,gap:8}}>
      <Icon name="grid" color={color.primary} size={18}/>
      <Text style={{color:color.ink,fontSize:16,fontWeight:680,flex:1}}>首页卡片预览</Text>
      <If when={p.close}><ToolButton label="关闭卡片预览" icon="close" press={()=>p.close?.()}/></If>
    </View>
    <View style={{borderWidth:1,borderColor:color.well,borderRadius:16,overflow:'hidden'}}>
      <If when={p.cover()} else={
        <View role="button" accessibilityLabel="添加封面" onPress={()=>{if(!p.disabled())p.pick()}} hoverStyle={{backgroundColor:'#f1efff'}}
            style={{backgroundColor:color.surface,height:p.compact()?80:116,gap:6,alignItems:'center',justifyContent:'center'}}>
          <Icon name="image" color={color.primary} size={24}/>
          <Text style={{color:color.primary,fontWeight:600,fontSize:14}}>添加封面</Text>
          <Text style={{color:color.dim,fontSize:12}}>可选，仅在首页卡片展示</Text>
        </View>}>
        <View>
          <View role="button" accessibilityLabel="查看封面大图" onPress={()=>p.zoom(p.cover()!.url)}>
            <PhotoImage src={p.cover()!.url} cover height={p.compact()?95:154}/>
          </View>
          <View style={{...row,position:'absolute',top:8,right:8,borderRadius:18,backgroundColor:'#fffffff0'}}>
            <ToolButton label="更换封面" disabled={p.disabled()} icon="image" press={p.pick}/>
            <ToolButton label="移除封面" disabled={p.disabled()} icon="close" press={p.remove}/>
          </View>
        </View>
      </If>
      <View style={{padding:13,gap:8}}>
        <View style={{...row,gap:8}}>
          <Avatar ctx={p.ctx} user={p.ctx.state()?.user} size={24}/>
          <Text style={{fontWeight:600,color:color.dim,fontSize:13}}>{p.ctx.state()?.user?.name}</Text>
          <Text style={{fontSize:12,color:color.dim}}>·  刚刚</Text>
        </View>
        <Text style={{numberOfLines:2,fontSize:17,color:p.title()?color.ink:'#9391a2',lineHeight:24,fontWeight:680}}>
          {p.title().trim()||'在这里预览你的标题'}
        </Text>
        <If when={!p.cover() && !!p.excerpt()}>
          <Text style={{numberOfLines:3,fontSize:14,lineHeight:22,color:color.dim}}>{p.excerpt()}</Text>
        </If>
      </View>
    </View>
  </View>
}
