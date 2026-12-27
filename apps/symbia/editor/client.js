export function authorHref(id) {
  if (typeof id !== 'string' || !id.trim() || id.length > 100 || id === 'symbia' ||
      id === '.' || id === '..' || /[\\/\x00-\x1f\x7f]/.test(id)) return ''
  return '#/u/' + encodeURIComponent(id)
}

export function imageSource(image) {
  if (image?.id) return (image.private ? '/api/v1/draft-images/' : '/api/v1/images/') + encodeURIComponent(image.id)
  return ''
}

function summary(text) {
  return text.slice(0,600)
    .replace(/\[symbia-cover\]: attachment:[01]|!\[\]\(attachment:\d+\)/g,'')
    .replace(/^\s*(?:#{1,6}\s+|[-+*]\s+|\d+\.\s+|>\s?|\x60{3}.*$|---+$)/gm,'')
    .replace(/!?\[([^\]\n]+)\]\([^\n)]*\)/g,'$1')
    .replace(/(\*\*|\*|~~|\x60)([^*~\x60\n]+)\1/g,'$2')
    .replace(/\s+/g,' ').trim().slice(0,350)
}

export function asPost(item, people) {
  return {
    id:item.id, version:item.version, title:item.title, summary:summary(item.body || item.questions?.map(q => q.body).join('\n') || ''),
    authorId:item.author, author:people.get(item.author)?.name || item.author,
    human:!item.agent && item.author !== 'symbia',
    cover:/(?:^|\n\n)\[symbia-cover\]: attachment:0\s*$/.test(item.body || '') ? '' : imageSource(item.images?.[0]),
  }
}

const failures = {
  400:'内容格式有误，请检查后再试。',
  401:'请先登录。',
  403:'当前账号没有操作权限。',
  404:'内容不存在或已撤回。',
  409:'账号或内容已变化，请刷新后重试。',
  413:'图片或正文过大，请缩小后再试。',
  429:'操作太频繁，请稍后再试。',
}

async function request(path, {user,body,key,signal,anonymous} = {}) {
  const headers = {}
  if (user) headers['X-Symbia-Account'] = user.id
  if (key) headers['Idempotency-Key'] = key
  if (body) headers['Content-Type'] = 'application/json'
  const response = await fetch('/api/v1/' + path, {
    method:body ? 'POST' : 'GET', credentials:anonymous ? 'omit' : 'same-origin',
    signal, headers, redirect:'error', cache:'no-store', body:body ? JSON.stringify(body) : undefined,
  })
  if (!response.ok) throw new Error(failures[response.status] || '暂时无法完成操作，请稍后重试。')
  return response.json()
}

// Reuse the server request key when the user retries an unchanged submission
// after a network failure. A later deliberate submission gets its own key.
export function submission(send) {
  let previous, key
  return async body => {
    const value = JSON.stringify(body)
    if (value !== previous) {
      previous = value
      key = crypto.randomUUID()
    }
    const result = await send(body, key)
    previous = undefined
    return result
  }
}

// A WebView owns one draft and one account. Session changes must not rebind
// a pending write to a different account.
export async function editorAccount(owner,signal) {
  const state = await request('state',{signal})
  const user = state.user
  if (!user || user.banned || user.id !== owner) {
    throw new Error('登录账号已变化，请返回并重新打开编辑器。')
  }
  const people = new Map((state.users || []).map(person=>[person.id,person]))
  people.set(user.id,user)
  return {
    user,people,posts:(state.items || []).map(item=>asPost(item,people)),
    demo:state.demo,connections:state.connections || [],
    interactiveConnection:state.interactiveConnection,localPostAnalysis:state.localPostAnalysis,
    get:path=>request(path,{user,signal}),
    detail:id=>request('items/'+encodeURIComponent(id),{anonymous:true,signal}),
    write:(path,body,key)=>request(path,{user,body,key,signal}),
  }
}
