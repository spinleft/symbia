import type { Copy } from './storage-recovery'

type Entry = Pick<Copy,'snapshot'|'revision'> & {
  id:string, time:number, slot:string, mediaId:string|null
}
type Media = {id:string|null,images:string[]}
const database='symbia-editor-recovery'
const unavailable=()=>new Error('无法在本机保留草稿，请重试保存后再离开。')

// Browser storage is already scoped to an origin. Keep the journal protocol
// so users can recover unsent edits (including original upload data) on update.
export function browserRecovery(owner:string,source:string) {
  const host=globalThis as any
  try { if (!host.indexedDB) return } catch {return}
  const key=database+':'+JSON.stringify([owner,source])
  const seen=new Set<string>()
  let bundle:Media={id:null,images:[]}
  function mirror():Entry|undefined {
    try {return JSON.parse(host.localStorage.getItem(key))} catch {return}
  }
  function removeMirror() {
    const entry=mirror()
    if (entry && seen.has(entry.id)) host.localStorage.removeItem(key)
  }
  // Compare and replace the head atomically. Typing after the first upload
  // changes only the small head record. Other windows own their own writes.
  async function transaction(change?:(store:any,old?:Entry)=>void) {
    const db=await new Promise<any>((resolve,reject)=>{
      const req=host.indexedDB.open(database,1)
      req.onupgradeneeded=()=>req.result.createObjectStore('copies')
      req.onsuccess=()=>resolve(req.result)
      req.onerror=()=>reject(req.error)
    })
    try {
      return await new Promise<{entry?:Entry,media?:Media}>((resolve,reject)=>{
        const tx=db.transaction('copies',change?'readwrite':'readonly')
        const store=tx.objectStore('copies')
        const head=store.get(key)
        const media=change ? null : store.get(key+'/images')
        tx.oncomplete=()=>resolve({entry:head.result,media:media?.result})
        tx.onabort=()=>reject(tx.error || unavailable())
        if (change) head.onsuccess=()=>{
          try {change(store,head.result)}
          catch (error) {tx.abort();reject(error)}
        }
      })
    } finally {db.close()}
  }
  let queue=Promise.resolve()
  function enqueue(change:(store:any,old?:Entry)=>void) {
    const pending=queue.then(()=>transaction(change))
    queue=pending.then(()=>{},()=>{})
    return pending
  }
  async function read() {
    const {entry,media}=await transaction().catch(()=>({entry:undefined,media:undefined}))
    const options=[mirror(),entry].filter((e):e is Entry=>!!e?.id && e.snapshot?.doc?.type==='doc' &&
      typeof e.snapshot.title==='string' && Array.isArray(e.snapshot.items))
    for (const e of options) seen.add(e.id)
    for (const e of options.sort((a,b)=>b.time-a.time)) {
      if (e.mediaId!==null && (!media || e.mediaId!==media.id || !Array.isArray(media.images))) continue
      if (e.mediaId && media) bundle=media
      return {slot:e.slot || source,snapshot:e.snapshot,revision:e.revision,images:bundle.images,serverImages:false}
    }
  }
  async function write(slot:string,{snapshot,revision,images}:Copy) {
    if (bundle.images.length!==images.length || bundle.images.some((url,i)=>url!==images[i]))
      bundle={id:images.length ? crypto.randomUUID() : null,images}
    const media=bundle
    const entry:Entry={slot,snapshot,revision,time:Date.now(),id:crypto.randomUUID(),mediaId:media.id}
    seen.add(entry.id)
    // A small synchronous copy protects text even when a tab closes while
    // IndexedDB is still opening. Never store data URLs in localStorage.
    try {
      const previous=mirror()
      if (!previous || seen.has(previous.id)) host.localStorage.setItem(key,JSON.stringify(entry))
    } catch {}
    try {
      await enqueue((store,current)=>{
        if (current && !seen.has(current.id)) throw unavailable()
        if (media.id && media.id!==current?.mediaId) store.put(media,key+'/images')
        if (!media.id && current?.mediaId) store.delete(key+'/images')
        store.put(entry,key)
      })
      if (mirror()?.id===entry.id) removeMirror()
    } catch (err) {
      if (media.id || mirror()?.id!==entry.id) throw err
    }
  }
  async function clear() {
    removeMirror()
    const ack=new Set(seen)
    bundle={id:null,images:[]}
    await enqueue((store,current)=>{
      if (!current || !ack.has(current.id)) return
      store.delete(key)
      store.delete(key+'/images')
    })
    for (const id of ack) seen.delete(id)
  }
  return {read,write,clear}
}
