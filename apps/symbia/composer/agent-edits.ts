import {createRichEditor, insertText, setTextSelection, type RichEditorSession, type RichNodeJSON,
  type RichSelectionJSON, type RichMarkJSON, type RichSliceJSON, type RichStepJSON, type RichTransactionJSON} from 'nsh/base'
import {extensions} from './document'

type Node = RichNodeJSON
type Run = {from:number,to:number,text:string}
type Range = {from:number,to:number}
export type Intent = 'polish'|'write'
const stale = '原文已修改，请重新选中文字或根据当前正文生成建议。'
const regroup = '建议改变了分段。请让 Agent 保留原分段，或选中一段再改，以保留图片、链接和排版。'

// A preflight editor fits replacements to the schema, before one undoable
// transaction reaches the visible editor. Validation can reject a long body,
// conflicting references, or an insertion the schema cannot represent.
export function checkedEdit(editor:RichEditorSession,change:(copy:RichEditorSession)=>void,validate?:(doc:Node)=>void) {
  if(editor.composing || !editor.isEditable) throw new Error('请先结束输入并回到正文编辑状态。')
  const copy=createRichEditor({extensions:extensions(),doc:editor.doc,selection:editor.selection})
  try {
    const steps:RichStepJSON[]=[]
    copy.dispatchTransaction=tr=>{
      copy.applyTransaction(tr)
      steps.push(...tr.steps)
    }
    change(copy)
    if(!steps.length) throw new Error('未产生可应用的修改。')
    validate?.(copy.doc)
    editor.dispatch({steps,selection:copy.selection,storedMarks:null,meta:{'closeHistory$':true}})
    editor.dispatch({steps:[],meta:{'closeHistory$':true}})
  } finally {copy.dispose()}
}

// NSH and JavaScript both use UTF-16. Open/close positions count even in
// empty paragraphs. Atomic photos, links, hard breaks and references split
// editable runs so that they are neither disclosed to the model nor replaced.
function size(node:Node):number {
  if(node.type==='text') return node.text!.length
  if(['photo','reference','hardBreak','horizontalRule','image'].includes(node.type)) return 1
  return (node.type==='doc'?0:2)+(node.content||[]).reduce((n,child)=>n+size(child),0)
}
export function selectionRange(s:RichSelectionJSON):Range {
  if(s.type==='all') return {from:0,to:Number.MAX_SAFE_INTEGER}
  if(s.type!=='text') throw new Error('请选中文字，或把光标放在要写入的位置。')
  const a=s.anchor!,b=s.head!
  return {from:Math.min(a,b),to:Math.max(a,b)}
}
function runs(doc:Node,range?:Range) {
  const parts:Run[]=[]
  function visit(node:Node,at:number):number {
    if(node.type==='text') {
      const text=node.text!, end=at+text.length
      const from=Math.max(at,range?.from??0),to=Math.min(end,range?.to??end)
      if(to>from && !node.marks?.some(m=>m.type==='link')) {
        const s=text.slice(from-at,to-at)
        const last=parts.at(-1)
        if(last?.to===from){last.text+=s;last.to=to}
        else parts.push({from,to,text:s})
      }
      return end
    }
    if(!node.content?.length) return at+size(node)
    let next=at+(node===doc?0:1)
    for(const child of node.content) next=visit(child,next)
    return next+(node===doc?0:1)
  }
  visit(doc,0)
  return parts.filter(p=>p.text.trim())
}

