import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronRight, LockKeyhole } from 'lucide-react'
import type { DraftReview } from '../../../packages/protocol/automation.ts'
import { unsafeSummary } from '../../../packages/protocol/experience-safety.ts'
import { Dialog } from './components'
import { useStore } from './store'
import {
  SafetyWarning,
  SourceText,
  useAutomationLabels,
  type Draft,
  type Job,
  type Project,
  type Rule,
} from './automation-editors'
import { billingLabel, formatUsage } from './usage'

// Show the changed range even when the user removed only one private detail.
// Iterate code points so the highlight never splits a surrogate pair.
function Changes({ before, after }: { before: string; after: string }) {
  const a = [...before],
    b = [...after]
  let start = 0,
    end = 0
  while (start < a.length && a[start] === b[start]) start++
  while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end++
  const removed = a.slice(start, a.length - end).join(''),
    inserted = b.slice(start, b.length - end).join('')
  return (
    <p className="library-text automation-changes">
      {a.slice(0, start).join('')}
      {removed && <del>{removed}</del>}
      {inserted && <ins>{inserted}</ins>}
      {a.slice(a.length - end).join('')}
    </p>
  )
}

export function ReviewDraft({
  draft,
  job,
  project,
  rule,
  writable,
  close,
}: {
  draft: Draft
  job: Job
  project: Project
  rule: Rule
  writable: boolean
  close: () => void
}) {
  const { t, s, send, board, notice } = useStore()
  const { trigger, action } = useAutomationLabels()
  const nav = useNavigate()
  const [title, setTitle] = useState(draft.title)
  const [body, setBody] = useState(draft.body)
  const [boardId, setBoard] = useState('')
  const [preview, show] = useState(false)
  const [busy, setBusy] = useState(false)
  const post = draft.action === 'post'
  const unit = job.unit ?? rule.unit
  const canEdit = writable && draft.status === 'pending'
  const changed = title !== draft.title || body !== draft.body
  const unsafe = unsafeSummary({ title, summary: body })
  const valid = !!title.trim() && !!body.trim() && !unsafe
  const canApprove =
    valid && !changed && canEdit && (!post || s.boards.some((b) => b.id === boardId))
  const sources = project.sources.filter((src) => job.sourceIds.includes(src.id))
  async function apply(input: DraftReview) {
    if (busy || !canEdit || (input.action === 'approve' && (!preview || !canApprove))) return
    setBusy(true)
    const result = await send<{ itemId?: string; duplicate?: boolean }>(
      '/drafts/' + draft.id + '/review',
      input,
    )
    setBusy(false)
    show(false)
    if (!result) return
    if (input.action === 'edit') {
      notice(t('已保存新版本，请核对修改。', 'Revision saved. Review your changes.'))
      return
    }
    close()
    if (result.itemId) nav('/i/' + result.itemId)
    else
      notice(
        result.duplicate
          ? t('经验库已有相同记录。', 'Already in your library.')
          : t(
              '已存入个人经验库，原记录保留。',
              'Saved to your library. Original entries are unchanged.',
            ),
      )
  }
  return (
    <Dialog
      title={
        preview
          ? post
            ? t('预览公开帖子', 'Preview public post')
            : t('预览私密经验', 'Preview private entry')
          : t('审核草稿', 'Review draft')
      }
      onClose={() => !busy && close()}
    >
      {preview ? (
        <div className="stack">
          <p>
            {s.user?.name} ·{' '}
            {post ? board(boardId) : t('个人经验库 · 待验证', 'My experiences · Unverified')} · v
            {draft.revision}
          </p>
          <div className="inset stack-sm">
            <h3>{draft.title}</h3>
            <p className="library-text">{draft.body}</p>
          </div>
          <p>
            {post
              ? t(
                  '所有人均可看到以上标题和正文。请确认已移除私人信息。',
                  'Everyone can see this title and text. Check that you have removed private details.',
                )
              : t(
                  '将新增一条待验证的私密经验，保留原始记录。',
                  'Save a new unverified private entry and keep the original records.',
                )}
          </p>
          <div className="row wrap">
            <button className="quiet" disabled={busy} onClick={() => show(false)}>
              {t('返回修改', 'Go back')}
            </button>
            <button
              className="btn push"
              disabled={busy || !canApprove}
              onClick={() =>
                apply({
                  action: 'approve',
                  revision: draft.revision,
                  confirmed: true,
                  ...(post && { boardId }),
                })
              }
            >
              {post
                ? t('确认公开发布', 'Confirm public post')
                : t('确认私密保存', 'Save privately')}
            </button>
          </div>
        </div>
      ) : (
        <div className="stack-sm">
          <small className="row wrap">
            <LockKeyhole size={15} /> {project.name} · {action[draft.action]} · v{draft.revision}
          </small>
          <small>
            {trigger[job.trigger]} · {rule.model}
            {job.amount != null && (
              <>
                {' '}
                · {billingLabel(job.billing, unit, t)} {formatUsage(job.amount, unit, t)}
              </>
            )}
          </small>
          <details>
            <summary className="row">
              <ChevronRight size={16} />
              {t('对照项目资料', 'Compare project material')} · {sources.length}
            </summary>
            <div className="stack-sm">
              {sources.map((source) => (
                <SourceText source={source} key={source.id} />
              ))}
            </div>
            <small>
              {t(
                '显示当前资料。来源发生变化时，请重新生成草稿。',
                'These are current sources. Generate a new draft if they have changed.',
              )}
            </small>
          </details>
          <fieldset className="stack-sm" disabled={busy || !canEdit}>
            <label>
              {t('草稿标题', 'Draft title')}
              <input
                autoComplete="off"
                value={title}
                maxLength={post ? 180 : 140}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <label>
              {t('草稿正文', 'Draft text')}
              <textarea
                autoComplete="off"
                value={body}
                rows={6}
                maxLength={post ? 12000 : 2000}
                onChange={(e) => setBody(e.target.value)}
              />
            </label>
          </fieldset>
          {(title !== draft.originalTitle || body !== draft.originalBody) && (
            <div className="inset stack-sm">
              <strong>{t('与原稿的差异', 'Changes from original')}</strong>
              {title !== draft.originalTitle && (
                <Changes before={draft.originalTitle} after={title} />
              )}
              {body !== draft.originalBody && <Changes before={draft.originalBody} after={body} />}
            </div>
          )}
          {canEdit && (
            <>
              {unsafe && <SafetyWarning />}
              {changed ? (
                <div className="row wrap">
                  <small>{t('保存新版本后再预览。', 'Save your edits before previewing.')}</small>
                  <button
                    className="btn push"
                    disabled={busy || !valid}
                    onClick={() => apply({ action: 'edit', revision: draft.revision, title, body })}
                  >
                    {t('保存修改', 'Save changes')}
                  </button>
                </div>
              ) : (
                <>
                  {post && (
                    <label>
                      {t('发布版块', 'Destination board')}
                      <select value={boardId} onChange={(e) => setBoard(e.target.value)}>
                        <option value="">{t('请选择版块', 'Select a board')}</option>
                        {s.boards.map((b) => (
                          <option key={b.id} value={b.id}>
                            {board(b.id)}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <button
                    className="btn push"
                    disabled={busy || !canApprove}
                    onClick={() => show(true)}
                  >
                    {post
                      ? t('预览公开帖子', 'Preview public post')
                      : t('预览私密经验', 'Preview private entry')}
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}
    </Dialog>
  )
}
