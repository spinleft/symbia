import { cleanup, signal } from "nsh";
import type { Context } from "../core";
import { enc, type Comment, type Detail } from "./model";

export type ReaderUpdates = ReturnType<typeof readerUpdates>;

// Article analysis, comments and their citations share one detail snapshot.
// Keep the article mounted across updates to preserve the reply and draft.
export function readerUpdates(ctx:Context,id:string) {
  const detail = signal<Detail|null>(null), error = signal("");
  const expanded = signal(false), busy = signal(false), notice = signal("");
  const postedIds = new Set<string>();
  let timer:number|undefined, checks = 0, disposed = false;
  let request:AbortController|undefined;
  cleanup(()=>{ disposed = true; clearTimeout(timer); request?.abort(); });

  function schedule() {
    clearTimeout(timer);
    if (disposed || busy() || !detail()) return;
    const reading = detail()?.reading;
    const processing = (s?:string) => s==="pending" || s==="running";
    if (processing(reading?.status) || reading?.relatedPending ||
        processing(reading?.discussion?.status) || postedIds.size) {
      if (++checks<=24) timer=setTimeout(load,Math.min(8000,checks*2000));
      else ctx.toast("整理仍在进行，可稍后刷新查看。");
    } else {
      checks = 0;
      if (expanded()) timer=setTimeout(load,30000);
    }
  }

  async function load() {
    if (disposed) return;
    clearTimeout(timer);
    request?.abort();
    request = new AbortController();
    const {signal} = request;
    busy.set(true);
    error.set("");
    try {
      const data:Detail = await ctx.api("items/"+enc(id),undefined,{anonymous:true,signal});
      if (signal.aborted) return;
      if (data.item.id!==id || (detail() && data.item.version!==detail()!.item.version)) {
        if (!detail()) error.set("帖子信息不匹配，请重新加载。");
        else {
          notice.set("帖子已更新，请重新打开查看。");
          ctx.toast(notice());
        }
        busy.set(false);
        return;
      }
      // A response racing a write must not put the previous summary back.
      if ([...postedIds].every(id=>data.comments?.some(c=>c.id===id))) {
        postedIds.clear();
        notice.set("");
        detail.set(data);
        if (!data.reading?.discussion) expanded.set(false);
      } else notice.set("正在同步刚发布的评论…");
    } catch(e:any) {
      if (signal.aborted) return;
      if (detail()) notice.set("未能核对最新讨论，请刷新评论。");
      else error.set(e.message || "暂时无法加载帖子。");
    }
    busy.set(false);
    schedule();
  }
  function refresh() {
    checks = 0;
    void load();
  }
  function toggle() {
    expanded.set(!expanded());
    if (expanded()) {
      notice.set("正在核对最新讨论…");
      if (!busy()) refresh();
    } else schedule();
  }
  function posted(comment:Comment) {
    const current = detail();
    if (!current || disposed) return;
    const list = current.comments || [];
    const comments = list.some(c=>c.id===comment.id) ? list : [...list,comment];
    const enabled = !!(current.reading?.discussion || ctx.state()?.discussionAnalysis);
    detail.set({...current,comments,item:{...current.item,comments:comments.length},
      reading:current.reading && {...current.reading,discussion:undefined}});
    postedIds.add(comment.id);
    if (enabled) notice.set("正在同步刚发布的评论…");
    refresh();
  }
  void load();
  return {detail,error,notice,busy,expanded,refresh,toggle,posted};
}
