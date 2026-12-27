import {keymap,Scroll,Text,View} from 'nsh'
import {chain,extendMarkRange,insertContent,redo,setMark,toggleList,toggleMark,toggleNode,
  toggleWrap,undo,unsetMark,type RichCommand,type RichEditorSession} from 'nsh/base'
import {color,Icon,row} from '../ui'
import {validHref} from './document'

export type EditorField={label:string,value:string,hint:string,max:number}
export type Prompt={title:string,description?:string,fields?:EditorField[],ok:string,cancel?:string,
  apply:(values:string[])=>string|void,dismiss?:()=>void}

type Tool={label:string,icon?:string,text?:string,command:RichCommand,active?:string,attrs?:Record<string,unknown>}
const tools:Tool[]=[
  {label:'撤销',text:'↶',command:undo()},
  {label:'重做',text:'↷',command:redo()},
  {label:'小标题',text:'H₂',command:toggleNode('heading','paragraph',{level:2}),active:'heading',attrs:{level:2}},
  {label:'加粗',text:'B',command:toggleMark('bold'),active:'bold'},
  {label:'斜体',text:'I',command:toggleMark('italic'),active:'italic'},
  {label:'删除线',text:'S',command:toggleMark('strike'),active:'strike'},
  {label:'无序列表',icon:'bullet-list',command:toggleList('bulletList','listItem'),active:'bulletList'},
  {label:'有序列表',text:'1.',command:toggleList('orderedList','listItem'),active:'orderedList'},
  {label:'引用',icon:'quotation',command:toggleWrap('blockquote'),active:'blockquote'},
  {label:'行内代码',icon:'brackets',command:toggleMark('code'),active:'code'},
]
export function ToolButton(p:{label:string,icon?:string,text?:string,active?:boolean,disabled?:boolean,press:()=>void}) {
  const fg=()=>p.active?color.primary:color.dim
  return <View role="button" accessibilityLabel={p.label} accessibilityState={{disabled:p.disabled,selected:p.active}}
      onPress={()=>{if(!p.disabled)p.press()}} hoverStyle={{backgroundColor:color.lavender}}
      style={{alignItems:'center',justifyContent:'center',width:35,height:36,borderRadius:11,flexShrink:0,
        backgroundColor:p.active?color.lavender:'transparent',opacity:p.disabled?.4:1}}>
    <If when={p.icon} else={<Text style={{color:fg(),fontSize:p.label==='撤销'||p.label==='重做'?21:16,
      fontWeight:p.label==='加粗'?800:550,fontStyle:p.label==='斜体'?'italic':'normal',
      textDecorationLine:p.label==='删除线'?'line-through':'none'}}>{p.text}</Text>}>
      <Icon name={p.icon!} size={18} color={fg()}/>
    </If>
  </View>
}

export function Toolbar(p:{editor:RichEditorSession,revision:()=>number,disabled:()=>boolean,focus:()=>void,
  textOnly:boolean,insert:()=>void,open:(panel:'agent'|'collection'|'preview')=>void,compact:()=>boolean,
  prompt:(dialog:Prompt)=>void,agent:()=>boolean}) {
  const e=p.editor
  function enabled(t:Tool) {p.revision();return !p.disabled() && e.can(t.command)}
  function active(t:Tool) {p.revision();return !!t.active && e.isActive(t.active,t.attrs)}
  function apply(cmd:RichCommand) {if (!p.disabled()) {e.run(cmd);p.focus()}}
  function link() {
    const href=e.getAttributes('link') as {href?:string}
    const previous=href?.href || ''
    const {anchor,head}=e.selection
    const empty=anchor===head && !previous
    const a=Math.min(anchor??0,head??0),b=Math.max(anchor??0,head??0)
    const selected=!previous && a!==b && b-a<=500 ? e.textBetween(a,b,'\n') : ''
    const simple=selected.length===b-a && !selected.includes('\n') && !!selected
    const fields=[{label:'链接地址',hint:'https://',value:previous,max:2048}]
    if (empty||simple) fields.push({label:'显示文字',hint:'默认使用链接地址',value:selected,max:500})
    p.prompt({title:previous?'编辑链接':'插入链接',fields,ok:previous?'保存':'插入',
      description:previous?'清空地址即可移除链接。':undefined,apply:([url,text])=>{
        if (!previous && !url || url && !validHref(url)) return '请输入有效的 HTTP 或 HTTPS 地址。'
        if (empty || simple && text!==selected) apply(insertContent({type:'text',text:text||url,marks:[{type:'link',attrs:{href:url}}]}))
        else {
          const mark=url?setMark('link',{href:url}):unsetMark('link')
          apply(previous?chain([extendMarkRange('link'),mark]):mark)
        }
      }})
  }
  keymap.bind('mod+k',()=>{
    if(e.isFocused && !e.composing && !p.disabled())link()
  },{when:'always',overFocused:true})
  return <View style={{...row,gap:5,height:49,borderTopWidth:1,borderBottomWidth:1,borderColor:color.well}}>
    <Scroll horizontal style={{flex:1,height:42}} contentStyle={{...row,gap:1}}>
      <Each of={tools}>{t=><ToolButton label={t().label} text={t().text} icon={t().icon} active={active(t())}
        disabled={!enabled(t())} press={()=>apply(t().command)}/>}</Each>
      <ToolButton label="插入链接" icon="link" disabled={p.disabled()} press={link}/>
    </Scroll>
    <If when={!p.textOnly}>
      <ToolButton label="插入图片" icon="image" disabled={p.disabled()} press={p.insert}/>
      <If when={p.compact()}>
        <ToolButton label="首页卡片预览" icon="grid" press={()=>p.open('preview')}/>
        <ToolButton label="打开帖子收集箱" icon="inbox" press={()=>p.open('collection')}/>
      </If>
    </If>
    <View role="button" accessibilityLabel="Agent" onPress={()=>p.open('agent')}
      style={{...row,gap:5,backgroundColor:p.agent()?color.primary:'#f0edff',height:34,paddingHorizontal:12,borderRadius:17}}>
      <Icon name="agent" size={18} color={p.agent()?'#ffffff':color.primary}/>
      <If when={!p.compact()}><Text style={{fontSize:14,fontWeight:650,color:p.agent()?'#ffffff':color.primary}}>Agent</Text></If>
    </View>
  </View>
}