function replaceRun(editor:RichEditorSession,part:Run,value:string) {
  if(part.text===value) return
  // Keep the unchanged ends and their marks. Count code points here to
  // avoid splitting a surrogate pair shared by two different emoji.
  const old=Array.from(part.text), next=Array.from(value)
  const overlap=Math.min(old.length,next.length)
  let left=0,right=0
  while(left<overlap && old[left]===next[left]) left++
  while(right<overlap-left && old.at(-1-right)===next.at(-1-right)) right++
  const a=part.from+old.slice(0,left).join('').length
  const b=part.to-old.slice(old.length-right).join('').length
  editor.run(setTextSelection(a,b))
  if(!editor.run(insertText(next.slice(left,next.length-right).join('')))) throw new Error('该位置无法修改，请重新选择。')
}
function insertLines(editor:RichEditorSession,lines:string[],from:number,to:number,standalone:boolean) {
  editor.run(setTextSelection(from,to))
  const blocks:Node[]=lines.map(text=>({type:'paragraph',content:[{type:'text',text}]}))
  if(standalone) {
    const {start,end}=editor.resolve(from) as {start:number,end:number}
    if(from>start) blocks.unshift({type:'paragraph'})
    if(from<end) blocks.push({type:'paragraph'})
  }
  if(!editor.insertContent(blocks)) throw new Error(regroup)
}
function apply(editor:RichEditorSession,range:Range,mode:Intent,source:string,answer:string,marks?:RichMarkJSON[]) {
  const lines=answer.trim().split(/[\r\n]+/).filter(line=>line.trim())
  if(!lines.length) throw new Error('没有可以采用的文字。')
  if(range.from===range.to && mode==='write') {
    editor.run(setTextSelection(range.from))
    if(marks)editor.dispatch({steps:[],storedMarks:marks})
    if(lines.length>1) insertLines(editor,lines,range.from,range.to,true)
    else if(!editor.run(insertText(lines[0]))) throw new Error('该位置无法插入文字。')
    return
  }
  const parts=runs(editor.doc,range.from===range.to?undefined:range)
  if(!parts.length || parts.map(p=>p.text).join('\n')!==source) throw new Error(stale)
  if(parts.length!==lines.length) {
    if(parts.some((part,i)=>{
      const a=editor.resolve(part.from) as {parent:string,depth:number}
      return a.parent!=='paragraph'|| a.depth!==1 || i>0 && part.from-parts[i-1].to!==2
    })) throw new Error(regroup)
    insertLines(editor,lines,parts[0].from,parts.at(-1)!.to,false)
    return
  }
  for(let i=parts.length-1;i>=0;i--) replaceRun(editor,parts[i],lines[i])
}

// Move the original selection past independent edits, using the editor's
// actual replacement steps. Never guess a range by searching for equal text.
function mapStep(range:Range,step:RichStepJSON) {
  const a=step.from as number, b=step.to as number
  if(step.stepType==='addMark'||step.stepType==='removeMark') return b<=range.from || a>=range.to
  if(step.stepType!=='replace'||!Number.isSafeInteger(a)||!Number.isSafeInteger(b)) return false
  if(b<=range.from) {
    const s=step.slice as RichSliceJSON|undefined
    const delta=(s?.content||[]).reduce((n,x)=>n+size(x),0)-(s?.openStart||0)-(s?.openEnd||0)-(b-a)
    range.from+=delta
    range.to+=delta
    return true
  }
  return a>=range.to
}

export function writingTarget(editor:RichEditorSession,mode:Intent) {
  const range=selectionRange(editor.selection)
  const selected=range.from!==range.to
  const marks=!selected && mode==='write'?editor.state.storedMarks:undefined
  const whole=editor.selection.type==='all' || !selected && mode==='polish'
  const text=runs(editor.doc,selected?range:undefined).map(p=>p.text).join('\n')
  if((whole||selected)&&!text.trim()) throw new Error('请先写下正文或选中一段文字。')
  let valid=true,revision=editor.revision
  return {
    text,selected,mode,
    track(tr:RichTransactionJSON,previous:number) {
      if(!valid) return
      if(previous!==revision || tr.docChanged && (whole||!tr.steps.every(s=>mapStep(range,s)))) valid=false
      revision=editor.revision
    },
    apply(answer:string,validate?:(doc:Node)=>void) {
      if(!valid||revision!==editor.revision) throw new Error(stale)
      checkedEdit(editor,copy=>apply(copy,range,mode,text,answer,marks),validate)
    }
  }
}
export type Target=ReturnType<typeof writingTarget>

// The native editor handles regular typing itself. Request its step stream
// only for the lifetime of outstanding suggestions in this draft.
export function observeTargets(editor:RichEditorSession) {
  const pending=new Set<Target>()
  function dispatch(tr:RichTransactionJSON) {
    const previous=editor.revision
    editor.applyTransaction(tr)
    for(const target of pending) target.track(tr,previous)
  }
  return {
    add(target:Target) {
      if(!pending.size) editor.dispatchTransaction=dispatch
      pending.add(target)
    },
    remove(target:Target) {
      pending.delete(target)
      if(!pending.size) editor.dispatchTransaction=null
    },
    dispose() {
      if(pending.size) editor.dispatchTransaction=null
      pending.clear()
    }
  }
}
