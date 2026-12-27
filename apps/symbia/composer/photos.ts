import {setTextSelection, type RichEditorSession, type RichNodeJSON} from 'nsh/base'
import {checkedEdit} from './agent-edits'
import {type Photo} from './document'

// NSH selects an atom when a document begins with one or when a block is
// inserted at the end. Keep the next keystroke from replacing that image.
export function placeCaret(editor:RichEditorSession) {
  const selection=editor.selection
  if(selection.type!=='node' || selection.anchor==null) return
  let pos=selection.anchor
  if(editor.nodeAt(pos)?.type!=='photo') return
  while(editor.nodeAt(pos)?.type==='photo') pos++
  if(!editor.nodeAt(pos)) {
    editor.dispatch({steps:[{stepType:'replace',from:pos,to:pos,slice:{content:[{type:'paragraph'}]}}]})
  }
  editor.run(setTextSelection(pos+1))
}

export function insertPhotos(editor:RichEditorSession,photos:Photo[],validate:(doc:RichNodeJSON)=>void,at?:number){
  checkedEdit(editor,copy=>{
    if(at!=null)copy.run(setTextSelection(at))
    else placeCaret(copy)
    if(!copy.insertContent(photos.map(attrs=>({type:'photo',attrs}))))
      throw Error('请把光标放在可以插入图片的位置。')
  },validate)
  placeCaret(editor)
}
