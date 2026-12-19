import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { FlaskConical, ListChecks, LockKeyhole, Plus, RefreshCw, Search, X } from 'lucide-react'
import type { Experience, StepDetails } from '../../../packages/protocol/index.ts'
import { unsafeSummary } from '../../../packages/protocol/experience-safety.ts'
import { Dialog, Empty, Loading, Rich, Status, Title } from './components'
import { StepEditor, Steps } from './practices'
import { request, RequestError, useStore, useResource, type Details, type Item } from './store'

type Method = Pick<Item, 'id' | 'title' | 'version'>
type Attempt = {
  id: string
  itemId: string
  revision: number
  usedVersion: number
  currentVersion: number | null
  title: string
  usedBody: string
  usedConditions: string
  status: 'planned' | 'in_progress' | 'recorded' | 'cancelled'
  outcome: Experience['outcome']
  conditions: string
  control: string
  expected: string
  steps: { action: string; observation: string }[]
  updatedAt: string
}
type Page = { attempts: Attempt[]; nextOffset: number | null }
type Editor = { attempt: Attempt; mode: 'record' | 'cancel' | 'delete' | 'feedback' | 'report' }

// Network retries of an unchanged draft reuse a key. Private ids and content
// never become part of a public key or URL.
function useWrite() {
  const { t } = useStore()
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const last = useRef({ signature: '', key: '' })
  async function save(path: string, body?: object) {
    if (busy) return
    const signature = JSON.stringify([path, body])
    if (last.current.signature !== signature) last.current = { signature, key: crypto.randomUUID() }
    setBusy(true)
    fail('')
    try {
      return await request<{ id: string }>(path, body, body ? 'POST' : 'DELETE', last.current.key)
    } catch (e) {
      const status = e instanceof RequestError ? e.status : 0
      fail(
        status === 409
          ? t(
              '尝试或原文已更新。请关闭窗口并刷新，核对后再操作。',
              'The attempt or source changed. Close, refresh and review before continuing.',
            )
          : status === 404
            ? t(
                '尝试或方法已不可用。请刷新列表。',
                'The attempt or method is unavailable. Refresh the list.',
              )
            : status === 422
              ? t(
                  '请移除密钥、个人路径和联系信息。',
                  'Remove credentials, personal paths and contact details.',
                )
              : status === 403
                ? t(
                    '请检查登录身份和个人保存设置。',
                    'Check your account and private saving preferences.',
                  )
                : t(
                    '操作未确认。请检查内容和网络，稍后再试。',
                    'Could not confirm. Check your input and connection, then retry.',
                  ),
      )
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, save }
}

export function StartAttemptButton({ item }: { item: Method }) {
  const { t, s } = useStore()
  const [selected, select] = useState<Method>()
  if (!s.user) return null
  if (s.experienceMode === 'off')
    return (
      <Link className="quiet" to="/experiences">
        {t('启用保存后记录尝试', 'Enable saving to track attempts')}
      </Link>
    )
  return (
    <>
      <button type="button" className="chip" onClick={() => select(item)}>
        <FlaskConical /> {t('我要试这条', 'Try this method')}
      </button>
      {selected && <AttemptEditor method={selected} close={() => select(undefined)} />}
    </>
  )
}

function AttemptEditor({
  method,
  attempt,
  close,
}: {
  method: Method
  attempt?: Attempt
  close: () => void
}) {
  const { t, name, load, s } = useStore()
  const nav = useNavigate()
  const { save, busy, error } = useWrite()
  const [conditions, setConditions] = useState(attempt?.conditions ?? '')
  const [expected, setExpected] = useState(attempt?.expected ?? '')
  const [control, setControl] = useState(attempt?.control ?? '')
  const blank = { action: '', observation: '' }
  const [steps, setSteps] = useState(attempt?.steps.length ? attempt.steps : [blank])
  const [outcome, setOutcome] = useState(attempt?.outcome ?? 'unverified')
  function update(index: number, data: Partial<typeof blank>) {
    setSteps(steps.map((step, i) => (i === index ? { ...step, ...data } : step)))
  }
  async function submit(progress: boolean) {
    const fields = {
      conditions,
      expected,
      control,
      steps: steps.filter((step) => step.action.trim()),
    }
    const result = attempt
      ? await save('/attempts/' + attempt.id + '/record', {
          ...fields,
          expectedRevision: attempt.revision,
          ...(progress ? { status: 'in_progress' } : { status: 'recorded', outcome }),
        })
      : await save('/attempts', { itemId: method.id, usedVersion: method.version, ...fields })
    if (!result) return
    close()
    if (!attempt) nav('/attempts')
    else await load()
  }
  const disabled =
    busy ||
    s.experienceMode === 'off' ||
    steps.some((step) => !step.action.trim() && step.observation.trim())
  return (
    <Dialog
      title={attempt ? t('记录结果', 'Record result') : t('开始一次尝试', 'Start an attempt')}
      onClose={() => !busy && close()}
    >
      <form
        className="stack-sm"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault()
          if (!disabled) void submit(false)
        }}
      >
        <strong>
          {method.title} · v{method.version}
        </strong>
        <small>
          <LockKeyhole size={14} />{' '}
          {t(
            '仅本人和获授权的客户端可读。记录不会公开或计入证据。',
            'Only you and authorized clients can read this. Recording an attempt adds no public evidence.',
          )}
        </small>
        <label>
          {t('我的条件', 'My conditions')}
          <input
            value={conditions}
            maxLength={500}
            onChange={(e) => setConditions(e.target.value)}
          />
        </label>
        <label>
          {t('预期结果', 'Expected result')}
          <input value={expected} maxLength={500} onChange={(e) => setExpected(e.target.value)} />
        </label>
        <label>
          {t('对照条件', 'Controls')}
          <input value={control} maxLength={500} onChange={(e) => setControl(e.target.value)} />
        </label>
        {steps.map((step, i) => (
          <div key={i} className="inset stack-sm">
            <div className="row between">
              <b>
                {t('步骤', 'Step')} {i + 1}
              </b>
              <button
                className="quiet"
                type="button"
                onClick={() => setSteps(steps.filter((_, j) => i !== j))}
              >
                <X /> {t('移除', 'Remove')}
              </button>
            </div>
            <label>
              {t('操作步骤', 'Steps')}
              <input
                value={step.action}
                maxLength={500}
                onChange={(e) => update(i, { action: e.target.value })}
              />
            </label>
            {attempt && (
              <label>
                {t('实际观察', 'Observation')}
                <input
                  value={step.observation}
                  maxLength={500}
                  onChange={(e) => update(i, { observation: e.target.value })}
                />
              </label>
            )}
          </div>
        ))}
        {steps.length < 8 && (
          <button type="button" className="text-link" onClick={() => setSteps([...steps, blank])}>
            <Plus /> {t('添加步骤', 'Add step')}
          </button>
        )}
        {attempt && (
          <label>
            {t('实测结果', 'Outcome')}
            <select
              aria-label={t('实测结果', 'Outcome')}
              value={outcome}
              onChange={(e) => setOutcome(e.target.value as Attempt['outcome'])}
            >
              {['unverified', 'success', 'partial', 'failure'].map((k) => (
                <option key={k} value={k}>
                  {name(k)}
                </option>
              ))}
            </select>
          </label>
        )}
        {error && (
          <p role="alert" className="caution">
            {error}
          </p>
        )}
        <div className="row wrap">
          {attempt && attempt.status !== 'recorded' && outcome === 'unverified' && (
            <button
              type="button"
              className="btn outline"
              disabled={disabled}
              onClick={() => submit(true)}
            >
              {t('仅存进度', 'Save progress')}
            </button>
          )}
          <button className="btn push" disabled={disabled}>
            {attempt ? t('保存结果', 'Save result') : t('保存尝试', 'Save attempt')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function CloseAttempt({
  attempt,
  remove,
  close,
}: {
  attempt: Attempt
  remove: boolean
  close: () => void
}) {
  const { load, t } = useStore()
  const { busy, error, save } = useWrite()
  const path = '/attempts/' + attempt.id
  return (
    <Dialog
      title={remove ? t('删除尝试？', 'Delete attempt?') : t('取消尝试？', 'Cancel attempt?')}
      onClose={() => !busy && close()}
    >
      <div className="stack">
        <strong>
          {attempt.title} · v{attempt.usedVersion}
        </strong>
        <p>
          {remove
            ? t(
                '无法恢复。此前的公开反馈与实践仍会保留。',
                'This cannot be undone. Published feedback and reports will remain.',
              )
            : t(
                '保留已存的私人记录，之后不能继续编辑。',
                'Keep the private record and stop further edits.',
              )}
        </p>
        {error && (
          <p role="alert" className="caution">
            {error}
          </p>
        )}
        <button
          className="btn"
          disabled={busy}
          onClick={async () => {
            const ok = remove
              ? await save(path)
              : await save(path + '/record', {
                  expectedRevision: attempt.revision,
                  status: 'cancelled',
                })
            if (ok) {
              close()
              await load()
            }
          }}
        >
          {remove ? t('确认删除', 'Delete permanently') : t('确认取消', 'Confirm cancellation')}
        </button>
      </div>
    </Dialog>
  )
}

export function Attempts() {
  const { s, t, date, load } = useStore()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState({ query: '', offset: 0 })
  const [page, setPage] = useState<Page>()
  const [error, fail] = useState('')
  const [editor, edit] = useState<Editor>()
  const [feedback, setFeedback] = useState<Record<string, string>>({})
  const close = () => edit(undefined)
  const paused = s.experienceMode === 'off'
  useEffect(() => {
    let live = true
    request<Page>('/attempts/search', filter)
      .then((result) => {
        if (live) {
          setPage(result)
          fail('')
        }
      })
      .catch((e) => {
        if (live) {
          setPage(undefined)
          fail(e.message)
        }
      })
    return () => {
      live = false
    }
  }, [s, filter])
  const status = {
    planned: t('待尝试', 'Planned'),
    in_progress: t('进行中', 'In progress'),
    recorded: t('已记录', 'Recorded'),
    cancelled: t('已取消', 'Cancelled'),
  }
  return (
    <div className="stack settings">
      <Title
        icon={ListChecks}
        action={
          <button className="quiet" onClick={load}>
            <RefreshCw /> {t('刷新', 'Refresh')}
          </button>
        }
      >
        {t('我的尝试', 'My attempts')}
      </Title>
      <small>
        <LockKeyhole size={14} />{' '}
        {t(
          '尝试只对你和获授权的客户端可见。在终端记录后刷新这里。公开反馈前可以逐项检查。',
          'Only you and authorized clients can see attempts. Refresh after updating in a terminal. Review before sharing.',
        )}
      </small>
      {paused && (
        <Link className="text-link" to="/experiences">
          {t('已停存。可查看、删除或恢复保存。', 'Saving paused. View, delete or resume saving.')}
        </Link>
      )}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault()
          setFilter({ query, offset: 0 })
        }}
      >
        <input
          type="search"
          id="library-query"
          maxLength={240}
          autoComplete="off"
          value={query}
          placeholder={t('搜索我的方法、步骤或条件', 'Search my methods, steps or conditions')}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="btn">
          <Search />
          {t('搜索', 'Search')}
        </button>
      </form>
      {!page ? (
        <Loading error={error} />
      ) : !page.attempts.length ? (
        <Empty title={t('没有找到尝试', 'No attempts found')}>
          <Link className="text-link" to="/knowledge">
            {t('选一个方法，点「我要试这条」', 'Choose a method and select “Try this method”')}
          </Link>
        </Empty>
      ) : (
        page.attempts.map((a) => (
          <article key={a.id} className="panel stack-sm" data-attempt-id={a.id}>
            <div className="row wrap">
              <span className="badge">{status[a.status]}</span>
              {a.status === 'recorded' && <Status value={a.outcome} />}
              <small className="push">{date(a.updatedAt)}</small>
            </div>
            {a.currentVersion ? (
              <>
                <h2>
                  <Link to={'/i/' + a.itemId}>{a.title} ↗</Link>
                </h2>
                <small className={a.currentVersion !== a.usedVersion ? 'caution' : ''}>
                  {t('试用版本', 'Tried version')} v{a.usedVersion} · {t('当前', 'Current')} v
                  {a.currentVersion}
                </small>
                <details>
                  <summary>{t('查看所选版本', 'View selected version')}</summary>
                  <Rich body={a.usedBody} />
                  <p>{a.usedConditions}</p>
                </details>
                {a.currentVersion !== a.usedVersion && (
                  <Link className="text-link" to={'/i/' + a.itemId}>
                    {t(
                      '查看当前方法，另开一次尝试',
                      'Open the current method to start a new attempt',
                    )}{' '}
                    ↗
                  </Link>
                )}
              </>
            ) : (
              <h2>{t('原方法已不可用', 'Method no longer available')}</h2>
            )}
            {a.conditions && (
              <p>
                {t('我的条件', 'My conditions')} · {a.conditions}
              </p>
            )}
            {a.expected && (
              <p>
                {t('预期结果', 'Expected result')} · {a.expected}
              </p>
            )}
            {a.control && (
              <p>
                {t('对照条件', 'Controls')} · {a.control}
              </p>
            )}
            <Steps details={{ steps: a.steps }} />
            <details>
              <summary>{t('在终端继续', 'Continue in a terminal')}</summary>
              <small>
                {t('尝试编号', 'Attempt ID')} · <code>{a.id}</code>
                <br />
                {t(
                  '为完整 MCP 启用 --attempts 并授予尝试权限。请 Agent 用该编号查找本次记录，确认操作与观察。不要在公开反馈中附上编号。',
                  'Enable --attempts on the full MCP bridge and grant attempt permissions. Ask your agent to find this ID and confirm the steps and observations. Keep the ID private.',
                )}
              </small>
            </details>
            <div className="row wrap">
              {!paused && a.status !== 'cancelled' && (
                <button className="chip" onClick={() => edit({ mode: 'record', attempt: a })}>
                  {t('记录结果', 'Record result')}
                </button>
              )}
              {!paused && (a.status === 'planned' || a.status === 'in_progress') && (
                <button className="quiet" onClick={() => edit({ mode: 'cancel', attempt: a })}>
                  {t('取消尝试', 'Cancel attempt')}
                </button>
              )}
              {a.status === 'recorded' &&
                a.outcome !== 'unverified' &&
                a.currentVersion != null && (
                  <>
                    {!feedback[a.id + ':' + a.outcome] && (
                      <button
                        className="text-link"
                        onClick={() => edit({ mode: 'feedback', attempt: a })}
                      >
                        {t('分享反馈', 'Share feedback')}
                      </button>
                    )}
                    <button
                      className="text-link"
                      onClick={() => edit({ mode: 'report', attempt: a })}
                    >
                      {t('补充详细实践', 'Add report')}
                    </button>
                  </>
                )}
              <button className="quiet push" onClick={() => edit({ mode: 'delete', attempt: a })}>
                {t('删除', 'Delete')}
              </button>
            </div>
          </article>
        ))
      )}
      <div className="row">
        {filter.offset > 0 && (
          <button
            className="chip"
            onClick={() => setFilter({ ...filter, offset: filter.offset - 20 })}
          >
            {t('上一页', 'Previous')}
          </button>
        )}
        {page?.nextOffset != null && (
          <button
            className="chip push"
            onClick={() => setFilter({ ...filter, offset: page.nextOffset! })}
          >
            {t('下一页', 'Next')}
          </button>
        )}
      </div>
      {editor &&
        (editor.mode === 'record' ? (
          <AttemptEditor
            attempt={editor.attempt}
            close={close}
            method={{
              id: editor.attempt.itemId,
              title: editor.attempt.title,
              version: editor.attempt.usedVersion,
            }}
          />
        ) : editor.mode === 'delete' || editor.mode === 'cancel' ? (
          <CloseAttempt attempt={editor.attempt} remove={editor.mode === 'delete'} close={close} />
        ) : (
          <ShareAttempt
            attempt={editor.attempt}
            report={editor.mode === 'report'}
            close={close}
            previous={feedback[editor.attempt.id + ':' + editor.attempt.outcome]}
            remember={(id) =>
              setFeedback({ ...feedback, [editor.attempt.id + ':' + editor.attempt.outcome]: id })
            }
          />
        ))}
    </div>
  )
}

