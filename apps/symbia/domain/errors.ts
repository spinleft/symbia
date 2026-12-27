const errors:Record<number,string> = {
  400:'请检查填写的内容。',401:'登录已失效，请重新登录后再试。',403:'当前账号没有操作权限，请核对账号和授权范围。',404:'内容不存在或已撤回。',
  409:'内容已更新，请刷新后重试。',412:'这条经验已在其他窗口修改。',413:'图片或正文过大。',429:'操作过于频繁，请稍后重试。'
}

export const answerHints = {
  budget:'社区 AI 解答额度不足，请等待额度重置或联系站点管理员。',
  rate:'社区 AI 解答请求过于频繁，请稍后重试。',
  disabled:'此站点未开启社区 AI 解答。'
}

// Never display provider messages, response bodies or URLs in the UI.
export async function requestError(response:Response) {
  const status=response.status
  let detail=''
  if ([403,409,429,503].includes(status)) {
    try {detail=(await response.json())?.error} catch { /* proxy or empty response */ }
  }
  let message=errors[status] || '暂时无法完成操作，请稍后重试。'
  let reason=status===429?'rate':status===401||status===403?'authorization':'unavailable'
  if (status===429 && detail==='Public answer budget exhausted') {
    reason='budget'
    message=answerHints.budget
  } else if (status===503 && detail==='Public answers disabled') {
    reason='disabled'
    message=answerHints.disabled
  } else if (status===429 && detail==='Review budget exhausted') {
    message='社区审核额度不足，请等待额度重置或联系站点管理员。'
  } else if (status===429 && detail==='Too many active grants') {
    message='有效授权数量已达上限，请撤销不用的授权后重试。'
  } else if (status===409 && detail==='Draft box full') {
    reason='draft-full'
    message='草稿箱已满，请先删除不再需要的草稿。'
  } else if (status===409 && detail==='Personal connection budget exhausted') {
    message='个人模型本月剩余额度不足，请切换模型、调整配额或等待下月重置。'
  } else if (status===409 && detail==='Automation rule budget exhausted') {
    message='这条自动化规则本月剩余额度不足，请核对规则配额或等待下月重置。'
  } else if (status===409 && detail==='Personal budget changed. Refresh and try again.') {
    message='模型配额已变化，请刷新后重新核对设置。'
  } else if (status===409 && detail==='Private experience changed') {
    reason='privacy'
    message='引用的个人经验已修改或删除，请开始新对话。'
  } else if (status===409 && detail==='Privacy settings changed') {
    reason='privacy'
    message='隐私设置已在其他页面更改，请核对当前设置后重试。'
  } else if (status===409 && ['Personal connection changed','Personal connection unavailable',
      'Personal connection changed. Refresh and try again.','Personal model disconnected',
      'Personal model unavailable. Check your connection in settings.'].includes(detail)) {
    reason='privacy'
    message='个人模型连接已变更或停用，请在「模型与助手」中核对连接和授权。'
  } else if (status===409 && detail==='Set a monthly budget covering at least one model request') {
    message='请先设置月度配额，至少需要足够一次调用的预留额度。'
  } else if (status===403 && ['Experience saving disabled','Private saving disabled'].includes(detail)) {
    reason='privacy'
    message='当前已停用经验保存，请先在设置中开启。'
  } else if (status===403 && detail==='Personal automation disabled') {
    message='此站点未开启个人自动化，请联系站点管理员。'
  }
  return Object.assign(new Error(message),{status,reason})
}
