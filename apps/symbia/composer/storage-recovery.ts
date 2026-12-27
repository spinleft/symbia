import { Storage } from 'nsh'
import { browserRecovery } from './storage-web'
import type { RichNodeJSON } from 'nsh/base'

export type StoredPhoto = {id?:string,upload?:number,caption:string}
export type Packed = {
  snapshot:{
    title:string,doc:RichNodeJSON,cover:StoredPhoto|null,
    items:string[],itemVersions?:number[],
  }
  images:string[]
}
export type Copy = Packed & {revision:string|null,collected?:any[]}

type Journal = Omit<Copy,'images'> & {
  time:number, slot:string, media?:string, serverImages:boolean
}

// A window owns a distinct journal. An acknowledgement in one window must
// never erase a second window's changes to the same server revision.
export function recovery(site:string,owner:string,source:string) {
  const browser=browserRecovery(owner,source)
  if (browser) return browser
  const prefix = 'composer:'+JSON.stringify([site,owner,source])+':'
  const key = prefix + crypto.randomUUID()
  let recovered:{key:string,raw:string,media?:string}|undefined
  let queue = Promise.resolve()
  let cached:string[] = []
  let localMedia:string|undefined

  async function read() {
    const keys = (await Storage.keys().catch(()=>[])).filter(k=>k.startsWith(prefix) && !k.slice(prefix.length).includes(':'))
    let latest:Journal|undefined
    for (const k of keys) {
      const raw = await Storage.getItem(k)
      if (!raw) continue
      const entry:Journal = JSON.parse(raw)
      if (!latest || entry.time > latest.time) {
        latest=entry
        recovered={key:k,raw,media:entry.media}
      }
    }
    if (!latest || !recovered) return
    const {snapshot,slot,revision,media,serverImages}=latest
    const images:string[] = media ? JSON.parse(await Storage.getItem(recovered.key+':'+media) || 'null') : []
    if (!Array.isArray(images) || !snapshot || snapshot.doc?.type!=='doc' ||
        typeof snapshot.title!=='string' || !Array.isArray(snapshot.items) ||
        (revision!==null && typeof revision!=='string')) throw new Error('本地草稿损坏，请检查服务器版本。')
    return {slot,snapshot,revision,images,serverImages}
  }

  function enqueue(task:()=>Promise<void>) {
    const result = queue.then(task)
    queue = result.catch(()=>{})
    return result
  }
  function write(slot:string,copy:Copy,serverImages:boolean) {
    const {snapshot,images,revision} = copy
    const entry:Journal = {time:Date.now(),slot,snapshot,revision,serverImages:false}
    return enqueue(async()=>{
      // Storage is shared by the app and limited to 5 MB. Never duplicate
      // uploads on every keystroke. For large files refer only to the exact
      // acknowledged revision, never to an arbitrary newer set of images.
      if (images.length) {
        if (large(images)) {
          if (!serverImages) throw new Error('附件过大，请等待服务器保存。')
          entry.serverImages=true
        } else if (localMedia && sameImages(images,cached)) entry.media=localMedia
        else {
          entry.media=crypto.randomUUID()
          await Storage.setItem(key+':'+entry.media,JSON.stringify(images))
        }
      }
      try {await Storage.setItem(key,JSON.stringify(entry))}
      catch (err) {
        if (entry.media && entry.media!==localMedia) await Storage.removeItem(key+':'+entry.media)
        throw err
      }
      const previous=localMedia
      localMedia=entry.media
      cached=localMedia ? images : []
      if (previous && previous!==localMedia) await Storage.removeItem(key+':'+previous)
    })
  }
  function clear() {
    return enqueue(async()=>{
      await Storage.removeItem(key)
      if (localMedia) await Storage.removeItem(key+':'+localMedia)
      cached=[]
      localMedia=undefined
      if (recovered && await Storage.getItem(recovered.key)===recovered.raw) {
        await Storage.removeItem(recovered.key)
        if (recovered.media) await Storage.removeItem(recovered.key+':'+recovered.media)
      }
      recovered=undefined
    })
  }
  return {read,write,clear}
}

export const sameImages=(a:string[],b:string[])=>a.length===b.length && a.every((url,i)=>url===b[i])
export const large=(images:string[])=>images.reduce((sum,url)=>sum+url.length,0)>4*1024*1024
