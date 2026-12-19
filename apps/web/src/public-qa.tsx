import { useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { BookOpen, Bot, Globe, Lock, ArrowUpRight } from 'lucide-react'
import { Author, BoardPicker, Loading, Title } from './components'
import {
  request,
  useResource,
  useStore,
  type Item,
  type Details,
  type PublicAnswer as Answer,
  RequestError,
} from './store'
import { StartAttemptButton } from './attempts'

export function AnswerLinks({ answers }: { answers: Answer[] }) {
  const { t, date } = useStore()
  if (!answers?.length) return null
  return (
    <section className="panel stack-sm">
      <div className="row">
        <Bot size={20} />
        <h2>{t('社区助手的公开解答', 'Public answers')}</h2>
      </div>
      {answers.map((a) => (
        <Link className="inset stack-sm" key={a.id} to={'/answers/' + a.id}>
          <div className="row between">
            <small>
              {date(a.createdAt)} · {a.sources.length} {t('条来源', 'sources')}
            </small>
            <ArrowUpRight size={16} />
          </div>
          <strong>
            {a.answer.slice(0, 160)}
            {a.answer.length > 160 ? '…' : ''}
          </strong>
        </Link>
      ))}
    </section>
  )
}

export function CommunityAsk() {
  const { t } = useStore()
  const [params] = useSearchParams()
  const id = params.get('item')
  return (
    <>
      <Title icon={Globe}>{t('请社区一起解答', 'Ask the community')}</Title>
      <div className="stack">
        <div className="row wrap">
          <Link className="chip" to="/explore">
            <BookOpen size={16} />
            {t('查资料', 'Find resources')}
          </Link>
          <span className="chip on" aria-current="page">
            {t('公开解答 · 免费', 'Public · Free')}
          </span>
          <Link className="chip" to="/agent">
            <Lock size={16} />
            {t('问我的 Agent', 'Ask my Agent')}
          </Link>
        </div>
        <p className="inset">
          {t(
            '使用社区额度。你确认的问题、补充条件、发起身份和解答会公开。新问题在生成前发布，即使解答失败也会保留。请勿提交私密内容。',
            'Community credits. Your confirmed question, conditions, identity and the answer are public. Submitted questions remain public even if generation fails. Leave out private information.',
          )}
        </p>
        {id ? (
          <ExistingQuestion key={id} id={id} />
        ) : (
          <NewQuestion initial={params.get('q')?.slice(0, 180) ?? ''} />
        )}
      </div>
    </>
  )
}

function ExistingQuestion({ id }: { id: string }) {
  const { data, error } = useResource<Details>('/items/' + encodeURIComponent(id))
  const { t } = useStore()
  if (!data) return <Loading error={error} />
  if (data.item.type !== 'question') return <p>{t('请选择一个问题。', 'Select a question.')}</p>
  return (
    <>
      <Review
        key={data.item.version}
        value={data.item}
        comments={data.comments.filter((c) => !c.agent)}
      />
      <AnswerLinks answers={data.answers} />
    </>
  )
}

type Question = Pick<Item, 'title' | 'body' | 'boards'> &
  Partial<Pick<Item, 'id' | 'version' | 'conditions'>>

function NewQuestion({ initial }: { initial: string }) {
  const { s, t } = useStore()
  const [title, setTitle] = useState(initial)
  const [body, setBody] = useState('')
  const [boards, setBoards] = useState<string[]>([])
  const [similar, setSimilar] = useState<Item[]>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (similar)
    return (
      <>
        {similar.length > 0 && (
          <section className="panel stack-sm">
            <h2>{t('社区已有相似问题', 'Similar questions')}</h2>
            <small>
              {t(
                '选择已有问题会单独预览，不会附上这里的草稿。',
                'Review an existing question separately. Your draft stays here.',
              )}
            </small>
            {similar.map((q) => (
              <Link key={q.id} to={'/ask?item=' + q.id} className="text-link">
                {q.title} ↗
              </Link>
            ))}
          </section>
        )}
        <Review
          value={{ title: title.trim(), body: body.trim(), boards }}
          cancel={() => setSimilar(undefined)}
        />
      </>
    )
  return (
    <form
      className="panel stack"
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy || !title.trim() || !boards.length) return
        setBusy(true)
        try {
          const { items } = await request<{ items: Item[] }>(
            '/search?q=' + encodeURIComponent(title.trim()),
          )
          setSimilar(items.filter((q) => q.type === 'question').slice(0, 5))
        } catch (e) {
          setError((e as Error).message)
        } finally {
          setBusy(false)
        }
      }}
    >
      <label>
        {t('公开问题', 'Public question')}
        <input
          required
          maxLength={180}
          value={title}
          disabled={busy}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label>
        {t('补充条件', 'Conditions')}
        <textarea
          maxLength={1200}
          rows={4}
          value={body}
          disabled={busy}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      <BoardPicker value={boards} set={setBoards} />
      <small>
        {t(
          '预览时会用标题检索相似问题，确认后才会发布。',
          'Preview searches for similar titles. Publish only after confirmation.',
        )}
      </small>
      {error && <p role="alert">{error}</p>}
      {!s.answersReady && <Unavailable />}
      <button className="btn" disabled={busy || !s.answersReady || !title.trim() || !boards.length}>
        {t('预览公开内容', 'Preview public content')}
      </button>
    </form>
  )
}

