import { cleanup, Image, signal, Text, View } from "nsh"
import { TextView } from "nsh/base"
import type { Context } from "../core"
import type { Photo } from "../reader/model"
import { articleLayout } from "../reader/prose"
import { body, hint, session } from "./shared"

type Article = {body:string,images?:Photo[]}

export function reviewLayout(article:Article) {
  const images = article.images || []
  const {blocks,cover} = articleLayout(article.body,images)
  // Legacy posts share their first body image with the cover. An attachment
  // missing from the Markdown is still published and must also be reviewed.
  const shown = new Set(blocks.flatMap(b=>"image" in b ? [b.image] : []))
  if (cover && !shown.has(cover)) blocks.unshift({image:cover})
  for (const image of images) {
    if (image!==cover && !shown.has(image)) blocks.push({image})
  }
  return {blocks,cover}
}

// The collapsed preview only describes the pictures. Approval fetches each
// private attachment once, even when it occurs in more than one paragraph.
export function ReviewBody(p:{ctx:Context,article:Article,ready?:(ok:boolean)=>void}) {
  const {ctx,article,ready} = p
  const images = article.images || []
  const {blocks,cover} = reviewLayout(article)
  const active = session(ctx), failed = signal(false)
  const controller = new AbortController()
  const sources = images.map(()=>signal(""))
  const loaded = new Set<number>()
  cleanup(()=>{
    controller.abort()
    for (const src of sources) if (src()) URL.revokeObjectURL(src())
    ready?.(false)
  })
  function fail() {
    if (!active() || controller.signal.aborted) return
    failed.set(true)
    ready?.(false)
  }
  function decoded(index:number) {
    if (!active() || controller.signal.aborted || failed()) return
    loaded.add(index)
    if (loaded.size===images.length) ready?.(true)
  }
  if (ready) images.forEach((image,i)=>{
    ctx.draftImage(image.id,controller.signal).then(blob=>{
      if (active() && !controller.signal.aborted) sources[i].set(URL.createObjectURL(blob))
    }).catch(fail)
  })
  return <View style={{gap:10}}>
    <Each of={blocks}>{entry=>{
      const block = entry()
      if ("parts" in block) return <Text style={body}>{block.parts.map(t=>t.text).join("")}</Text>
      if ("block" in block) return <TextView document={{blocks:[block.block]}} links="report"
        renderImage={image=><Text style={body}>{image.alt||""}</Text>}/>
      const image = block.image, index = images.indexOf(image)
      const label = [image===cover?"封面":"插图 "+(index+(cover?0:1)),image.caption].filter(Boolean).join(" · ")
      return <View style={{gap:5}}>
        <Text style={hint}>{label}</Text>
        <If when={sources[index]()}>{src=>
          <Image src={src()} accessibilityLabel={label} style={{width:"100%",height:210,objectFit:"contain"}}
            onLoad={()=>decoded(index)} onError={fail}/>}
        </If>
      </View>
    }}</Each>
    <If when={failed()}><Text style={hint}>图片加载失败，请重新打开并核对后再发布。</Text></If>
  </View>
}
