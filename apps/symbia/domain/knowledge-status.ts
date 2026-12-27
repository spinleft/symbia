// The site can use a live provider for one task and a simulator for another.
// A current connection cannot establish what produced a historical result.
export type ModelSource = {
  mode?: "live"|"demo"|"unknown"
  provider?: string
  model?: string
  billing?: string
}

export function modelLabel(source?:ModelSource) {
  const label = source?.mode==="live" ? "真实模型" : source?.mode==="demo" ? "演示模型" : "模型来源未确认"
  return [label,source?.model,source?.provider && source.provider!=="demo" && source.provider!==source.model && source.provider,
    source?.billing==="uncertain" && "用量待核实"]
    .filter(Boolean).join(" · ")
}

export function knowledgeReport(rule:any) {
  const r = rule || {}
  const pending = !!(r.available && r.enabled && r.pending && !r.pausedForBudget)
  const badge = !rule ? "正在读取" : !r.available ? "站点暂停" : !r.enabled ?
    r.connectionId ? "需重新授权" : r.firstRun===false ? "已撤销授权" : "未授权" :
    r.pausedForBudget ? "额度不足" : pending ? "整理中" : "已授权"
  const model = r.connectionId || r.enabled ? modelLabel(r) : ""
  const parts:string[] = [], count = r.historyCount || 0
  if (r.firstRun && !r.enabled && !r.connectionId) {
    parts.push(count ? "首次授权将整理已有的 "+count+" 条资料，之后只处理新增或修改的内容。" :
      "还没有历史资料。首次授权后会整理新增的帖子、收藏和个人经验。")
  } else if (r.firstRun) {
    parts.push("这次授权只整理新内容。撤销后重新授权，可一并整理已有资料。")
  } else if (!r.enabled && !r.connectionId && rule) {
    parts.push("已停止自动整理，已有命题仍可核对。重新授权只处理之后新增或修改的资料。")
  } else if (rule) {
    if (count) {
      parts.push("首扫成功 "+(r.historySucceeded||0)+" / "+count+" 条")
      if (r.historyPending) parts.push("首扫待处理 "+r.historyPending+" 条")
      if (r.historyFailed) parts.push("首扫未完成 "+r.historyFailed+" 条")
      if (r.historyInvalidated) parts.push("首扫已失效 "+r.historyInvalidated+" 条")
    }
    if (r.incrementalSucceeded) parts.push("增量成功 "+r.incrementalSucceeded+" 条")
    if (r.incrementalPending) parts.push("增量待处理 "+r.incrementalPending+" 条")
    if (r.incrementalFailed) parts.push("增量未完成 "+r.incrementalFailed+" 条")
    if (!parts.length) parts.push(r.pending ? r.pending+" 条待整理" : "只整理之后新增或修改的资料。")
  }
  const issue = !rule ? "" : !r.available ? "站点已暂停个人自动化。" :
    !r.enabled && r.connectionId ? "模型配置或权限已变化，请撤销后重新授权。" :
    !r.enabled ? "" : r.pausedForBudget ? "本月额度不足，未调用模型的任务将在下月额度恢复后继续。" :
    r.lastStatus==="uncertain" ? "上次整理结果未确认，请核对模型用量。" :
    r.lastStatus==="failed" ? (failures[r.error] || "上次整理未完成，请检查模型配置和额度。") : ""
  return {badge,model,progress:parts.join(" · "),issue,pending}
}

const failures:Record<string,string> = {
  changed:"资料或授权已变化，上次整理结果未采用。",
  oversize:"上次整理的资料超出单次处理范围。",
  unavailable:"上次整理时模型或授权不可用。",
  interrupted:"上次整理中断，请核对模型用量。",
}
