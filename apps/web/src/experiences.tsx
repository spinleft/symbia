import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  LockKeyhole,
  NotebookPen,
  Pencil,
  Plus,
  Search,
  Share2,
  Trash2,
  Plug,
  ArrowRight,
} from 'lucide-react'
import type { Experience, ExperienceMode, StepDetails } from '../../../packages/protocol/index.ts'
import { unsafeSummary } from '../../../packages/protocol/experience-safety.ts'
import { BoardPicker, Dialog, Loading, Status, Title } from './components'
import { request, useStore, useResource, type Details, type Item } from './store'
import { Compose } from './composer'
import { StepEditor, Steps } from './practices'

type Entry = Experience & { id: string; createdAt: string; origin: 'manual' | 'agent' | 'mcp' }
type Page = { experiences: Entry[]; nextOffset: number | null }
type Editor =
  | { action: 'new'; seed?: Item }
  | { action: 'practice'; item: Item }
  | { action: 'edit' | 'share' | 'delete'; entry: Entry }

type Trial = { itemId: string; usedVersion: number; expectedVersion: number; evidenceId?: string }

function TrialLink({
  id,
  outcome,
  value,
  set,
}: {
  id: string
  outcome: Experience['outcome']
  value?: Trial
  set: (value?: Trial) => void
}) {
  const { t, s, date } = useStore()
  const { data, error } = useResource<Details>('/items/' + id)
  if (!data) return <Loading error={error} />
  const { item, evidence, revisions } = data
  const matches = evidence.filter(
    (e) => e.author === s.user?.id && e.usedVersion === value?.usedVersion && e.outcome === outcome,
  )
  const used = revisions.find((r) => r.version === value?.usedVersion)
  return (
    <div className="stack-sm">
      <label>
        {t('实际试用的版本', 'Version tried')} · {t('当前', 'Current')} v{item.version}
        <select
          value={value?.usedVersion ?? ''}
          onChange={(e) => {
            const usedVersion = Number(e.target.value)
            set(
              usedVersion ? { itemId: id, usedVersion, expectedVersion: item.version } : undefined,
            )
          }}
        >
          <option value="">{t('未知或只作引用', 'Unknown or reference only')}</option>
          {revisions
            .filter((r) => !['withdrawn', 'draft'].includes(r.status))
            .map((r) => (
              <option key={r.version} value={r.version}>
                v{r.version} · {r.reason}
              </option>
            ))}
        </select>
      </label>
      {used && used.version !== item.version && (
        <details>
          <summary>{t('比较试用版和当前版本', 'Compare the tried and current versions')}</summary>
          <p>
            v{used.version} · {used.body} {used.conditions}
          </p>
          <p>
            v{item.version} · {item.body} {item.conditions}
          </p>
        </details>
      )}
      {value && value.expectedVersion !== item.version && (
        <button
          type="button"
          className="chip"
          onClick={() => set({ ...value, expectedVersion: item.version })}
        >
          {t('已核对新版本，仍报告原试用版', 'Reviewed changes, keep earlier version')}
        </button>
      )}
      {value && matches.length > 0 && (
        <>
          <label>
            {t('关联同一次实测的简短反馈', 'Link feedback from the same attempt')}
            <select
              value={value.evidenceId ?? ''}
              onChange={(e) => set({ ...value, evidenceId: e.target.value || undefined })}
            >
              <option value="">{t('另一次实测', 'Separate attempt')}</option>
              {matches.map((e) => (
                <option key={e.id} value={e.id}>
                  {date(e.createdAt)} · {e.body.slice(0, 90)}
                </option>
              ))}
            </select>
          </label>
          <small>
            {t('记录数', 'Records')} · {item.reports.total} →{' '}
            {item.reports.total + (value.evidenceId ? 0 : 1)}
          </small>
        </>
      )}
    </div>
  )
}

