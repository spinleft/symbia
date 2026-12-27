import {cleanup, Image, platform, signal, Text, View, WebView, windowSize,
  type WebViewRef, type PickedImage} from 'nsh'
import {Dialog, Slider} from 'nsh/base'
import {Action, card, hint, primary, row, title} from '../space/shared'
import {actions, warning} from './forms'

// Keep the selection in original image pixels, independent of preview scale.
export function cropRegion(width:number,height:number,zoom:number,cx = width/2,cy = height/2) {
  const size = Math.min(width,height) / Math.max(1,zoom)
  const x = Math.min(width-size,Math.max(0,cx-size/2))
  const y = Math.min(height-size,Math.max(0,cy-size/2))
  return {x,y,size}
}

const jpeg='data:image/jpeg;base64,'
const maxBytes=512*1024
const failed='无法生成头像，请换一张图片。'

// NSH's OffscreenCanvas only exports PNG. On Web, encode the local preview
// directly with the browser's canvas, without requiring scripts in a frame.
async function webAvatar(src:string,{x,y,size}:ReturnType<typeof cropRegion>) {
  const doc=(globalThis as any).document
  const image=doc.createElement('img')
  image.src=src
  await image.decode()
  const canvas=doc.createElement('canvas')
  canvas.width=canvas.height=512
  const g=canvas.getContext('2d')
  g.fillStyle='#fff'
  g.fillRect(0,0,512,512)
  g.imageSmoothingQuality='high'
  g.drawImage(image,x,y,size,size,0,0,512,512)
  for (const quality of [.92,.84,.72]) {
    const data:string=canvas.toDataURL('image/jpeg',quality)
    if (data.length-jpeg.length<=4*Math.floor(maxBytes/3)) return data
  }
  return ''
}

// The Windows offscreen canvas can finish before it decodes a blob URL,
// returning an empty bitmap. Draw and encode in one isolated local canvas
// after image.onload. No URL, network access or source data in the markup.
const encoder=`<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<script>
  let input=''
  window.addEventListener('message',e=>{
    if(typeof e.data!=='string' || !e.data.startsWith('avatar:')) return
    if(e.data!=='avatar:encode') { input+=e.data.slice(7); return }
    const {src,x,y,size}=JSON.parse(input)
    input=''
    const image=new Image()
    image.onerror=()=>window.nsh.postMessage('error')
    image.onload=()=>{
      const canvas=document.createElement('canvas')
      canvas.width=canvas.height=512
      const g=canvas.getContext('2d')
      g.fillStyle='#fff'
      g.fillRect(0,0,512,512)
      g.imageSmoothingQuality='high'
      g.drawImage(image,x,y,size,size,0,0,512,512)
      for(const q of [.92,.84,.72]){
        const data=canvas.toDataURL('image/jpeg',q)
        if(data.length-23<=4*Math.floor(524288/3)) return window.nsh.postMessage(data)
      }
      window.nsh.postMessage('error')
    }
    image.src=src
  })
</script>`

function Encoder(props:{input:string,finish:(value:string)=>void}) {
  let view:WebViewRef|undefined
  const timeout=setTimeout(()=>props.finish(''),20000)
  cleanup(()=>clearTimeout(timeout))
  function encode() {
    if (!view) return
    const data=props.input
    for(let i=0;i<data.length;i+=120000) view.postMessage('avatar:'+data.slice(i,i+120000))
    view.postMessage('avatar:encode')
  }
  return <WebView html={encoder} allowNavigation={[]} incognito scrollable={false}
      ref={ref=>view=ref} onLoad={encode}
      onMessage={e=>props.finish(e.data)} onError={()=>props.finish('')}
      style={{position:'absolute',width:1,height:1,right:0,bottom:0}}/>
}

export function Photo(props:{data:string,diameter:number}) {
  const src=URL.createObjectURL(new Blob([Buffer.from(props.data.slice(jpeg.length),'base64')],{type:'image/jpeg'}))
  cleanup(()=>URL.revokeObjectURL(src))
  return <Image src={src} style={{width:props.diameter,height:props.diameter,borderRadius:props.diameter/2}}/>
}

