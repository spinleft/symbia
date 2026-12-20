import type { DB } from '../../packages/database/index.ts'
import { check, create } from '../../packages/domain/index.ts'
import type { DraftReview } from '../../packages/protocol/automation.ts'
import { unsafeSummary } from '../../packages/protocol/experience-safety.ts'
import { experience, item } from '../../packages/protocol/index.ts'
import type { Member } from './actions.ts'
import { verifyDraftSources } from './automation-data.ts'
import { saveExperience } from './experiences.ts'

// The caller locks the owner in this transaction. Keep the draft locked through
// delivery so two reviews can never publish or save the same revision twice.
export async function reviewDraft(t: DB, m: Member, id: string, input: DraftReview) {
  check(m.scopes === null && !m.user.banned, 403, 'Browser session required')
  const owner = m.user.id
  const draft = await t.one(
    `SELECT job_id,action,title,body,revision,status FROM automation_drafts
     WHERE owner=$1 AND id=$2 FOR UPDATE`,
    [owner, id],
  )
  check(draft, 404, 'Draft unavailable')
  const { revision } = input
  check(
    draft.status === 'pending' && draft.revision === revision,
    409,
    'Draft changed. Refresh before reviewing.',
  )
  if (input.action === 'ignore') {
    await t.rows("UPDATE automation_drafts SET status='ignored' WHERE owner=$1 AND id=$2", [
      owner,
      id,
    ])
    return { id, revision, status: 'ignored' }
  }

  await verifyDraftSources(t, owner, draft.job_id)
  const { title, body } = input.action === 'edit' ? input : draft
  check(
    !unsafeSummary({ title, summary: body }),
    422,
    'Remove credentials, personal paths and contact details',
  )
  let note
  if (draft.action !== 'post') {
    const parsed = experience.safeParse({ title, summary: body, outcome: 'unverified' })
    check(parsed.success, 400, 'Invalid experience draft')
    note = parsed.data
  }
  if (input.action === 'edit') {
    await t.rows(
      `UPDATE automation_drafts SET title=$3,body=$4,revision=revision+1
       WHERE owner=$1 AND id=$2`,
      [owner, id, title, body],
    )
    return { id, revision: revision + 1, status: 'pending' }
  }

  check(input.action === 'approve' && input.confirmed === true, 400, 'Confirm the reviewed draft')
  let result: { itemId?: string; duplicate?: boolean }
  if (note) {
    check(input.boardId === undefined, 400, 'Private drafts cannot be published')
    const { duplicate } = await saveExperience(t, owner, note, 'manual')
    result = { duplicate }
  } else {
    // Copy only the reviewed fields. No private IDs, original text, model
    // metadata or implicit permission for public analysis cross this boundary.
    const post = item.safeParse({
      type: 'post',
      title,
      body,
      boards: [input.boardId],
      analyze: false,
    })
    check(post.success, 400, 'Review the post and select a board')
    const published = await create(t, owner, post.data)
    result = { itemId: published.id }
  }
  await t.rows(
    `UPDATE automation_drafts SET status='approved',item_id=$3 WHERE owner=$1 AND id=$2`,
    [owner, id, result.itemId ?? null],
  )
  return { id, revision, status: 'approved', ...result }
}
