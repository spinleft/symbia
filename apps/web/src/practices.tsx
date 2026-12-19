import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { X, Search, Plus } from 'lucide-react'
import type { StepDetails } from '../../../packages/protocol/index.ts'
import { expanded } from '../../../packages/database/search.ts'
import { request, useStore, useResource, type Practice } from './store'
import { Author, BoardLink, Dialog, Empty, Loading, Status, Title } from './components'

export function StepEditor({
  value,
  set,
  review,
}: {
  value: StepDetails
  set: (v: StepDetails) => void
  review: boolean
}) {
  const { t } = useStore()
  const { steps = [], hypotheses = [], limitations = [] } = value
  const remove = t('移除', 'Remove')
  return (
    <details open={review && !!Object.keys(value).length} className="step-editor">
      <summary>{t('过程、推测与局限（可选）', 'Steps, hypotheses and limits (optional)')}</summary>
      <div className="stack">
        <label>
          {t('要解决的问题', 'Problem')}
          <input
            maxLength={500}
            value={value.problem ?? ''}
            onChange={(e) => set({ ...value, problem: e.target.value || undefined })}
          />
        </label>
        {steps.map((step, i) => (
          <div key={i} className="stack-sm inset">
            <div className="row between">
              <strong>
                {t('尝试', 'Attempt')} {i + 1}
              </strong>
              <button
                type="button"
                aria-label={remove}
                onClick={() => set({ ...value, steps: steps.filter((_, j) => j !== i) })}
              >
                <X size={16} />
              </button>
            </div>
            <label>
              {t('具体操作', 'Action')}
              <input
                required
                maxLength={500}
                value={step.action}
                onChange={(e) =>
                  set({
                    ...value,
                    steps: steps.map((x, j) => (i === j ? { ...x, action: e.target.value } : x)),
                  })
                }
              />
            </label>
            <label>
              {t('实际观察', 'Observation')}
              <input
                required
                maxLength={500}
                value={step.observation}
                onChange={(e) =>
                  set({
                    ...value,
                    steps: steps.map((x, j) =>
                      i === j ? { ...x, observation: e.target.value } : x,
                    ),
                  })
                }
              />
            </label>
          </div>
        ))}
        {steps.length < 8 && (
          <button
            type="button"
            className="text-link"
            onClick={() => set({ ...value, steps: [...steps, { action: '', observation: '' }] })}
          >
            <Plus />
            {t('添加尝试', 'Add an attempt')}
          </button>
        )}
        {hypotheses.map((h, i) => (
          <div className="stack-sm" key={i}>
            <div className="row">
              <select
                aria-label={t('推测来源', 'Origin')}
                value={h.origin}
                onChange={(e) =>
                  set({
                    ...value,
                    hypotheses: hypotheses.map((x, j) =>
                      i === j
                        ? { ...x, origin: e.target.value === 'agent' ? 'agent' : 'human' }
                        : x,
                    ),
                  })
                }
              >
                <option value="human">{t('人的推测', 'Human hypothesis')}</option>
                <option value="agent">{t('Agent 推测', 'Agent hypothesis')}</option>
              </select>
              <button
                type="button"
                aria-label={remove}
                onClick={() => set({ ...value, hypotheses: hypotheses.filter((_, j) => i !== j) })}
              >
                <X size={16} />
              </button>
            </div>
            <input
              required
              maxLength={500}
              placeholder={t('尚未验证的解释', 'Unverified explanation')}
              value={h.text}
              onChange={(e) =>
                set({
                  ...value,
                  hypotheses: hypotheses.map((x, j) =>
                    i === j ? { ...x, text: e.target.value } : x,
                  ),
                })
              }
            />
          </div>
        ))}
        {hypotheses.length < 5 && (
          <button
            type="button"
            className="text-link"
            onClick={() =>
              set({ ...value, hypotheses: [...hypotheses, { origin: 'human', text: '' }] })
            }
          >
            <Plus />
            {t('添加推测', 'Add a hypothesis')}
          </button>
        )}
        {limitations.map((limit, i) => (
          <div className="row" key={i}>
            <input
              maxLength={500}
              required
              value={limit}
              placeholder={t('适用边界或局限', 'Limit or exception')}
              onChange={(e) =>
                set({
                  ...value,
                  limitations: limitations.map((x, j) => (i === j ? e.target.value : x)),
                })
              }
            />
            <button
              type="button"
              aria-label={remove}
              onClick={() => set({ ...value, limitations: limitations.filter((_, j) => j !== i) })}
            >
              <X size={16} />
            </button>
          </div>
        ))}
        {limitations.length < 8 && (
          <button
            type="button"
            className="text-link"
            onClick={() => set({ ...value, limitations: [...limitations, ''] })}
          >
            <Plus />
            {t('添加局限', 'Add a limitation')}
          </button>
        )}
      </div>
    </details>
  )
}
export function Steps({ details }: { details?: StepDetails }) {
  const { t } = useStore()
  if (!details) return null
  return (
    <>
      {details.problem && (
        <p>
          <strong>{t('问题', 'Problem')} · </strong>
          {details.problem}
        </p>
      )}
      {details.steps?.map((step, i) => (
        <div key={i} className="inset stack-sm">
          <b>
            {i + 1}. {step.action}
          </b>
          <p>{step.observation}</p>
        </div>
      ))}
      {details.hypotheses?.map((h, i) => (
        <p key={i}>
          <strong className="caution">
            {h.origin === 'human'
              ? t('人的推测', 'Human hypothesis')
              : t('Agent 推测', 'Agent hypothesis')}{' '}
            · {t('未验证', 'Unverified')}
          </strong>{' '}
          {h.text}
        </p>
      ))}
      {details.limitations?.map((limit, i) => (
        <p key={i}>
          <strong>{t('局限', 'Limit')} · </strong>
          {limit}
        </p>
      ))}
    </>
  )
}

