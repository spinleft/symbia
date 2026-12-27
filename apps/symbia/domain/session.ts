// Only a view and its public anchor or working-copy revision may survive
// sign-in. Never carry an API URL, a callback parameter or an editor command.
export function returnPath(raw:string|null|undefined) {
  if (!raw || raw.length>900 || /[\s\\#\x00-\x1f]/.test(raw)) return '/'
  const [path,query,...extra]=raw.split('?')
  if (extra.length || !/^\/(?:read|me|u|settings|people|new|edit|draft|connect|browse|tasks|notifications|ask|about|privacy|admin|search)(?:\/[^/]+)?$/.test(path)) return '/'
  const [,section,encoded='']=path.split('/')
  try {
    const arg=decodeURIComponent(encoded)
    if (section==='draft') {
      if (!/^(?:draft|proposal)\/[A-Za-z0-9_-]{1,160}\/[1-9]\d*$/.test(arg)) return '/'
    } else if (/[\s/\\?#%\x00-\x1f]/.test(arg) || arg==='.' || arg==='..') return '/'
    if (['read','edit','u'].includes(section) && !arg) return '/'
  } catch { return '/' }
  if (!query) return path
  const allowed=section==='read' ? ['comments','commentId','questionId','answerId','practiceId'] :
    ['new','edit','draft'].includes(section) ? ['revision'] : []
  const params=new URLSearchParams(query)
  const clean=new URLSearchParams()
  for (const k of allowed) {
    const value=params.get(k)
    if (value && /^[A-Za-z0-9_-]{1,160}$/.test(value)) clean.set(k,value)
  }
  return clean.toString()?path+'?'+clean.toString():path
}

export function destination(path:string) {
  if (/^\/(login|onboarding)(?:\?|$)/.test(path)) return returnPath(new URLSearchParams(path.split('?')[1] || '').get('next'))
  return returnPath(path)
}

export function withDestination(screen:'/login'|'/onboarding',target:string) {
  const next=returnPath(target)
  return next==='/' ? screen : screen+'?next='+encodeURIComponent(next)
}

export function authMessage(code:string|null) {
  if (code==null) return ''
  switch(code) {
    case 'access_denied': case 'denied': return '已取消或拒绝授权。可重新登录，或返回社区继续浏览。'
    case 'invalid_state': return '登录请求已过期、已使用或与当前浏览器不匹配。请在本页重新发起登录。'
    case 'invalid_callback': return '授权回调不完整，请重新发起授权。'
    case 'exchange_failed': return '未能向服务商验证授权，请稍后重试。'
    case 'unavailable': return '当前站点暂时无法完成授权，请联系站点管理员。'
    case 'login_required': return '登录已失效，请重新登录后再授权。'
    default: return '授权未完成，请重试。'
  }
}