export function ExperienceSettings() {
  const { s, t, send } = useStore()
  const [busy, setBusy] = useState(false)
  const modes: [ExperienceMode, string, string][] = [
    [
      'manual',
      t('手动保存', 'Manual'),
      t('仅在网页上手动记录。', 'Save entries yourself on the web.'),
    ],
    [
      'private',
      t('自动私密保存', 'Private auto-save'),
      t(
        '允许个人 Agent 和授权客户端将经验摘要存入本站。',
        'Allow My Agent and authorized clients to save summaries on this site.',
      ),
    ],
    [
      'off',
      t('不保留新经验', 'No new entries'),
      t(
        '停止保存新记录并暂停个人自动化。已有经验仍可查看或删除。恢复保存后，需要手动恢复规则。',
        'Stop new saves and pause personal automations. You can still read or delete older entries. Resume rules manually after turning saving back on.',
      ),
    ],
  ]
  return (
    <section className="panel stack" id="experience-mode">
      <h2>
        <LockKeyhole />
        {t('经验保存方式', 'Experience privacy')}
      </h2>
      <fieldset
        className="stack-sm"
        disabled={busy}
        aria-label={t('经验保存方式', 'Experience privacy')}
      >
        {modes.map(([mode, label, hint]) => (
          <label key={mode} className="library-mode">
            <input
              type="radio"
              name="experience-mode"
              checked={s.experienceMode === mode}
              onChange={async () => {
                setBusy(true)
                await send('/experiences/mode', { mode })
                setBusy(false)
              }}
            />
            <span>
              {label}
              <small>{hint}</small>
            </span>
          </label>
        ))}
      </fieldset>
      <small>
        {t(
          '选择自动私密保存或不保留会同时关闭问题和结果的自动公开。切回手动后需重新授权。',
          'Private auto-save and no retention revoke automatic public sharing. Switching back to manual leaves sharing off.',
        )}
      </small>
      <Link className="text-link" to="/privacy">
        {t('数据和隐私', 'Data & privacy')}
        <ArrowRight />
      </Link>
    </section>
  )
}

