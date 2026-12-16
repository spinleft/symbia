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
import { Cover } from './Illustrations'

export function Compose() {
  const { s, t, name, send, notice } = useStore()
  const [params] = useSearchParams()
  const nav = useNavigate()
  const draft = useLocation().state
  const modes: Kind[] = ['post', 'question', 'knowledge']
  const [type, setType] = useState<Kind>(modes.find((x) => x === params.get('type')) ?? 'post')
  const [title, setTitle] = useState<string>(draft?.title || '')
  const [body, setBody] = useState<string>(draft?.body || '')
  const [tags, setTags] = useState('')
  const [boards, setBoards] = useState<string[]>(
    s.boards.filter((b) => b.id === params.get('board')).map((b) => b.id),
  )
  const [kind, setKind] = useState('experience')
  const [conditions, setConditions] = useState('')
  const [preview, setPreview] = useState(false)
  const [saving, setSaving] = useState(false)
  const sourceId = params.get('source') ?? undefined
  const [source, setSource] = useState(sourceId || '')
  return (
    <>
      <Title
        action={
          <button className="text-link" onClick={() => setPreview(!preview)}>
            {preview ? <PenLine /> : <Eye />}
            {preview ? t('编辑', 'Edit') : t('预览', 'Preview')}
          </button>
        }
      >
        {t('发布新内容', 'Create an entry')}
      </Title>
      <form
        className="panel stack"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!boards.length) {
            notice(t('请选择至少一个版块', 'Select at least one board'))
            return
          }
          setSaving(true)
          const result = await send<{ item: Item }>('/items', {
            type,
            title,
            body,
            boards,
            tags: [...new Set(tags.split(/[\s,，、#]+/).filter(Boolean))],
            kind,
            conditions,
            sourceId: source || undefined,
          })
          setSaving(false)
          if (result) nav('/i/' + result.item.id)
        }}
      >
        <Tabs values={modes.map(name)} value={modes.indexOf(type)} onChange={(i) => setType(modes[i])} />
        {preview ? (
          <>
            <h1>{title}</h1>
            <Rich body={body} />
          </>
        ) : (
          <>
            <label>
              {t('标题', 'Title')}
              <input
                placeholder={t('用一句话概括主题', 'A descriptive title')}
                maxLength={140}
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <label>
              {t('正文', 'Body')}
              <textarea
                rows={8}
                required
                maxLength={10000}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder={t(
                  '分享背景、发现和思考，支持 Markdown 与外部链接…',
                  'Describe the context, observations and ideas. Markdown and links are welcome.',
                )}
              />
            </label>
            <BoardPicker value={boards} set={setBoards} />
            <label>
              {t('标签', 'Tags')}
              <input
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder={t('用逗号或空格分隔', 'Comma or space separated')}
              />
            </label>
            <label>
              {t('内容类别', 'Category')}
              <select value={kind} onChange={(e) => setKind(e.target.value)}>
                {['experience', 'observation', 'hypothesis', 'fact', 'method', 'opinion', 'idea'].map(
                  (k) => (
                    <option key={k} value={k}>
                      {name(k)}
                    </option>
                  ),
                )}
              </select>
            </label>
            <label>
              {t('适用条件（可选）', 'Conditions (optional)')}
              <input value={conditions} onChange={(e) => setConditions(e.target.value)} />
            </label>
            <label>
              {t('关联来源', 'Source')}
              <select value={source} onChange={(e) => setSource(e.target.value)}>
                <option value="">{t('原创', 'Original contribution')}</option>
                {s.items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.title}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <div className="row wrap between">
          <small>
            {t(
              '内容会公开展示。请先移除私密信息。',
              'Public post. Remove private details before sharing.',
            )}{' '}
            <Link className="text-link" to="/privacy" target="_blank">
              {t('内容许可', 'Content license')}
            </Link>
          </small>
          <button className="btn" disabled={saving || !title.trim() || !body.trim()}>
            <Send size={16} />
            {t('发布', 'Publish')}
          </button>
        </div>
      </form>
    </>
  )
}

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
              <textarea rows={4} required value={body} onChange={(e) => setBody(e.target.value)} />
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
          {status === 'withdrawn' ? t('确认撤回', 'Confirm withdrawal') : t('提交修订', 'Save revision')}
        </button>
      </form>
    </Dialog>
  )
}

function Evidence({ data }: { data: Details }) {
  const { s, t, send, name, date, notice } = useStore()
  const { item, evidence } = data
  const [outcome, setOutcome] = useState('success')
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
              await send('/outcomes', { itemId: item.id, outcome, body, source: source || undefined })
            ) {
              setBody('')
              setSource('')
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
          <textarea
            required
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
          <div className="row">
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
  const [body, setBody] = useState('')
  const [boardId, setBoardId] = useState('')
  const [saving, setSaving] = useState(false)
  const hash = useLocation().hash
  useEffect(() => {
    if (hash && data) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' })
  }, [hash, !!data])
  if (!data) return <Loading error={error} />
  const { item, source, related, comments, revisions } = data
  const admin = s.user?.role === 'admin'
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
          <span className="push">{name(item.kind)}</span>
          <Status value={item.status} />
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
        {item.type !== 'knowledge' && (
          <Link
            className="text-link"
            to={'/new?type=knowledge&source=' + id + '&board=' + item.boards[0]}
          >
            <BookOpen />
            {t('基于此内容贡献知识', 'Contribute knowledge from this post')}
          </Link>
        )}
        <Actions item={item} />
      </section>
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
          <div key={c.id} className="stack-sm comment">
            <div className="row meta wrap">
              <Author id={c.author} agent={c.agent} />
              <time>{date(c.createdAt)}</time>
              {c.boardId && <BoardLink id={c.boardId} small />}
            </div>
            <Rich body={c.body} />
          </div>
        ))}
        {s.user ? (
          <form
            className="stack-sm"
            onSubmit={async (e) => {
              e.preventDefault()
              setSaving(true)
              if (await send('/items/' + id + '/comments', { body, boardId: boardId || undefined }))
                setBody('')
              setSaving(false)
            }}
          >
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              required
              placeholder={t('写下你的看法或经验…', 'Join the discussion…')}
            />
            <div className="row between">
              <small>{boardId ? board(boardId) : t('跨版块讨论', 'Across all boards')}</small>
              <button className="btn" disabled={saving || !body.trim()}>
                {t('发表评论', 'Comment')}
              </button>
            </div>
          </form>
        ) : (
          <Login />
        )}
      </section>
      <Evidence data={data} />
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
      {editing && <Review item={item} close={() => setEditing(false)} />}
    </div>
  )
}