export function Crop(props:{photo:PickedImage,close:()=>void,accept:(data:string)=>void}) {
  const {width,height}=props.photo.size
  const src=URL.createObjectURL(props.photo.file)
  let active=true
  cleanup(()=>{active=false;URL.revokeObjectURL(src)})
  const busy=signal(false), loaded=signal(false), error=signal(''), input=signal('')
  const zoom=signal(1)
  const region=signal(cropRegion(width,height,1))
  const side=()=>Math.max(105,Math.min(316,windowSize().width-90,windowSize().height-253))
  const scale=()=>side()/region().size
  let startX=0,startY=0
  function shift(dx:number,dy:number,z=zoom()) {
    if (busy()) return
    const {x,y,size}=region()
    zoom.set(Math.min(4,Math.max(1,z)))
    region.set(cropRegion(width,height,zoom(),x+size*(.5-dx),y+size*(.5-dy)))
  }
  function finish(data:string) {
    if (!active || !busy()) return
    input.set('')
    busy.set(false)
    if (data.startsWith(jpeg+'/9j/') && data.length-jpeg.length<=4*Math.floor(maxBytes/3)) {
      const bytes=Buffer.from(data.slice(jpeg.length),'base64')
      if (bytes.length<=maxBytes && bytes.at(-2)===255 && bytes.at(-1)===217) return props.accept(data)
    }
    error.set(failed)
  }
  async function accept() {
    if (!active || busy() || !loaded()) return
    busy.set(true)
    error.set('')
    try {
      if (platform.os==='web') return finish(await webAvatar(src,region()))
      const file=props.photo.file
      const data='data:'+file.type+';base64,'+Buffer.from(await file.arrayBuffer()).toString('base64')
      if (!active) return
      input.set(JSON.stringify({...region(),src:data}))
    } catch {finish('')}
  }
  return <Dialog accessibilityLabel="调整头像" animation="fade" onCancel={props.close} closeOnBackdropPress
      backdropStyle={{backgroundColor:'#17142d55'}}
      style={{...card,margin:'auto',alignSelf:'center',width:'92%',maxWidth:410,padding:19,gap:12}}>
    <Text style={title}>调整头像</Text>
    <Text style={hint}>拖动图片或使用方向键调整位置</Text>
    <View focusable accessibilityLabel="头像预览" captureKeys={['ArrowLeft','ArrowRight','ArrowUp','ArrowDown']}
        onKeyDown={e=>{
          const step=e.modifiers.shift ? .1 : .02
          if(e.key==='ArrowLeft') shift(-step,0)
          if(e.key==='ArrowRight') shift(step,0)
          if(e.key==='ArrowUp') shift(0,-step)
          if(e.key==='ArrowDown') shift(0,step)
        }}
        onStartShouldSetResponder={()=>true}
        onResponderGrant={e=>{startX=e.pageX; startY=e.pageY}}
        onResponderMove={e=>{
          shift((e.pageX-startX)/side(),(e.pageY-startY)/side())
          startX=e.pageX; startY=e.pageY
        }}
        style={{alignSelf:'center',width:side(),height:side(),borderRadius:side()/2,overflow:'hidden',backgroundColor:'#fff'}}>
      <Image src={src} onLoad={()=>loaded.set(true)} onError={()=>error.set('图片无法打开，请换一张图片。')}
        style={{position:'absolute',left:-region().x*scale(),top:-region().y*scale(),width:width*scale(),height:height*scale()}}/>
    </View>
    <View style={row}>
      <Action label="缩小" text="−" press={()=>shift(0,0,zoom()-.2)} disabled={zoom()<=1||busy()}/>
      <Slider accessibilityLabel="缩放头像" min={1} max={4} step={.01} value={zoom()} disabled={busy()}
          onChange={e=>{if(typeof e.value==='number') shift(0,0,e.value)}}
          style={{flex:1}} trackStyle={{height:33,justifyContent:'center'}}
          indicatorStyle={{height:5,borderRadius:5,backgroundColor:'#e8e5f4'}}
          rangeStyle={{backgroundColor:primary,borderRadius:4}}
          thumbStyle={{width:18,height:18,borderRadius:9,backgroundColor:primary}}/>
      <Action label="放大" text="+" press={()=>shift(0,0,zoom()+.2)} disabled={zoom()>=4||busy()}/>
    </View>
    <If when={error()}><Text style={warning}>{error()}</Text></If>
    <View style={actions}>
      <Action text="重置" disabled={busy()} press={()=>{zoom.set(1);region.set(cropRegion(width,height,1))}}/>
      <Action text="取消" press={props.close}/>
      <Action text={busy()?'正在处理…':'使用头像'} disabled={!loaded()||busy()} press={accept} solid/>
    </View>
    <If when={input()}>{job=><Encoder input={job()} finish={finish}/>}</If>
  </Dialog>
}