function ShareAttempt({
  attempt: a,
  report,
  previous,
  remember,
  close,
}: {
  attempt: Attempt
  report: boolean
  previous?: string
  remember: (id: string) => void
  close: () => void
}) {
  const { s, t, date, board, load, notice } = useStore()
  const { data, error } = useResource<Details>('/items/' + a.itemId)
  const write = useWrite()
  const nav = useNavigate()
  const [title, setTitle] = useState(a.title.slice(0, 140))
  const [conditions, setConditions] = useState('')
  const [summary, setSummary] = useState('')
  const [details, setDetails] = useState<StepDetails>({})
  const [evidenceId, setEvidenceId] = useState(previous)
  const [review, setReview] = useState<number>()
  const [checking, check] = useState(false)
  const [alert, warn] = useState('')
  const busy = checking || write.busy
  const heading = report ? t('补充详细实践', 'Add report') : t('分享反馈', 'Share feedback')
  if (!data)
    return (
      <Dialog title={heading} onClose={close}>
        <Loading error={error} />
      </Dialog>
    )
  const { item, evidence } = data
  const compatible = evidence.filter(
    (e) => e.author === s.user?.id && e.usedVersion === a.usedVersion && e.outcome === a.outcome,
  )
  const related = compatible.find((e) => e.id === evidenceId)
  const entry = { title, conditions, summary, details, outcome: a.outcome }
  const sensitive = unsafeSummary(entry)
  const changed = review != null && review !== item.version
  const invalid =
    busy ||
    changed ||
    sensitive ||
    !summary.trim() ||
    (report &&
      (!title.trim() ||
        (!!evidenceId && !related) ||
        (compatible.length > 0 && evidenceId == null)))
  async function publish() {
    if (invalid || !review) return
    check(true)
    try {
      const latest = await request<Page>('/attempts/search', { id: a.id })
      if (latest.attempts[0]?.revision !== a.revision) {
        warn(
          t(
            '这次尝试已变更，请关闭窗口并刷新后重新核对。',
            'Attempt changed. Close, refresh and review again.',
          ),
        )
        return
      }
      // Build a new public payload. The private attempt id, steps, expected
      // result, control and conditions remain in the private editor.
      const version = { itemId: item.id, usedVersion: a.usedVersion, expectedVersion: review }
      const result = report
        ? await write.save('/practices', {
            confirmed: true,
            itemIds: [item.id],
            boards: item.boards,
            entry,
            versions: [{ ...version, evidenceId: related?.id }],
          })
        : await write.save('/outcomes', {
            ...version,
            confirmed: true,
            outcome: a.outcome,
            body: summary,
          })
      if (!result) return
      if (report) {
        notice(t('已公开实践。', 'Report published.'))
        nav('/p/' + result.id)
      } else {
        const id = result.id ?? compatible.find((e) => e.body === summary.trim())?.id
        if (id) remember(id)
        notice(t('已公开反馈，可补充详细实践。', 'Feedback shared. You can add a detailed report.'))
      }
      close()
      await load()
    } catch {
      warn(
        t('无法核对这次尝试，请刷新后重试。', 'Unable to verify this attempt. Refresh and retry.'),
      )
    } finally {
      check(false)
    }
  }
  return (
    <Dialog title={heading} onClose={() => !busy && close()}>
      <div className="stack-sm">
        <div className="inset stack-sm">
          <div className="row wrap">
            <strong>{s.user?.name}</strong>
            <Status value={a.outcome} />
            <small>
              {t('试用版本', 'Tried version')} v{a.usedVersion} · {t('当前', 'Current')} v
              {item.version}
            </small>
          </div>
          <strong>{a.title}</strong>
          {item.version !== a.usedVersion && (
            <div className="caution">
              {t(
                '原文已修订。结果只对应所选的旧版。',
                'The method changed. This outcome applies to the earlier version only.',
              )}
              <details>
                <summary>{t('对照版本', 'Compare versions')}</summary>
                <p>
                  v{a.usedVersion} · {a.usedBody} {a.usedConditions}
                </p>
                <p>
                  v{item.version} · {item.title} · {item.body} {item.conditions}
                </p>
              </details>
            </div>
          )}
          <small>{item.boards.map(board).join(' · ')}</small>
        </div>
        {review != null ? (
          <>
            <strong>{t('将公开以下内容', 'Public preview')}</strong>
            {report && <h3>{title}</h3>}
            {report && conditions && (
              <p>
                {t('公开条件', 'Public conditions')} · {conditions}
              </p>
            )}
            <p className="library-text">{summary}</p>
            {report && <Steps details={details} />}
            {report && related && (
              <p>
                {t('关联已有反馈', 'Linked feedback')} · {related.body}
              </p>
            )}
            <small>
              {t(
                '仅公开上述信息。不会发送私人尝试编号、原始笔记或其他私密字段。',
                'Only the fields above will be public. Private IDs and notes stay private.',
              )}
            </small>
            {changed && (
              <p role="alert">
                {t('原文版本变了，请返回重新检查。', 'Source changed. Go back and review again.')}
              </p>
            )}
            {(alert || write.error) && (
              <p className="caution" role="alert">
                {alert || write.error}
              </p>
            )}
            <div className="row wrap">
              <button className="quiet" disabled={busy} onClick={() => setReview(undefined)}>
                {t('返回修改', 'Back to edit')}
              </button>
              <button className="btn push" disabled={invalid} onClick={publish}>
                {report
                  ? t('确认公开实践', 'Publish report')
                  : t('确认公开反馈', 'Publish feedback')}
              </button>
            </div>
          </>
        ) : (
          <form
            className="stack-sm"
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault()
              if (!invalid) setReview(item.version)
            }}
          >
            <small>
              {t(
                '请只写愿意公开的内容。你的私人条件和步骤不会自动填入。',
                'Write only what you want to publish. Private conditions and steps are omitted.',
              )}
            </small>
            {report && (
              <>
                {compatible.length > 0 && (
                  <label>
                    {t('关联同一次实测的简短反馈', 'Link feedback from this same attempt')}
                    <select
                      value={evidenceId ?? 'choose'}
                      onChange={(e) => setEvidenceId(e.target.value)}
                    >
                      <option value="choose" disabled>
                        {t(
                          '请选择是否属于同一次实测',
                          'Choose whether these refer to the same attempt',
                        )}
                      </option>
                      <option value="">{t('另一次实测', 'Separate attempt')}</option>
                      {compatible.map((e) => (
                        <option key={e.id} value={e.id}>
                          {date(e.createdAt)} · {e.body.slice(0, 90)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label>
                  {t('实践标题', 'Report title')}
                  <input
                    required
                    maxLength={140}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
                <label>
                  {t('公开条件', 'Public conditions')}
                  <input
                    maxLength={500}
                    value={conditions}
                    onChange={(e) => setConditions(e.target.value)}
                  />
                </label>
              </>
            )}
            <label>
              {report ? t('实践摘要', 'Report summary') : t('公开说明', 'Public note')}
              <textarea
                required
                maxLength={2000}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
              />
            </label>
            {report && <StepEditor value={details} set={setDetails} review={false} />}
            {sensitive && (
              <p className="caution">
                {t(
                  '请移除密钥、个人路径和联系信息。',
                  'Remove credentials, personal paths and contact details.',
                )}
              </p>
            )}
            <button className="btn" disabled={invalid}>
              {report ? t('预览实践', 'Preview report') : t('预览反馈', 'Preview feedback')}
            </button>
          </form>
        )}
        {report && (
          <small>
            {related
              ? t('简短反馈和详细实践只计一次。', 'Feedback and report count as a single attempt.')
              : t(
                  '未关联简短反馈，将作为一条单独的记录。',
                  'No feedback linked. This counts as a separate record.',
                )}{' '}
            {t('实测记录', 'Records')} · {item.reports.total} →{' '}
            {item.reports.total + (related ? 0 : 1)}
          </small>
        )}
      </div>
    </Dialog>
  )
}