function Unavailable() {
  const { t } = useStore()
  return (
    <p role="status">
      {t(
        '免费解答尚未开启或本月额度不足。已有解答仍可阅读，也可以查资料或用个人模型提问。',
        'Public generation is disabled or out of budget. Read existing answers, browse or ask your own model.',
      )}
    </p>
  )
}

function Review({
  value,
  cancel,
  comments = [],
}: {
  value: Question
  cancel?: () => void
  comments?: Details['comments']
}) {
  const { s, t, board, load } = useStore()
  const nav = useNavigate()
  const [supplementId, setSupplement] = useState('')
  const [keys] = useState(() => ({ question: crypto.randomUUID(), answer: crypto.randomUUID() }))
  const [busy, setBusy] = useState(false)
  const [published, setPublished] = useState(value.id)
  const [error, setError] = useState('')
  const supplement = comments.find((c) => c.id === supplementId)
  async function confirm() {
    if (busy || !s.answersReady || error) return
    setBusy(true)
    try {
      let question = value
      if (!value.id) {
        const result = await request<{ item: Item }>(
          '/public-questions',
          { ...value, confirmed: true },
          'POST',
          keys.question,
        )
        question = result.item
        setPublished(question.id)
      }
      const { answer } = await request<{ answer: Answer }>(
        '/public-answers',
        {
          questionId: question.id,
          version: question.version,
          confirmed: true,
          supplementId: supplement?.id,
        },
        'POST',
        keys.answer,
      )
      await load()
      nav('/answers/' + answer.id)
    } catch (e) {
      const err =
        e instanceof RequestError
          ? e
          : new RequestError(0, t('连接失败，请稍后重试。', 'Connection failed. Try again later.'))
      setError(
        err.status === 429
          ? t('公共额度已耗尽或请求过于频繁。', 'Public budget exhausted or rate limit reached.')
          : err.status === 409
            ? t(
                '内容已变化、已有相似问题或正在生成。请重新核对。',
                'Content changed, a similar question exists or an answer is pending. Review again.',
              )
            : err.message,
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel stack">
      <small>
        {value.id
          ? t('为已有公开问题请求解答', 'Request an answer to this public question')
          : t('新问题 · 发布前预览', 'New question · Preview')}
      </small>
      <h2>{value.title}</h2>
      {value.body && <p style={{ whiteSpace: 'pre-wrap' }}>{value.body}</p>}
      {value.conditions && (
        <p>
          {t('原有条件', 'Original conditions')} · {value.conditions}
        </p>
      )}
      <div className="row wrap">
        {value.boards.map((b) => (
          <span className="tag" key={b}>
            {board(b)}
          </span>
        ))}
      </div>
      {comments.length > 0 && (
        <label>
          {t('附加公开评论作为条件', 'Include a public comment')}
          <select
            value={supplementId}
            disabled={busy || !!error}
            onChange={(e) => setSupplement(e.target.value)}
          >
            <option value="">{t('不附加', 'None')}</option>
            {comments.map((c) => (
              <option key={c.id} value={c.id}>
                {c.body.slice(0, 80)}
              </option>
            ))}
          </select>
        </label>
      )}
      {supplement && (
        <p className="inset">{supplement.body.replace(/\s+/gu, ' ').trim().slice(0, 240)}</p>
      )}
      <small>
        {t('公开发起人', 'Requested publicly by')} · {s.user?.name} ·{' '}
        {t('社区助手署名解答', 'Answer by community assistant')}
      </small>
      {!s.answersReady && <Unavailable />}
      {error && (
        <div role="alert" className="stack-sm">
          <p>{error}</p>
          {published && (
            <Link className="text-link" to={'/i/' + published}>
              {t('问题已公开，查看问题', 'Question is public. View it')} ↗
            </Link>
          )}
        </div>
      )}
      <div className="row wrap">
        <button
          className="quiet"
          disabled={busy}
          onClick={() => (published ? nav('/i/' + published) : cancel?.())}
        >
          {t('取消', 'Cancel')}
        </button>
        <button
          className="btn push"
          disabled={busy || !!error || !s.answersReady}
          onClick={() => void confirm()}
        >
          {busy
            ? t('正在整理公开资料…', 'Preparing public answer…')
            : t('确认公开解答', 'Confirm public answer')}
        </button>
      </div>
    </section>
  )
}

export function AnswerPage() {
  const { s, t, send, date, name } = useStore()
  const { id } = useParams()
  const nav = useNavigate()
  const { data, error } = useResource<{ answer: Answer }>(
    '/public-answers/' + encodeURIComponent(id ?? ''),
  )
  if (!data || error) return <Loading error={error} />
  const a = data.answer
  return (
    <>
      <Title icon={Bot}>{t('社区公开解答', 'Public answer')}</Title>
      <div className="stack">
        <article className="panel stack">
          <Link className="text-link" to={'/i/' + a.questionId}>
            {a.sources[0].title} ↗
          </Link>
          <div className="row wrap">
            <strong>{t('社区助手', 'Community assistant')}</strong>
            <small>
              {date(a.createdAt)} · {t('发起人', 'Requested by')}
            </small>
            <Author id={a.requestedBy} />
          </div>
          <p style={{ whiteSpace: 'pre-wrap' }}>
            {a.answer.split(/(\[\d+\])/g).map((str, i) =>
              i % 2 ? (
                <a key={i} className="text-link" href={'#source-' + str.slice(1, -1)}>
                  {str}
                </a>
              ) : (
                str
              ),
            )}
          </p>
          <small>
            {t(
              '由模型根据公开来源整理，不能替代实测。',
              'Generated from public sources. Verify with real trials.',
            )}
          </small>
          <div className="row wrap">
            <Link
              className="chip"
              to="/agent"
              state={{
                itemId: a.questionId,
                answerId: a.id,
                title: a.sources[0].title,
                draft: t(
                  '结合我的情况继续分析这份公开解答。',
                  'Explore this public answer in my context.',
                ),
              }}
            >
              {t('结合我的情况继续', 'Continue privately')}
            </Link>
            {(s.user?.role === 'admin' || s.user?.id === a.requestedBy) && (
              <button
                className="quiet"
                onClick={async () => {
                  if (
                    confirm(
                      t(
                        '撤回这份解答？问题仍会保留。',
                        'Withdraw this answer and keep the question?',
                      ),
                    ) &&
                    (await send('/public-answers/' + a.id + '/withdraw'))
                  )
                    nav('/i/' + a.questionId)
                }}
              >
                {t('撤回答复', 'Withdraw answer')}
              </button>
            )}
          </div>
        </article>
        <section className="panel stack">
          <h2>{t('公开来源', 'Public sources')}</h2>
          <ol className="stack" style={{ listStyle: 'none', padding: 0 }}>
            {a.sources.map((source, i) => (
              <li
                className="inset stack-sm"
                key={source.id}
                data-source-id={source.id}
                id={'source-' + (i + 1)}
              >
                <Link
                  className="text-link"
                  to={(source.type === 'practice' ? '/p/' : '/i/') + source.id}
                >
                  [{i + 1}] {source.title} ↗
                </Link>
                <small>
                  {[
                    source.version && 'v' + source.version,
                    source.outcome && name(source.outcome),
                    source.conditions,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
                {source.version && source.type !== 'question' && (
                  <StartAttemptButton
                    item={{ id: source.id, title: source.title, version: source.version }}
                  />
                )}
              </li>
            ))}
          </ol>
        </section>
      </div>
    </>
  )
}
