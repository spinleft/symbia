import {modelLabel} from "./knowledge-status"

export type ChatMode = "temporary" | "reference" | "capture"
type Source = {id:string, title:string, index:number}
export type Turn = {
  question:string, answer:string, sources:Source[], label:string,
  receipt:string, historyCount:number,
}

// Only completed text pairs travel with a follow-up. Source records, usage,
// private retrieval counts and save receipts stay out of model context.
export function recentHistory(turns:Pick<Turn,"question"|"answer">[]) {
  const clip=(s:string)=>s.slice(0,1200).replace(/[\uD800-\uDBFF]$/,"")
  return turns.slice(-3).flatMap(t=>[
    {role:"user",content:clip(t.question)},
    {role:"assistant",content:clip(t.answer)},
  ])
}

function receipt(mode:ChatMode,reply:any) {
  if (mode==="reference") return Number.isSafeInteger(reply.privateCount)
    ? "参考了 "+reply.privateCount+" 条个人经验 · 未自动保存" : "未自动保存"
  if (mode==="temporary") return "临时会话 · 未自动保存"
  switch(reply.experienceCapture) {
    case "saved": return "已自动保存摘要到我的经验"
    case "duplicate": return "已有相同经验，未重复保存"
    case "failed": return "摘要未能保存，可手动整理经验"
    case "skipped": return "本轮未提取适合保存的摘要"
    case "disabled": return "本轮自动保存未开启"
    default: return reply.experienceSaved===true ? "已保存到我的经验" :
      reply.experienceSaveFailed ? "摘要未能保存，可手动整理经验" : "未确认保存摘要"
  }
}

export function completedTurn(question:string,mode:ChatMode,reply:any,sent:number):Turn|null {
  if (typeof reply?.answer!=="string" || !reply.answer.trim() || reply.answer.includes("\0")) return null
  const answer=reply.answer.trim()
  const sources:Source[]=[]
  if (Array.isArray(reply.sources)) reply.sources.forEach((s:any,i:number)=>{
    if (typeof s?.id==="string" && s.id && typeof s.title==="string" && answer.includes("["+(i+1)+"]"))
      sources.push({id:s.id,title:s.title,index:i+1})
  })
  return {question,answer,sources,label:modelLabel(reply),receipt:receipt(mode,reply),
    historyCount:Number.isSafeInteger(reply.historyCount)?reply.historyCount:sent}
}
