import {signal, type Signal} from 'nsh'

type Request = (path:string,body:undefined,options:{signal:AbortSignal,anonymous:boolean})=>Promise<any>
type Row = {id:string}
const batch = 50

function merge(first:Row[],more:Row[]) {
  const seen=new Set(first.map(p=>p.id))
  const result=[...first]
  for (const row of more) if (!seen.has(row.id)) {
    result.push(row)
    seen.add(row.id)
  }
  return result
}

// The same public catalogue feeds the home page and header suggestions.
// Keep the server boundary opaque: the rendered timestamps lose microseconds.
// Older instances only expose this boundary through /feed, so start at its
// first page and skip overlaps when the 150-item snapshot has no cursor field.
function boundary(data:any):string|null {
  if (data.feedCursor===undefined && data.items?.length>=150) return ''
  return data.feedCursor || null
}

export function createFeedPages(state:Signal<any>,api:Request) {
  const cursor=signal<string|null>(null), busy=signal(false), problem=signal('')
  const heights=signal<Record<string,number>>({})
  let request:AbortController|undefined, headSize=0, recheck=false
  let authors:Row[]=[]
  function stop() {
    request?.abort()
    request=undefined
    busy.set(false)
    problem.set('')
  }
  function reset() {
    stop()
    cursor.set(null)
    authors=[]
    headSize=0
    recheck=false
    heights.set({})
  }

  async function load(depth=0) {
    if (busy() || cursor()===null) return
    const task=request=new AbortController()
    const {signal}=task
    busy.set(true)
    problem.set('')
    try {
      let next=cursor()
      const legacy=next===''
      const visited=new Set<string>()
      const items:Row[]=[]
      let people:Row[]=[], overlaps=0
      const current=state().items.slice(0,depth ? headSize : undefined)
      const ids=new Set(current.map((p:Row)=>p.id))
      while (next!==null) {
        if (visited.has(next)) throw new Error('帖子列表未能继续，请刷新后重试。')
        visited.add(next)
        const limit=depth && !legacy ? Math.min(100,depth-items.length) : batch
        const data=await api('feed?sort=latest&limit='+limit+(next?'&cursor='+encodeURIComponent(next):''),
          undefined,{signal,anonymous:true})
        if (signal.aborted) return
        if (!Array.isArray(data?.items) || (data.nextCursor!=null &&
          (typeof data.nextCursor!=='string' || !data.nextCursor || visited.has(data.nextCursor))))
          throw new Error('帖子列表未能继续，请刷新后重试。')
        const before=items.length
        for (const row of data.items) {
          if (!row?.id || ids.has(row.id) || (row.status && row.status!=='published')) continue
          ids.add(row.id)
          items.push(row)
        }
        people=merge(people,data.users || [])
        next=data.nextCursor ?? null
        if (depth ? items.length>=depth : items.length>0) break
        // Bound duplicate-only responses, including an older server's head.
        overlaps=items.length===before ? overlaps+1 : 0
        if (overlaps>=4 && next!==null) throw new Error('帖子列表未能继续，请刷新后重试。')
      }
      if (signal.aborted) return
      authors=depth?people:merge(authors,people)
      state.update(old=>({...old,items:old.items.slice(0,current.length).concat(items),users:merge(old.users || [],authors)}))
      cursor.set(next)
    } catch (err:any) {
      if (signal.aborted) return
      if (depth) {
        // Don't retain an obsolete tail when revalidation failed, especially
        // after withdrawal. A retry resumes at the new public boundary.
        state.update(old=>({...old,items:old.items.slice(0,headSize)}))
        authors=[]
      }
      problem.set(err.message || '未能加载更多帖子，请检查网络后重试。')
    } finally {
      if (!signal.aborted) {
        request=undefined
        busy.set(false)
      }
    }
  }

  function refresh(data:any) {
    const old=state()
    if (old?.instanceId!==data.instanceId || old?.user?.id!==data.user?.id) reset()
    const start=boundary(data)
    const tail=headSize && start!==null ? old.items.slice(headSize) : []
    const changed=!headSize || recheck || start!==boundary(old || {}) || data.feedVersion!==old?.feedVersion
      || (tail.length && JSON.stringify(data.marks)!==JSON.stringify(old?.marks))
    headSize=data.items?.length || 0
    recheck=false
    if (changed || !old || start===null) {
      stop()
      cursor.set(start)
      authors=[]
    }
    // Refresh public rows without losing the current location on Back. A
    // routine state poll with no public changes doesn't reread the archive.
    state.set(tail.length ? {...data,items:merge(data.items,tail),users:merge(data.users || [],authors)} : data)
    if (changed && tail.length) void load(tail.length)
  }
  return {refresh,reset,heights,busy,problem,more:()=>cursor()!==null,load:()=>load(),invalidate:()=>{recheck=true}}
}
