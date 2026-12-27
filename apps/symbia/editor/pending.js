// The NSH review screen owns approval. This WebView can only propose an edit
// to one saved revision, keeping private metadata out of the public payload.
function revision(row,edit) {
  const change = {action:'edit',revision:row.revision}
  if (!row.article && edit.images?.length) throw new Error('此类草稿仅支持文字。')
  if (row.article && (row.images?.length || edit.images?.length))
    change.images = edit.images ?? row.images.map(({id,caption}) => ({id,caption}))
  const {title,body} = edit
  if (row.practice || (!row.proposal && !row.article)) {
    if (title.length > 140 || body.length > 2000) throw new Error('经验标题最多 140 字，正文最多 2000 字。')
  }
  if (!row.proposal) {
    if (row.article && (edit.links || row.links?.length)) change.links = edit.links ?? row.links
    return {...change,title,body}
  }
  const payload = {...row.publicPayload}
  if (row.article && edit.links) payload.links = edit.links
  if (row.article || row.practice) payload.title = title
  if (row.practice) payload.summary = body
  else payload.body = body
  return {...change,publicPayload:payload}
}

export async function pendingDraft(ctx,key) {
  const match = /^(proposal|draft)\/([A-Za-z0-9_-]{1,160})\/([1-9]\d*)$/.exec(key)
  if (!match) throw new Error('无效的草稿地址。')
  const [,kind,id,version] = match
  const proposal = kind === 'proposal'
  const {proposals,drafts} = await ctx.get(proposal ? 'proposals' : 'automations')
  ctx.signal.throwIfAborted()
  const source = (proposal ? proposals : drafts).find(p => p.id === id && String(p.revision) === version &&
    (p.status === 'pending' || (proposal && !p.status)))
  if (!source) throw new Error('这份草稿已更新或已处理，请返回待确认列表。')
  const payload = proposal ? source.publicPayload : source
  const action = proposal ? source.target.action : source.action
  const article = action === (proposal ? 'article' : 'post')
  const path = (proposal ? 'proposals/' : 'drafts/') + id + '/review'
  const row = {...source,proposal,article,practice:action === 'practice'}
  ctx.saveEdit = edit => ctx.write(path,revision(row,edit))
  return {
    key,kind:'pending',article,fixedTitle:action === 'answer' || action === 'feedback',
    title:payload.title || source.targetTitle || (action === 'answer' ? '回答草稿' : '反馈草稿'),
    body:payload.body || payload.summary || '',links:payload.links,
    images:(source.images || []).map(image=>({...image,private:true})),
  }
}