export function PracticeComparison({
  practices,
  conditions = '',
}: {
  practices: Practice[]
  conditions?: string
}) {
  const { t, name } = useStore()
  if (!practices.length) return null
  // Match the same vocabulary as search. Missing words only signal a gap
  // in the record and never imply that two environments were incompatible.
  const words = expanded(conditions)
  const bySource = new Map<string, Practice[]>()
  for (const p of practices) {
    const group = bySource.get(p.source)
    if (group) group.push(p)
    else bySource.set(p.source, [p])
  }
  return (
    <details className="inset" open={!!conditions}>
      <summary>
        {t('比较条件与结果', 'Compare conditions and outcomes')} · {practices.length}{' '}
        {t('条实践', 'reports')} · {bySource.size} {t('个来源', 'sources')}
      </summary>
      <div className="divide">
        {[...bySource.values()].map((records, index) => (
          <div key={records[0].source} className="stack-sm">
            <small>
              {t('来源', 'Source')} {index + 1}
              {records.length > 1 &&
                t(' · 同源转述不增加独立证据', ' · Shared source, not independent evidence')}
            </small>
            {records.map((p) => {
              const matches = words.filter((word) =>
                p.entry.conditions.toLowerCase().includes(word),
              )
              return (
                <Link to={'/p/' + p.id} key={p.id} className="stack-sm">
                  <div className="row wrap">
                    <Status value={p.entry.outcome} />
                    <strong>{p.entry.title} ↗</strong>
                  </div>
                  <p>{p.entry.conditions || t('未注明条件', 'No conditions reported')}</p>
                  {words.length > 0 && (
                    <small className={matches.length ? '' : 'caution'}>
                      {matches.length
                        ? t('条件包含', 'Conditions include') + ' · ' + matches.join(' / ')
                        : t(
                            '条件中未找到相应词语，适用性未知',
                            'No matching terms in conditions. Applicability unknown.',
                          )}
                    </small>
                  )}
                  {p.links
                    .filter((link) => link.type === 'knowledge')
                    .map((link) => (
                      <small key={link.id}>
                        {name(link.type)} · {link.title} ·{' '}
                        {link.usedVersion
                          ? t('试用版本', 'Tried version') + ' v' + link.usedVersion
                          : t('试用版本未知', 'Tried version unknown')}
                      </small>
                    ))}
                </Link>
              )
            })}
          </div>
        ))}
      </div>
    </details>
  )
}

export function PracticeCard({ p, full = false }: { p: Practice; full?: boolean }) {
  const { name, t, date } = useStore()
  const n = p.entry
  return (
    <article className="panel stack-sm report-card">
      <div className="row wrap">
        <Author id={p.author} />
        <Status value={n.outcome} />
        <small className="push">{date(p.createdAt)}</small>
      </div>
      {full ? (
        <h1>{n.title}</h1>
      ) : (
        <Link to={'/p/' + p.id}>
          <h2>{n.title} ↗</h2>
        </Link>
      )}
      {n.conditions && (
        <small>
          {t('适用条件', 'Conditions')} · {n.conditions}
        </small>
      )}
      <p className="library-text">{n.summary}</p>
      <Steps details={n.details} />
      <small>
        {t('来源', 'Source')} ·{' '}
        {p.source.startsWith('self:') ? (
          t('本人记录', 'Self-reported')
        ) : /^https?:\/\//i.test(p.source) ? (
          <a className="text-link" href={p.source} target="_blank" rel="noreferrer nofollow">
            {p.source} ↗
          </a>
        ) : (
          p.source
        )}
      </small>
      {p.links.map((link) => (
        <Link className="stack-sm" key={link.id} to={'/i/' + link.id}>
          <span>
            {name(link.type)} · {link.title} ↗
          </span>
          <small
            className={(link.usedVersion ?? link.linkedVersion) !== link.version ? 'caution' : ''}
          >
            {link.usedVersion
              ? t('试用版本', 'Tried version') + ' v' + link.usedVersion
              : t('试用版本未知', 'Tried version unknown')}
            {' · '}
            {t('关联版本', 'Linked version')} v{link.linkedVersion}
            {' · '}
            {t('当前', 'Current')} v{link.version}
          </small>
          {link.evidenceId && (
            <small>
              {t('与关联反馈合计一次实测', 'Counts as one attempt with the linked feedback')}
            </small>
          )}
          {link.status === 'disputed' && (
            <small className="caution">{t('关联结论有争议', 'Linked claim is disputed')}</small>
          )}
        </Link>
      ))}
      <div className="row wrap">
        {p.boards.map((b) => (
          <BoardLink id={b} key={b} small />
        ))}
      </div>
    </article>
  )
}

