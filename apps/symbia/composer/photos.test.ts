import {expect,test} from 'nsh/test'
import {createRichEditor,insertText,undo,setTextSelection,type RichNodeJSON} from 'nsh/base'
import {extensions,photoCount,plainText} from './document'
import {animated,checkSize,fileLimit} from './images'
import {insertPhotos,placeCaret} from './photos'
import {draftPayload} from './storage-data'

const photo={id:'p',url:'https://example.org/p',caption:''}
const picture={type:'photo',attrs:photo}
const paragraph={type:'paragraph'}
const make=(...content:RichNodeJSON[])=>createRichEditor({extensions:extensions(),doc:{type:'doc',content}})
const validate=()=>{}

test('An image inserted at the end survives typing and another insertion',()=>{
  const editor=make(paragraph)
  try {
    editor.run(insertText('前'))
    insertPhotos(editor,[photo],validate)
    editor.run(insertText('中'))
    expect(photoCount(editor.doc)).toBe(1)
    insertPhotos(editor,[photo,photo],validate)
    editor.run(insertText('后'))
    expect(editor.doc.content?.map(n=>n.type==='photo'?'图':plainText(n))).toEqual(['前','图','中','图','图','后'])
    editor.run(undo())
    editor.run(undo())
    expect(photoCount(editor.doc)).toBe(1)
  }finally{editor.dispose()}
})

test('A photo in the middle splits a paragraph, and the cursor stays before the suffix',()=>{
  const editor=make(paragraph)
  try {
    editor.run(insertText('前后'))
    editor.run(setTextSelection(2))
    insertPhotos(editor,[photo],validate)
    editor.run(insertText('中'))
    expect(editor.doc.content?.map(n=>n.type==='photo'?'图':plainText(n))).toEqual(['前','图','中后'])
  }finally{editor.dispose()}
})

test('Opening an image-first post never types over the first attachment',()=>{
  for(const nodes of [[picture,paragraph],[picture,picture]]){
    const editor=make(...nodes)
    try {
      placeCaret(editor)
      editor.run(insertText('正文'))
      expect(photoCount(editor.doc)).toBe(nodes.filter(n=>n.type==='photo').length)
      expect(plainText(editor.doc).trim()).toBe('正文')
    } finally{editor.dispose()}
  }
})

test('A standalone cover cannot replace a post body',()=>{
  let refused=false
  try { draftPayload({title:'标题',doc:{type:'doc',content:[paragraph]},cover:photo,items:[]}) }
  catch{refused=true}
  expect(refused).toBe(true)
  expect(draftPayload({title:'标题',doc:{type:'doc',content:[picture]},cover:null,items:[]}).images.length).toBe(1)
})

test('8K and the file size limit are inclusive, animations are detected',()=>{
  checkSize(fileLimit,8192,4320)
  for(const [bytes,width,height] of [[fileLimit+1,1,1],[1,8192,4321],[0,20,30]]){
    let refused=false
    try{checkSize(bytes,width,height)}catch{refused=true}
    expect(refused).toBe(true)
  }
  const webp=new Uint8Array(24)
  webp.set([86,80,56,88],12)
  expect(animated('image/webp',webp)).toBe(false)
  webp[20]=2
  expect(animated('image/webp',webp)).toBe(true)
  const png=new Uint8Array(32)
  png.set([97,99,84,76],12)
  expect(animated('image/png',png)).toBe(true)
})
