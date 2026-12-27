import {cleanup, effect, keymap, platform, Scroll, signal, Text, View, windowSize} from 'nsh'
import {createRichEditor, Dialog, Input, RichEditor, type RichNodeJSON} from 'nsh/base'
import {currentWindow} from 'nsh/desktop'
import type {Context} from '../core'
import {Button, color, rounded, row, Status} from '../ui'
import {AgentPanel, type PanelProps} from './agent'
import {insertPhotos, placeCaret} from './photos'
import {CollectionPanel} from './collection'
import {extensions, photoCount, plainText, type Photo} from './document'
import {fileLimit, pickPhotos, readPhoto, readDroppedPhoto} from './images'
import {loadComposer, type ComposerStore, type DraftContent} from './storage'
import {Toolbar, ToolButton, type Prompt} from './toolbar'
import {CardPreview, Fields, PhotoImage, PhotoNode, ReferenceNode} from './views'

type Confirm=(title:string,description:string,ok:string,cancel?:string)=>Promise<boolean>
type Panel='agent'|'preview'|'collection'|''

export function Composer(props:{ctx:Context,path:string}) {
  const {ctx,path}=props
  const data=signal<ComposerStore|null>(null)
  const error=signal('')
  const status=signal('')
  const failed=signal(false)
  const prompt=signal<Prompt|null>(null)
  const controller=new AbortController()
  const confirm:Confirm=(title,description,ok,cancel)=>new Promise(resolve=>{
    prompt.set({title,description,ok,cancel,apply:()=>resolve(true),dismiss:()=>resolve(false)})
  })
  let leave=async (_back:boolean)=>true
  const finish=ctx.attachEditor(back=>prompt()?Promise.resolve(false):leave(back))
  function load(){
    error.set('')
    void loadComposer(ctx,path,(text,err)=>{status.set(text);failed.set(!!err)},
      async (local,remote)=>!await confirm('这份草稿有两个版本',
        '本机保存了《'+(local||'无标题')+'》的修改。'+(remote?'服务器上已有更新的《'+remote+'》。':'原草稿已从服务器删除。')+
        '放弃本机修改后无法恢复。','放弃本机修改','保留本机修改'),controller.signal)
      .then(store=>{if(controller.signal.aborted) store.dispose();else data.set(store)})
      .catch(err=>{if(!controller.signal.aborted) error.set(err.message||'无法打开草稿。')})
  }
  if(platform.os==='windows'){
    const win=currentWindow()
    win.set({closeOnPress:false})
    const stop=win.on('closePress',()=>ctx.guarded(false,()=>win.close()))
    cleanup(()=>{stop();win.set({closeOnPress:true})})
  }
  const browser=platform.os==='web'?(globalThis as any).window:null
  function beforeUnload(event:any){
    if(data()?.dirty()){event.preventDefault();event.returnValue=''}
  }
  browser?.addEventListener('beforeunload',beforeUnload)
  cleanup(()=>{
    browser?.removeEventListener('beforeunload',beforeUnload)
    controller.abort()
    prompt()?.dismiss?.()
    data()?.dispose()
  })
  load()
  return <View style={{flex:1,width:'100%',maxWidth:1360,alignSelf:'center',
      paddingHorizontal:ctx.width()<700?8:24,paddingBottom:ctx.width()<700?8:20}}>
    <If when={data()} else={<View style={{flex:1}}>
      <View style={row}><Button label="返回" icon="back" action={ctx.back}/></View>
      <Status text={error()||'正在打开编辑器…'} action={error()?load:undefined}/>
    </View>}>
      <Workspace ctx={ctx} store={data()!} finish={finish} status={status} failed={failed}
        confirm={confirm} prompt={v=>prompt.set(v)} onLeave={fn=>leave=fn}/>
    </If>
    <If when={prompt()}><Fields prompt={prompt()!} close={()=>prompt.set(null)}/></If>
  </View>
}