export function PracticePage() {
  const { id } = useParams()
  const { s, t, send } = useStore()
  const nav = useNavigate()
  const { data, error } = useResource<{ practice: Practice }>('/practices/' + id)
  const [withdraw, set] = useState(false)
  if (!data) return <Loading error={error} />
  const p = data.practice
  return (
    <section className="stack">
      <Link className="text-link" to="/practices">
        ← {t('公开实践', 'Public practices')}
      </Link>
      <PracticeCard p={p} full />
      {s.user && (
        <div className="row wrap">
          <Link className="btn outline" to={'/new?practice=' + p.id}>
            {t('引用并发帖', 'Cite in a post')}
          </Link>
          <Link className="quiet" to={'/new?type=knowledge&practice=' + p.id}>
            {t('作为知识依据', 'Cite in knowledge')}
          </Link>
          {(s.user.id === p.author || s.user.role === 'admin') && (
            <button className="quiet push" onClick={() => set(true)}>
              {t('撤回实践', 'Withdraw')}
            </button>
          )}
        </div>
      )}
      {withdraw && (
        <Dialog title={t('撤回公开实践？', 'Withdraw report?')} onClose={() => set(false)}>
          <p>
            {t(
              '所有关联内容将停止展示该记录。私密原件和已发布的帖子不受影响。',
              'This hides the report on all linked pages. Private originals and published posts are unchanged.',
            )}
          </p>
          <button
            className="btn"
            onClick={async () => {
              if (await send('/practices/' + id + '/withdraw')) nav('/practices', { replace: true })
            }}
          >
            {t('确认撤回', 'Confirm withdrawal')}
          </button>
        </Dialog>
      )}
    </section>
  )
}

export function Practices() {
  const { s, t } = useStore()
  const [params] = useSearchParams()
  const author = params.get('author') || undefined
  const [query, setQuery] = useState(params.get('q') ?? '')
  const [conditions, setConditions] = useState('')
  const [filter, setFilter] = useState({ query, conditions, offset: 0 })
  const [data, show] = useState<{ practices: Practice[]; nextOffset: number | null }>()
  const [error, fail] = useState('')
  useEffect(() => {
    let live = true
    show(undefined)
    fail('')
    request<typeof data>('/practices/search', { ...filter, author })
      .then((r) => {
        if (live) show(r)
      })
      .catch((e) => {
        if (live) fail(e.message)
      })
    return () => {
      live = false
    }
  }, [filter, author, s])
  return (
    <div className="stack">
      <Title>
        {t('公开实践', 'Public practices')}
        {author && ' · ' + (s.users.find((u) => u.id === author)?.name ?? author)}
      </Title>
      <small>
        {t(
          '这里保留具体的尝试、失败与局限。相同来源的重复记录不能视为独立验证。',
          'Compare attempts, failures and limits. Repeated reports from the same source are not independent confirmation.',
        )}
      </small>
      <form
        className="stack-sm"
        onSubmit={(e) => {
          e.preventDefault()
          setFilter({ query, conditions, offset: 0 })
        }}
      >
        <input
          type="search"
          maxLength={240}
          placeholder={t('搜索问题或方法', 'Search problem or method')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="row">
          <input
            maxLength={240}
            placeholder={t('优先匹配条件，如夜间、手机', 'Prefer conditions like night or mobile')}
            value={conditions}
            onChange={(e) => setConditions(e.target.value)}
          />
          <button className="btn">
            <Search />
            {t('搜索', 'Search')}
          </button>
        </div>
      </form>
      {!data ? (
        <Loading error={error} />
      ) : !data.practices.length ? (
        <Empty />
      ) : (
        <>
          <PracticeComparison practices={data.practices} conditions={filter.conditions} />
          {data.practices.map((p) => (
            <PracticeCard key={p.id} p={p} />
          ))}
        </>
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
        {data?.nextOffset != null && (
          <button
            className="chip push"
            onClick={() => setFilter({ ...filter, offset: data.nextOffset! })}
          >
            {t('下一页', 'Next')}
          </button>
        )}
      </div>
    </div>
  )
}