export function ExperienceDialog({
  editor,
  close,
}: {
  editor: Editor
  close: (saved?: boolean) => void
}) {
  const { s, t, name, send, notice } = useStore()
  const nav = useNavigate()
  const entry = 'entry' in editor ? editor.entry : undefined
  const share = editor.action === 'share' || editor.action === 'practice'
  const item = editor.action === 'practice' ? editor.item : undefined
  const seed = editor.action === 'new' ? editor.seed : undefined
  const [title, setTitle] = useState(
    entry?.title ?? (item?.title || seed?.title || '').slice(0, 140),
  )
  const [summary, setSummary] = useState(entry?.summary ?? seed?.body.slice(0, 2000) ?? '')
  const [conditions, setConditions] = useState(
    entry?.conditions ?? seed?.conditions.slice(0, 500) ?? '',
  )
  const [details, setDetails] = useState<StepDetails>(entry?.details ?? {})
  const [outcome, setOutcome] = useState(entry?.outcome ?? 'unverified')
  const [boards, setBoards] = useState<string[]>(item?.boards ?? [])
  const [targets, pick] = useState<string[]>(item ? [item.id] : [])
  const [versions, setVersions] = useState<Trial[]>([])
  const [source, setSource] = useState('')
  const [approved, approve] = useState(false)
  useEffect(() => {
    approve(false)
  }, [title, summary, conditions, outcome, details, targets, versions, source, boards])
  const [busy, setBusy] = useState(false)
  const cancel = () => {
    if (!busy) close()
  }
  if (editor.action === 'delete')
    return (
      <Dialog title={t('删除这条经验？', 'Delete this experience?')} onClose={cancel}>
        <div className="stack">
          <strong>{editor.entry.title}</strong>
          <p>
            {t(
              '删除后无法恢复，引用这条经验的自动化任务和草稿也会删除。已经公开的副本不受影响。',
              'This also deletes automation jobs and drafts that use this entry. This cannot be undone. Published copies are unaffected.',
            )}
          </p>
          <div className="row">
            <button className="btn outline" onClick={cancel}>
              {t('取消', 'Cancel')}
            </button>
            <button
              className="btn push"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                if (await send('/experiences/' + editor.entry.id, undefined, 'DELETE')) close(true)
                setBusy(false)
              }}
            >
              {t('确认删除', 'Delete permanently')}
            </button>
          </div>
        </div>
      </Dialog>
    )
  const note = { title, summary, conditions, outcome, details }
  const unsafe = unsafeSummary(note) || (share && unsafeSummary({ title: '', summary: source }))
  return (
    <Dialog
      title={
        share
          ? item
            ? t('记录公开实践', 'Report an attempt')
            : t('检查公开副本', 'Review public copy')
          : entry
            ? t('编辑私密经验', 'Edit private entry')
            : t('记录私密经验', 'New private entry')
      }
      onClose={cancel}
    >
      <form
        className="stack-sm"
        autoComplete="off"
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy || unsafe || (share && !approved)) return
          setBusy(true)
          if (share) {
            const res = await send<{ id: string }>('/practices', {
              entry: note,
              confirmed: true,
              itemIds: targets,
              versions: versions.length ? versions : undefined,
              boards,
              source: source.trim() || undefined,
            })
            if (res) {
              close(true)
              if (!item) nav('/p/' + res.id)
              else notice(t('实践已公开', 'Report published'))
            }
          } else {
            const res = await send<{ duplicate: boolean }>(
              entry ? '/experiences/' + entry.id + '/edit' : '/experiences',
              note,
            )
            if (res) {
              notice(
                res.duplicate
                  ? t('这条经验已保存过', 'Already saved')
                  : t('已私密保存', 'Saved privately'),
              )
              close(true)
            }
          }
          setBusy(false)
        }}
      >
        <p>
          {share
            ? t(
                '以下字段将成为独立的公开实践，可被帖子和知识条目引用。请移除私密信息，原件保持不变。',
                'The fields below will become a public practice report. Remove personal details. Edits here leave the original private entry unchanged.',
              )
            : t(
                '仅本人和获得授权的客户端可读取。请勿填写密钥或对话原文。',
                'Only you and authorized clients can read this. Omit credentials and transcripts.',
              )}
        </p>
        {editor.action === 'edit' && (
          <small>
            {t(
              '若这条经验已加入项目，保存修改会删除关联的旧草稿。已启用的规则可能立即把更新后的资料发给所选模型服务商，并产生费用。',
              'If this entry belongs to a project, saving edits clears linked drafts. Active rules may immediately send updated material to the selected model provider and incur charges.',
            )}
          </small>
        )}
        {seed && (
          <small>
            {t(
              '已填入帖子标题和正文前 2000 字。请整理成亲自尝试的过程，未知结果保留为未验证。',
              'Review the title and first 2,000 characters. Keep first-hand observations and mark uncertain results unverified.',
            )}
          </small>
        )}
        <label>
          {t('标题', 'Title')}
          <input
            required
            maxLength={140}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          {t('经验摘要', 'Summary')}
          <textarea
            required
            rows={4}
            maxLength={2000}
            value={summary}
            placeholder={t('试过哪些方法？实际发生了什么？', 'What did you try? What happened?')}
            onChange={(e) => setSummary(e.target.value)}
          />
        </label>
        <label>
          {t('适用条件（可选）', 'Conditions (optional)')}
          <input
            maxLength={500}
            value={conditions}
            onChange={(e) => setConditions(e.target.value)}
          />
        </label>
        <label>
          {t('实际效果', 'Result')}
          <select
            value={outcome}
            onChange={(e) => {
              setOutcome(e.target.value as Experience['outcome'])
              setVersions(versions.map((v) => ({ ...v, evidenceId: undefined })))
            }}
          >
            {['unverified', 'success', 'partial', 'failure'].map((v) => (
              <option key={v} value={v}>
                {name(v)}
              </option>
            ))}
          </select>
        </label>
        <StepEditor value={details} set={setDetails} review={share} />
        {share && (
          <>
            <label>
              {t('来源标识或网址，亲身经历可留空', 'Source or URL, blank for first-hand reports')}
              <input maxLength={512} value={source} onChange={(e) => setSource(e.target.value)} />
            </label>
            <label>
              {t('关联到帖子、问题或知识（可多选）', 'Link to public items (optional)')}
              <select
                disabled={targets.length >= 12}
                value=""
                onChange={(e) => {
                  if (e.target.value) pick([...targets, e.target.value])
                }}
              >
                <option value="">{t('添加关联', 'Add a link')}</option>
                {s.items
                  .filter((i) => !targets.includes(i.id))
                  .map((i) => (
                    <option key={i.id} value={i.id}>
                      {name(i.type)} · {i.title}
                    </option>
                  ))}
              </select>
            </label>
            {targets.map((id) => (
              <div key={id} className="stack-sm inset">
                <button
                  type="button"
                  className="chip on"
                  disabled={id === item?.id}
                  onClick={() => {
                    pick(targets.filter((x) => x !== id))
                    setVersions(versions.filter((v) => v.itemId !== id))
                  }}
                >
                  {s.items.find((i) => i.id === id)?.title ?? item?.title}
                  {id !== item?.id && ' ×'}
                </button>
                <TrialLink
                  id={id}
                  outcome={outcome}
                  value={versions.find((v) => v.itemId === id)}
                  set={(value) => {
                    const others = versions.filter((v) => v.itemId !== id)
                    setVersions(value ? [...others, value] : others)
                  }}
                />
              </div>
            ))}
            <BoardPicker value={boards} set={setBoards} />
            <small>
              {t('公开署名', 'Published as')} · {s.user?.name}
            </small>
            <label className="row">
              <input
                required
                type="checkbox"
                checked={approved}
                onChange={(e) => approve(e.target.checked)}
              />
              {t('我已检查以上内容，同意公开', 'I have reviewed this copy and agree to publish it')}
            </label>
          </>
        )}
        {unsafe && (
          <small role="alert">
            {t(
              '请移除凭据、个人路径或联系方式。',
              'Remove credentials, personal paths or contact details.',
            )}
          </small>
        )}
        <div className="row">
          <button type="button" className="btn outline" onClick={cancel}>
            {t('取消', 'Cancel')}
          </button>
          <button
            className="btn push"
            disabled={
              unsafe ||
              busy ||
              !title.trim() ||
              !summary.trim() ||
              (share && (!boards.length || !approved))
            }
          >
            {item
              ? t('发布实践', 'Publish report')
              : share
                ? t('发布公开副本', 'Publish public copy')
                : t('私密保存', 'Save privately')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export function useExperienceSearch(filter: { query: string; offset: number }) {
  const { s } = useStore()
  const [page, setPage] = useState<Page>()
  const [error, setError] = useState('')
  useEffect(() => {
    let ignore = false
    setPage(undefined)
    setError('')
    request<Page>('/experiences/search', filter)
      .then((p) => {
        if (!ignore) setPage(p)
      })
      .catch((e) => {
        if (!ignore) setError(e.message)
      })
    return () => {
      ignore = true
    }
  }, [filter, s])
  return { page, error }
}

export function Experiences() {
  const { s, t, date } = useStore()
  const [editor, setEditor] = useState<Editor>()
  const [selection, select] = useState<string[]>([])
  const [draft, compose] = useState<Experience[]>()
  const [input, setInput] = useState('')
  const [filter, setFilter] = useState({ query: '', offset: 0 })
  const { page, error } = useExperienceSearch(filter)
  const enabled = s.experienceMode !== 'off'
  useEffect(() => select([]), [filter, s])
  return (
    <>
      <Title
        action={
          enabled && (
            <button className="btn" onClick={() => setEditor({ action: 'new' })}>
              <Plus />
              {t('记一条', 'Add entry')}
            </button>
          )
        }
      >
        {t('个人经验库', 'My experiences')}
      </Title>
      <div className="agent-grid library">
        <div className="stack">
          <form
            className="row"
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault()
              setFilter({ query: input.trim(), offset: 0 })
            }}
          >
            <input
              type="search"
              id="library-query"
              maxLength={240}
              value={input}
              placeholder={t(
                '搜索我的标题、摘要和条件…',
                'Search my titles, summaries and conditions…',
              )}
              onChange={(e) => {
                setInput(e.target.value)
                if (!e.target.value) setFilter({ query: '', offset: 0 })
              }}
            />
            <button className="btn outline" aria-label={t('搜索我的经验', 'Search my experiences')}>
              <Search />
            </button>
          </form>
          {enabled && !!selection.length && page && (
            <div className="row wrap">
              <button
                className="btn"
                onClick={() => compose(page.experiences.filter((e) => selection.includes(e.id)))}
              >
                {t('合并写成帖子', 'Draft from selection')} · {selection.length}
              </button>
              <button className="quiet" onClick={() => select([])}>
                {t('清空选择', 'Clear selection')}
              </button>
            </div>
          )}
          {!page ? (
            <Loading error={error} />
          ) : page.experiences.length === 0 ? (
            <section className="panel stack library-empty">
              <NotebookPen size={36} />
              <h2>
                {filter.query
                  ? t('没有匹配的经验', 'No matching entries')
                  : t('给下次遇到这个问题的自己', 'A note for next time')}
              </h2>
              <p>
                {filter.query
                  ? t('试试更短的关键词。', 'Try a shorter keyword.')
                  : enabled
                    ? t(
                        '记下实际尝试、适用条件和结果。失败的办法也值得留下。',
                        'Record what you tried, when it applies and what happened. Failed attempts count too.',
                      )
                    : t('当前不保留新经验。', 'New entries are disabled.')}
              </p>
              {s.demo && s.experienceMode === 'private' && !filter.query && (
                <Link
                  className="text-link"
                  to="/agent"
                  state={{ draft: '我放慢快门后，夜景照片的横纹变淡了。' }}
                >
                  {t('用摄影示例体验自动摘要', 'Try a sample summary')}
                  <ArrowRight />
                </Link>
              )}
            </section>
          ) : (
            page.experiences.map((entry) => (
              <article className="panel stack-sm" key={entry.id}>
                <div className="row wrap">
                  {enabled && (
                    <input
                      type="checkbox"
                      aria-label={t('选择', 'Select') + ' ' + entry.title}
                      checked={selection.includes(entry.id)}
                      disabled={selection.length >= 4 && !selection.includes(entry.id)}
                      onChange={(e) =>
                        select(
                          e.target.checked
                            ? [...selection, entry.id]
                            : selection.filter((id) => id !== entry.id),
                        )
                      }
                    />
                  )}
                  <Status value={entry.outcome} />
                  <small>
                    {entry.origin === 'mcp'
                      ? 'MCP'
                      : entry.origin === 'agent'
                        ? t('个人 Agent', 'My Agent')
                        : t('手动记录', 'Manual')}
                  </small>
                  <time className="push" dateTime={entry.createdAt}>
                    {date(entry.createdAt)}
                  </time>
                </div>
                <h2>{entry.title}</h2>
                <p className="library-text">{entry.summary}</p>
                {entry.conditions && <div className="inset">{entry.conditions}</div>}
                <Steps details={entry.details} />
                <div className="row wrap">
                  <small className="row">
                    <LockKeyhole size={14} />
                    {t('私密', 'Private')}
                  </small>
                  {enabled && (
                    <button
                      className="quiet push"
                      onClick={() => setEditor({ action: 'edit', entry })}
                    >
                      <Pencil />
                      {t('编辑', 'Edit')}
                    </button>
                  )}
                  {enabled && (
                    <button className="quiet" onClick={() => compose([entry])}>
                      {t('写成帖子', 'Draft a post')}
                    </button>
                  )}
                  {enabled && (
                    <button className="quiet" onClick={() => setEditor({ action: 'share', entry })}>
                      <Share2 />
                      {t('分享为公开实践', 'Share as a public report')}
                    </button>
                  )}
                  <button className="quiet" onClick={() => setEditor({ action: 'delete', entry })}>
                    <Trash2 />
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
                onClick={() => setFilter({ ...filter, offset: Math.max(0, filter.offset - 20) })}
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
        </div>
        <div className="stack">
          <ExperienceSettings />
          <section className="panel stack-sm">
            <h3>
              <Plug />
              {t('接入 MCP 与插件', 'Connect MCP and plugins')}
            </h3>
            <p>
              {t(
                '为每个客户端单独授权读取或写入私密经验。写入还需开启自动私密保存。',
                'Grant read or save access separately for each client. Writes also need private auto-save.',
              )}
            </p>
            <Link className="text-link" to="/connect?mode=plugin">
              {t('接入个人经验库', 'Connect my library')}
              <ArrowRight />
            </Link>
          </section>
        </div>
      </div>
      {draft && (
        <Dialog
          title={t('从私密经验起草', 'Draft from private notes')}
          onClose={() => compose(undefined)}
        >
          <Compose notes={draft} />
        </Dialog>
      )}
      {editor && (
        <ExperienceDialog
          editor={editor}
          close={(saved) => {
            setEditor(undefined)
            if (saved) {
              setInput('')
              setFilter({ query: '', offset: 0 })
            }
          }}
        />
      )}
    </>
  )
}