function Workspace(p:{ctx:Context,store:ComposerStore,finish:(path?:string)=>void,
    status:()=>string,failed:()=>boolean,confirm:Confirm,prompt:(dialog:Prompt)=>void,
    onLeave:(fn:(back:boolean)=>Promise<boolean>)=>void}) {
  const {ctx,store}=p
  const {initial,mode,textOnly}=store
  const title=signal(initial.title)
  const items=signal(initial.items)
  const cover=signal(initial.cover)
  const zoom=signal('')
  const busy=signal(false)
  const preview=signal(false)
  const panel=signal<Panel>('')
  const visitedAgent=signal(false)
  const compact=()=>ctx.width()<900
  const narrow=()=>ctx.width()<600
  const short=()=>windowSize().height<715
  const padding=()=>narrow()?14:26
  const aside=()=>Math.min(384,Math.max(302,Math.round(ctx.width()*.28)))
  const disabled=()=>busy()||preview()
  const width=()=>Math.min(1360,ctx.width())-(compact()?0:aside()+18)-2*padding()-(ctx.width()<700?16:48)
  const editor=createRichEditor({doc:initial.doc,extensions:extensions({
    photo:props=>PhotoNode(props,{disabled,preview,prompt:p.prompt,zoom:url=>zoom.set(url),width}),
    reference:ReferenceNode,
  })})
  placeCaret(editor)
  const revision=signal(editor.revision)
  const excerpt=signal('')
  const count=signal(0)
  const issue=signal('')
  let alive=true
  function focus(){if(alive && !disabled())editor.focus()}
  function snapshot(doc=editor.doc):DraftContent {return {doc,title:title(),items:items(),cover:cover()}}
  function validate(doc:RichNodeJSON){
    const size=store.bodyLength(snapshot(doc))
    if(size>12000) throw Error('正文含格式标记不能超过 12000 个字符。')
  }
  function update(save=true){
    const draft=snapshot()
    const text=plainText(draft.doc).trim()
    count.set(text.length)
    excerpt.set(text.replace(/\s+/g,' ').slice(0,120))
    try {validate(draft.doc);issue.set('')} catch(err:any){issue.set(err.message)}
    if(save) store.changed(draft)
  }
  update(false)
  cleanup(editor.on('revision',e=>revision.set(e.revision)))
  cleanup(editor.on('update',()=>update()))
  cleanup(()=>{alive=false;editor.dispose()})

  function close(){panel.set('')}
  function open(name:Panel){
    if(name==='agent')visitedAgent.set(true)
    panel.set(panel()===name?'':name)
  }
  function togglePreview(){
    if(busy()) return
    editor.blur()
    close()
    preview.set(!preview())
    editor.setEditable(!preview())
  }
  let preparing:Promise<boolean>|undefined
  async function perform(fn:()=>Promise<void>){
    if(busy())return false
    busy.set(true)
    try {await fn();return true} catch(err:any){
      if(alive)ctx.toast(err.message||'操作未完成，请重试。')
      return false
    }
    finally {if(alive)busy.set(false)}
  }
  function prepare(fn:()=>Promise<void>){
    preparing=perform(fn).finally(()=>{preparing=undefined})
  }
  p.onLeave(async back=>{
    if(preparing && !await preparing)return false
    if(!alive || busy())return false
    if(back && zoom()){zoom.set('');return false}
    if(back && panel()){close();return false}
    if(back && preview()){togglePreview();return false}
    busy.set(true)
    try {await store.save();return true} finally {if(alive)busy.set(false)}
  })
  function publish(){
    if(!title().trim())return ctx.toast('请填写帖子标题。')
    if(issue())return ctx.toast(issue())
    void perform(async()=>p.finish(await store.submit()))
  }
  function keep(){
    void perform(async()=>{
      await store.store(name=>p.confirm('替换服务器草稿？','另一处已修改《'+(name||'无标题')+'》，替换后将保留当前内容。','确认替换'))
      p.finish('/me/drafts')
    })
  }
  function discard(){
    void perform(async()=>{
      if(await p.confirm('放弃草稿？',mode==='new'?'当前草稿将被删除，无法恢复。':'只删除本次修改，原稿会保留。','放弃草稿','继续编辑')){
        await store.discard()
        p.finish(store.backPath)
      }
    })
  }
  function pickCover(){
    if(disabled())return
    prepare(async()=>{
      const [photo]=await pickPhotos(1)
      if(alive && photo){cover.set(photo);update()}
    })
  }
  function insert(files?:(Blob|string)[],at?:number){
    if(disabled()||textOnly)return
    prepare(async()=>{
      const remaining=4-photoCount(editor.doc)
      if(files && files.length>remaining)throw Error('正文最多插入 4 张图片。')
      const photos:Photo[]=[]
      if(files)for(const file of files){
        photos.push(await (typeof file==='string'?readDroppedPhoto(file):readPhoto(file)))
      }
      else photos.push(...await pickPhotos(remaining))
      if(!alive || !photos.length)return
      editor.setEditable(true)
      insertPhotos(editor,photos,validate,at)
      editor.focus()
    })
  }
  const props:PanelProps={ctx,editor,title,items,disabled,close,focus,validate,
    notify:message=>ctx.toast(message),exclude:mode==='post'?store.original.id:undefined,
    setItems:list=>{items.set(list);update()}}
  function disclosure(){
    if(mode==='pending')return '保存后仍待确认'
    return ctx.state()?.localPostAnalysis?'公开可见，自部署模型将自动分析帖子文本':'公开可见，社区 AI 可引用帖子内容'
  }
  const label=mode==='new'?'发布帖子':mode==='pending'?'保存草稿':'保存修改'
  const showSide=()=>panel()!==''||(!compact() && !textOnly)
  const showCard=()=>!textOnly && (panel()==='preview'||(!compact()&&!short()&&!panel()))
  const showCollection=()=>!textOnly && (panel()==='collection'||(!compact()&&!panel()))
  effect(()=>{
    if(panel() && !zoom())return keymap.bind('escape',close,{when:'always'})
  })
  return <View style={{flex:1,minHeight:0,flexDirection:compact()?'column':'row',gap:compact()?8:18}}>
    <View style={{...rounded,flex:1,minWidth:0,minHeight:0,overflow:'hidden',borderRadius:narrow()?16:22}}>
      <View style={{...row,paddingHorizontal:narrow()?6:16,paddingVertical:narrow()?6:14,gap:narrow()?3:9}}>
        <ToolButton label="返回" icon="back" press={ctx.back} disabled={busy()}/>
        <View style={{flex:1}}/>
        <Button small label={preview()?'继续编辑':'预览'} disabled={busy()} action={togglePreview}/>
        <Button small label={p.failed()&&store.conflict()&&mode==='new'?'另存新稿':'存为草稿'} disabled={busy()} action={keep}/>
        <Button small primary label={label} disabled={busy()} action={publish}/>
      </View>
      <View style={{paddingHorizontal:padding(),paddingBottom:narrow()?7:12}}>
        <If when={preview()||store.fixedTitle} else={
          <Input accessibilityLabel="标题" placeholder="写个标题" maxLength={180} value={title()} readonly={busy()}
            onSubmit={focus} onChange={e=>{title.set(e.value);update()}}
            style={{fontSize:narrow()?22:28,fontWeight:700,color:color.ink,height:narrow()?43:56}}/>
        }>
          <Text style={{fontSize:narrow()?22:28,fontWeight:700,color:color.ink,lineHeight:narrow()?32:41,numberOfLines:3}}>
            {title()||'无标题'}
          </Text>
        </If>
        <If when={!preview()}>
          <Toolbar editor={editor} revision={revision} disabled={disabled} focus={focus} textOnly={textOnly}
            insert={()=>insert()} open={open} compact={()=>compact()||short()} prompt={p.prompt} agent={()=>panel()==='agent'}/>
        </If>
      </View>
      <View style={{flex:1,minHeight:0,marginHorizontal:padding()}}
          onFileDrop={e=>{
            if(e.files.some(f=>!f.file))return ctx.toast('图片过大，请重新选择。')
            const files=e.files.length?e.files.map(f=>f.file!):e.uris
            if(files.length)insert(files,e.pagePosition?editor.posAtPageCoords(e.pagePosition)??undefined:undefined)
          }}>
        <RichEditor accessibilityLabel="正文" editor={editor} editable={!preview()&&!busy()}
          placeholder="写下你的想法…" pasteMaxSize={fileLimit}
          onPasteFiles={({paste})=>{
            if(paste.tooLarge.length)return ctx.toast('单张图片不能超过 144 MB。')
            if(paste.files.length)insert(paste.files.map(f=>new Blob([f.data],{type:f.mime})))
            else if(paste.uris.length)insert(paste.uris)
          }}
          style={{flex:1,minHeight:0}} styles={{content:{fontSize:17,lineHeight:30,color:color.ink,paddingVertical:8},
            caret:{color:color.primary},placeholder:{color:'#898899'},selection:{backgroundColor:'#dcd7ff'}}}/>
      </View>
      <If when={issue()||p.failed()}>
        <View style={{...row,paddingHorizontal:padding(),paddingVertical:5,gap:4}}>
          <Text style={{color:'#a6302c',fontSize:13,flex:1}}>{issue()||p.status()}</Text>
          <If when={p.failed()&&!store.conflict()}><Button small label="重试保存" disabled={busy()}
            action={()=>perform(store.save)}/></If>
        </View>
      </If>
      <View style={{...row,gap:12,borderTopWidth:1,borderColor:color.well,paddingHorizontal:padding(),height:42}}>
        <Text style={{fontSize:13,color:color.dim}}>{count()} 字</Text>
        <Text style={{fontSize:13,color:color.dim,flex:1,numberOfLines:1}}>
          {p.failed()?'':p.status()||'草稿自动保存'}
        </Text>
        <If when={width()>=580}>
          <Text style={{fontSize:12,color:color.dim}}>{disclosure()}</Text>
        </If>
        <View role="button" accessibilityLabel="放弃草稿" onPress={discard} style={{paddingVertical:10,cursor:'pointer'}}>
          <Text style={{fontSize:13,color:color.dim}}>放弃草稿</Text>
        </View>
      </View>
      <If when={width()<580 && !panel()}>
        <Text style={{paddingHorizontal:padding(),paddingBottom:8,color:color.dim,fontSize:12}}>{disclosure()}</Text>
      </If>
    </View>
    <View style={{flexDirection:'column',display:showSide()?'flex':'none',gap:14,minHeight:0,width:compact()?'100%':aside(),
        height:compact()?Math.min(390,windowSize().height*.43):undefined}}>
      <If when={showCard()}>
        <Scroll style={{flex:showCollection()?undefined:1,flexShrink:0}}>
          <CardPreview ctx={ctx} title={title} cover={cover} excerpt={excerpt} disabled={disabled} pick={pickCover}
            compact={compact} zoom={src=>zoom.set(src)} close={panel()==='preview'?close:undefined} remove={()=>{cover.set(null);update()}}/>
        </Scroll>
      </If>
      <If when={showCollection()}>
        <View style={{...rounded,flex:1,minHeight:0}}><CollectionPanel {...props}/></View>
      </If>
      <If when={visitedAgent()}>
        <View style={{...rounded,flexDirection:'column',flex:1,minHeight:0,display:panel()==='agent'?'flex':'none'}}><AgentPanel {...props}/></View>
      </If>
    </View>
    <If when={zoom()}>
      <Dialog accessibilityLabel="预览图片" onCancel={()=>zoom.set('')} backdropStyle={{backgroundColor:'#171627de'}}
          style={{width:'96%',maxWidth:1200,alignSelf:'center',margin:'auto',gap:12}}>
        <PhotoImage src={zoom()} height={windowSize().height*.72}/>
        <View style={{alignSelf:'center'}}><Button label="关闭图片" action={()=>zoom.set('')}/></View>
      </Dialog>
    </If>
  </View>
}
