import { useEffect, useState, useRef } from 'react'
import { Link, useParams, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import {
  ArrowLeft,
  ExternalLink,
  MessageCircle,
  FileClock,
  BookOpen,
  PenLine,
  Link2,
  Eye,
  Send,
  CircleCheck,
  FlaskConical,
  ClipboardCheck,
} from 'lucide-react'
import { useStore, useResource, type Item, type Kind, type Details } from './store'
import {
  Author,
  Gallery,
  FollowCreator,
  PracticeHint,
  Rich,
  BoardPicker,
  BoardLink,
  Actions,
  Dialog,
  Status,
  Empty,
  Loading,
  MiniLink,
  Login,
  Title,
  Tabs,
} from './components'
import { ExperienceDialog } from './experiences'
import { PracticeCard, PracticeComparison } from './practices'
import { Cover } from './Illustrations'
import { StartAttemptButton } from './attempts'
import { AnswerLinks } from './public-qa'

function Review({ item, close }: { item: Item; close: () => void }) {
  const { s, t, name, send, notice } = useStore()
  const admin = s.user?.role === 'admin'
  const navigate = useNavigate()
  const [status, setStatus] = useState(admin ? 'reviewed' : 'withdrawn')
  const [title, setTitle] = useState(item.title)
  const [body, setBody] = useState(item.body)
  const [conditions, setConditions] = useState(item.conditions)
  const [boards, setBoards] = useState(item.boards)
  const [reason, setReason] = useState('')
  return (
    <Dialog
      title={admin ? t('审核与修订', 'Review & revise') : t('撤回内容', 'Withdraw content')}
      onClose={close}
    >
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault()
          const result = await send('/items/' + item.id + '/review', {
            status,
            reason,
            ...(admin ? { title, body, conditions, boards } : {}),
          })
          if (result) {
            notice(t('修订已保存', 'Revision saved'))
            close()
            if (status === 'withdrawn') navigate('/', { replace: true })
          }
        }}
      >
        {admin && (
          <>
            <label>
              {t('状态', 'Status')}
              <select value={status} onChange={(e) => setStatus(e.target.value)}>
                {['reviewed', 'disputed', 'candidate', 'superseded', 'withdrawn'].map((st) => (
                  <option key={st} value={st}>
                    {name(st)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('修订标题', 'Title')}
              <input required value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label>
              {t('修订内容', 'Body')}
              <textarea
                rows={4}
                required={item.type !== 'question'}
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
            </label>
            <label>
              {t('适用条件', 'Conditions')}
              <input value={conditions} onChange={(e) => setConditions(e.target.value)} />
            </label>
            <BoardPicker value={boards} set={setBoards} />
          </>
        )}
        <label>
          {t('说明理由', 'Reason')}
          <input required value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        <button className="btn" disabled={!reason.trim() || !boards.length}>
          {status === 'withdrawn'
            ? t('确认撤回', 'Confirm withdrawal')
            : t('提交修订', 'Save revision')}
        </button>
      </form>
    </Dialog>
  )
}

function Evidence({ data }: { data: Details }) {
  const { s, t, send, name, date, notice } = useStore()
  const { item, evidence } = data
  const [outcome, setOutcome] = useState('success')
  const { state } = useLocation()
  const [tried, setTried] = useState(() => {
    const chosen = data.revisions.find(
      (r) => r.version === state?.triedVersion && !['draft', 'withdrawn'].includes(r.status),
    )
    return chosen ? String(chosen.version) : ''
  })
  const used = data.revisions.find((r) => r.version === Number(tried))
  const [body, setBody] = useState('')
  const [source, setSource] = useState('')
  const [saving, setSaving] = useState(false)
  return (
    <section className="panel stack" id="feedback">
      <h2>
        <FlaskConical />
        {t('证据与反馈', 'Evidence & outcomes')} · {evidence.length}
      </h2>
      {evidence.length > 0 && (
        <strong>
          {t('去重来源', 'Distinct sources')} · {item.evidence}
        </strong>
      )}
      <small>
        {t(
          '审核表示社区已收录这项内容。请结合原文、独立来源和反例判断适用性。',
          'Review indicates inclusion in the library. Check sources, conditions and counterexamples before relying on it.',
        )}
      </small>
      {evidence.map((e) => (
        <article key={e.id} className="inset stack-sm">
          <div className="row wrap">
            <Author id={e.author} />
            <Status value={e.outcome} />
            <small>
              {e.usedVersion
                ? t('试用版本', 'Tried version') + ' v' + e.usedVersion
                : t('试用版本未知', 'Tried version unknown')}
              {e.linkedVersion && ' · ' + t('关联版本', 'Linked version') + ' v' + e.linkedVersion}
            </small>
            <small>{date(e.createdAt)}</small>
          </div>
          <Rich body={e.body} />
          {e.source &&
            (/^https?:\/\//i.test(e.source) ? (
              <a className="text-link" href={e.source} target="_blank" rel="noreferrer nofollow">
                {e.source}
                <ExternalLink size={14} />
              </a>
            ) : (
              <small>{e.source}</small>
            ))}
        </article>
      ))}
      {s.user && (
        <form
          className="stack-sm"
          onSubmit={async (e) => {
            e.preventDefault()
            setSaving(true)
            if (
              await send('/outcomes', {
                itemId: item.id,
                outcome,
                body,
                source: source || undefined,
                ...(used &&
                  outcome !== 'challenge' && {
                    usedVersion: used.version,
                    expectedVersion: item.version,
                    confirmed: true,
                  }),
              })
            ) {
              setBody('')
              setSource('')
              setTried('')
              notice(t('已贡献反馈', 'Outcome shared'))
            }
            setSaving(false)
          }}
        >
          <label>
            {t('实际效果', 'Result')}
            <select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
              {['success', 'partial', 'failure', 'challenge'].map((k) => (
                <option key={k} value={k}>
                  {name(k)}
                </option>
              ))}
            </select>
          </label>
          {outcome !== 'challenge' && (
            <>
              <label>
                {t('实际试用的版本', 'Version tried')}
                <select value={tried} onChange={(e) => setTried(e.target.value)}>
                  <option value="">{t('未知', 'Unknown')}</option>
                  {data.revisions
                    .filter((r) => !['draft', 'withdrawn'].includes(r.status))
                    .map((r) => (
                      <option value={r.version} key={r.version}>
                        v{r.version} · {r.reason}
                      </option>
                    ))}
                </select>
              </label>
              {used && used.version !== item.version && (
                <details className="inset">
                  <summary>
                    {t('旧版反馈', 'Earlier version')} · v{used.version} · {t('当前', 'Current')} v
                    {item.version}
                  </summary>
                  <Rich body={used.body} />
                  <small>{used.conditions}</small>
                </details>
              )}
            </>
          )}
          <textarea
            required
            maxLength={5000}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={t(
              '描述你尝试的条件、观察结果或反例…',
              'Share the conditions, observation or counterexample…',
            )}
          />
          <input
            value={source}
            onChange={(e) => setSource(e.target.value)}
            placeholder={t(
              '来源标识或网址，独立自述可留空',
              'Source ID or URL. Leave blank for first-hand experience.',
            )}
          />
          <div className="row wrap">
            <small>
              {t('公开署名', 'Published as')} · {s.user.name}
            </small>
            <button className="btn" disabled={saving || !body.trim()}>
              {t('公开反馈', 'Publish feedback')}
            </button>
          </div>
        </form>
      )}
    </section>
  )
}

export function DetailsPage() {
  const { id } = useParams()
  const { s, t, name, date, board, send } = useStore()
  const { data, error } = useResource<Details>('/items/' + id)
  const [editing, setEditing] = useState(false)
  const [dialog, setDialog] = useState<'private' | 'practice'>()
  const [expanded, expand] = useState(false)
  const [parent, reply] = useState<Details['comments'][number]>()
  const field = useRef<HTMLTextAreaElement>(null)
  const [body, setBody] = useState('')
  const [boardId, setBoardId] = useState('')
  const [saving, setSaving] = useState(false)
  const hash = useLocation().hash
  useEffect(() => {
    if (!hash || !data) return
    if (hash === '#feedback' || hash === '#practice') expand(true)
    if (hash.startsWith('#c-')) setBoardId('')
    const frame = requestAnimationFrame(() =>
      document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [hash, !!data])
  useEffect(() => {
    if (data?.item.type === 'knowledge') expand(true)
  }, [data?.item.type])
  if (!data) return <Loading error={error} />
  const { item, source, related, comments, revisions } = data
  const post = item.type === 'post'
  const admin = s.user?.role === 'admin'
  const featured =
    !post || !!item.invite || item.reports.total > 0 || hash === '#feedback' || hash === '#practice'
  const reports = (
    <section className="panel stack-sm practice-bar" id="practice">
      {item.invite && (
        <div className="inset">
          <h3>{t('一起试试', 'Try together')}</h3>
          <p>{item.invite}</p>
        </div>
      )}
      {!!item.reports.total && <PracticeHint item={item} />}
      <div className="row wrap">
        {(!!item.reports.total || !post || expanded || s.user) && (
          <button className="quiet" aria-expanded={expanded} onClick={() => expand(!expanded)}>
            {expanded
              ? t('收起记录', 'Hide reports')
              : item.reports.total
                ? t('查看相关经验', 'View reports')
                : t('反馈与质疑', 'Feedback and challenges')}
          </button>
        )}
        {s.user && (
          <>
            <button className="text-link" onClick={() => setDialog('practice')}>
              {t('我也试过', 'I tried this')}
            </button>
            {s.user.id === item.author && s.experienceMode !== 'off' && post && (
              <button className="quiet" onClick={() => setDialog('private')}>
                {t('存为私密经验', 'Save privately')}
              </button>
            )}
            {(item.reports.total > 0 || item.invite || !post) && (
              <Link
                className="text-link push"
                to="/agent"
                state={{
                  itemId: item.id,
                  title: item.title,
                  draft: t(
                    '这个方法适合我吗？请结合适用条件和反例分析。',
                    'Would this work for me? Compare conditions and counterexamples.',
                  ),
                }}
              >
                {t('适合我吗？', 'Would it work for me?')} ↗
              </Link>
            )}
          </>
        )}
      </div>
      {expanded && (
        <>
          <PracticeComparison practices={data.practices} />
          {data.practices.map((p) => (
            <PracticeCard key={p.id} p={p} />
          ))}
          <Evidence data={data} />
        </>
      )}
    </section>
  )
  const selected = boardId ? comments.filter((c) => c.boardId === boardId) : comments
  return (
    <div className="stack">
      <div className="row between">
        <Link to="/" className="quiet">
          <ArrowLeft />
          {t('社区动态', 'Home')}
        </Link>
        {(admin || s.user?.id === item.author) && (
          <button className="text-link" onClick={() => setEditing(true)}>
            <PenLine />
            {admin ? t('审核与修订', 'Review & revise') : t('撤回', 'Withdraw')}
          </button>
        )}
      </div>
      <section className="panel stack reading">
        <div className="row wrap meta">
          <Author id={item.author} agent={item.agent} />
          <time>{date(item.createdAt)}</time>
          {post ? (
            <FollowCreator id={item.author} />
          ) : (
            <>
              <span className="push">{name(item.kind)}</span>
              <Status value={item.status} />
            </>
          )}
          {post && item.status === 'disputed' && <Status value={item.status} />}
        </div>
        <h1>{item.title}</h1>
        <div className="row wrap">
          {item.boards.map((b) => (
            <BoardLink key={b} id={b} small />
          ))}
          {item.tags.map((tag) => (
            <Link to={'/search?q=' + encodeURIComponent(tag)} className="tag" key={tag}>
              # {tag}
            </Link>
          ))}
        </div>
        {item.id === 'example-night' ? <Cover id="p-night" /> : s.demo && <Cover id={item.id} />}
        <Rich body={item.body} />
        <Gallery item={item} full />
        {item.conditions && (
          <div className="inset">
            <h3>{t('适用条件', 'Conditions')}</h3>
            <p>{item.conditions}</p>
          </div>
        )}
        {source && (
          <div className="inset">
            <h3>
              <Link2 />
              {t('原始来源', 'Source')}
            </h3>
            <MiniLink item={source} />
          </div>
        )}
        <Actions item={item} />
        {item.type === 'question' ? (
          <Link className="text-link" to={'/ask?item=' + encodeURIComponent(item.id)}>
            {t('请社区一起解答', 'Ask the community')}
          </Link>
        ) : (
          <div className="row wrap">
            <StartAttemptButton item={item} />
          </div>
        )}
      </section>
      {item.type === 'question' && <AnswerLinks answers={data.answers} />}
      {featured && reports}
      <section id="comments" className="panel stack">
        <h2>
          <MessageCircle />
          {t('讨论', 'Discussion')} · {selected.length}
        </h2>
        <div className="row wrap">
          {['', ...item.boards].map((b) => (
            <button
              key={b}
              className={'chip ' + (b === boardId ? 'on' : '')}
              onClick={() => setBoardId(b)}
            >
              {b ? board(b) : t('全部版块', 'All boards')}
            </button>
          ))}
        </div>
        {selected.map((c) => (
          <div
            key={c.id}
            id={'c-' + c.id}
            className={'stack-sm comment' + (c.parent ? ' nested' : '')}
          >
            <div className="row meta wrap">
              <Author id={c.author} agent={c.agent} />
              <time>{date(c.createdAt)}</time>
              {c.boardId && <BoardLink id={c.boardId} small />}
            </div>
            {c.parent && (
              <Link className="reply-quote" onClick={() => setBoardId('')} to={'#c-' + c.parent}>
                ↳ {comments.find((r) => r.id === c.parent)?.body.slice(0, 100)}
              </Link>
            )}
            <Rich body={c.body} />
            {s.user && (
              <button
                className="quiet"
                onClick={() => {
                  reply(c)
                  field.current?.focus()
                }}
              >
                {t('回复', 'Reply')}
              </button>
            )}
          </div>
        ))}
        {s.user ? (
          <form
            className="stack-sm"
            onSubmit={async (e) => {
              e.preventDefault()
              setSaving(true)
              if (
                await send('/items/' + id + '/comments', {
                  body,
                  parent: parent?.id,
                  boardId: boardId || parent?.boardId || undefined,
                })
              ) {
                setBody('')
                reply(undefined)
              }
              setSaving(false)
            }}
          >
            {parent && (
              <div className="inset row">
                <span>
                  {t('回复', 'Reply')} · {parent.body.slice(0, 80)}
                </span>
                <button type="button" className="quiet push" onClick={() => reply(undefined)}>
                  {t('取消', 'Cancel')}
                </button>
              </div>
            )}
            <textarea
              ref={field}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              required
              placeholder={t('写下你的看法或经验…', 'Join the discussion…')}
            />
            <div className="row between">
              <small>{boardId ? board(boardId) : t('跨版块讨论', 'Across all boards')}</small>
              <button className="btn" disabled={saving || !body.trim()}>
                {parent ? t('发布回复', 'Post reply') : t('发表评论', 'Comment')}
              </button>
            </div>
          </form>
        ) : (
          <Login />
        )}
      </section>
      <details className="panel more-info" open={!post}>
        <summary>{t('实践、关联资料与修订记录', 'Practice, references and revisions')}</summary>
        <div className="stack">
          {!featured && s.user && reports}
          {item.type !== 'knowledge' && (
            <Link
              className="text-link"
              to={'/new?type=knowledge&source=' + id + '&board=' + item.boards[0]}
            >
              <BookOpen />
              {t('基于此内容贡献知识', 'Contribute knowledge from this post')}
            </Link>
          )}

          {!!related.length && (
            <section className="panel stack">
              <h2>
                <Link2 />
                {t('相关内容', 'Related entries')}
              </h2>
              {related.map((i) => (
                <MiniLink key={i.id} item={i} />
              ))}
            </section>
          )}

          <section className="panel stack">
            <h2>
              <FileClock />
              {t('版本历史', 'Version history')} · v{item.version}
            </h2>
            {revisions.map((r) => (
              <details key={r.version}>
                <summary>
                  v{r.version} · {name(r.status)} · {date(r.createdAt)}　{r.reason}
                </summary>
                <div className="inset stack-sm">
                  <strong>{r.title}</strong>
                  <Rich body={r.body} />
                  <small>{r.conditions}</small>
                </div>
              </details>
            ))}
          </section>
        </div>
      </details>
      {dialog && (
        <ExperienceDialog
          editor={
            dialog === 'private' ? { action: 'new', seed: item } : { action: 'practice', item }
          }
          close={(saved) => {
            setDialog(undefined)
            if (saved && dialog === 'practice') expand(true)
          }}
        />
      )}
      {editing && <Review item={item} close={() => setEditing(false)} />}
    </div>
  )
}
