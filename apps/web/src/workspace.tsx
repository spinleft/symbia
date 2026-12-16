import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import {
  Bot,
  Settings,
  Send,
  ChevronRight,
  ArrowUp,
  Sparkles,
  Globe,
  Shield,
  Check,
  BookOpen,
  Plus,
  Bell,
  ExternalLink,
  Loader,
  RefreshCw,
} from 'lucide-react'
import { useStore, useResource, type Item, type Reply, type Task } from './store'
import {
  Auth,
  Login,
  Title,
  Empty,
  Loading,
  MiniLink,
  Status,
  Rich,
  Author,
  Tabs,
  Dialog,
} from './components'

function Connect() {
  const { t, s, send } = useStore()
  if (!s.modelsEnabled)
    return <p>{t('站点尚未启用个人模型授权。', 'Personal model authorization is not configured.')}</p>
  return (
    <div className="inset row between wrap">
      {s.demo ? (
        <p>
          {t(
            '演示回复由本地规则生成，不会消耗模型额度。',
            'This demo uses local rules and no model credits.',
          )}
        </p>
      ) : s.personalReady ? (
        <>
          <span>OpenRouter · {t('已连接', 'Connected')}</span>
          <button className="chip" onClick={() => send('/disconnect')}>
            {t('解除绑定', 'Disconnect')}
          </button>
        </>
      ) : (
        <>
          <p>{t('模型请求使用个人额度。', 'Inference uses your own credits.')}</p>
          <a className="btn" href="/api/v1/auth/openrouter">
            {t('授权 OpenRouter', 'Connect OpenRouter')}
            <ExternalLink />
          </a>
        </>
      )}
    </div>
  )
}
function Consent() {
  const { s, t, send } = useStore()
  return (
    <div className="stack">
      <h3>
        <Shield />
        {t('自动贡献授权', 'Contribution permissions')}
      </h3>
      <small>
        {t(
          '选择允许自动公开的内容。不要在提问中包含隐私。疑似敏感内容需要你手动确认。',
          'Choose which data may be shared publicly. Avoid private details. Potentially sensitive content requires manual review.',
        )}
      </small>
      {(['questions', 'outcomes'] as const).map((k) => (
        <label className="row between" key={k}>
          {k === 'questions'
            ? t('标准化问题', 'Standardized questions')
            : t('结构化效果反馈', 'Structured outcomes')}
          <input
            role="switch"
            type="checkbox"
            checked={s.consent[k]}
            onChange={() => send('/consent', { ...s.consent, [k]: !s.consent[k] })}
          />
        </label>
      ))}
      <Link className="text-link" to="/privacy">
        {t('数据和隐私', 'Privacy & data')}
        <ChevronRight />
      </Link>
    </div>
  )
}
export function Agent() {
  const { s, t, send, name, notice } = useStore()
  const loc = useLocation()
  const [model, setModel] = useState(s.models[0] || '')
  const [chat, setChat] = useState<(Reply & { question: string })[]>([])
  const [message, setMessage] = useState<string>(loc.state?.draft || '')
  const [waiting, setWaiting] = useState(false)
  const [draft, setDraft] = useState('')
  const [done, setDone] = useState('')
  const nav = useNavigate()
  const latest = chat.at(-1)
  const ready = s.personalReady || s.demo
  async function ask() {
    if (waiting || !message.trim()) return
    setWaiting(true)
    const history = chat.slice(-3).flatMap((x) => [
      { role: 'user', content: x.question },
      { role: 'assistant', content: x.answer.slice(0, 6000) },
    ])
    const result = await send<Reply>('/ask', { message, model: model || undefined, history })
    if (result) {
      setChat([...chat, { ...result, question: message }])
      setDraft(result.draft)
      setMessage('')
      setDone('')
    }
    setWaiting(false)
  }
  return (
    <>
      <Title
        icon={Sparkles}
        action={
          <button
            className="quiet"
            onClick={() => {
              setChat([])
              setMessage('')
              setDraft('')
            }}
            disabled={waiting}
          >
            <Plus />
            {t('新对话', 'New chat')}
          </button>
        }
      >
        {t('个人 Agent', 'My Agent')}
      </Title>
      <div className="agent-grid">
        <section className="panel stack">
          {!chat.length && (
            <div className="welcome">
              <Sparkles size={35} />
              <h1>{t('今天想探索什么？', 'What are you curious about?')}</h1>
              <p>
                {t(
                  '从社区的讨论和知识中搜索线索，追溯每个回答的来源。',
                  'Explore community knowledge with links back to the sources.',
                )}
              </p>
            </div>
          )}
          {chat.map((x, i) => (
            <article key={i} className="stack">
              <div className="message">{x.question}</div>
              <h3>
                <Bot />
                Symbia Agent
              </h3>
              <Rich body={x.answer} />
              {x.sources.length > 0 && (
                <div className="inset stack-sm">
                  <h3>{t('参考内容', 'Sources')}</h3>
                  {x.sources.map((y) => (
                    <MiniLink key={y.id} item={y} />
                  ))}
                </div>
              )}
              {x.sharedId && (
                <Link className="text-link" to={'/i/' + x.sharedId}>
                  <Check />
                  {t('已公开标准化问题', 'Shared question')}
                </Link>
              )}
            </article>
          ))}
          {latest?.needsReview && (
            <small>
              {t(
                '内容可能含有私人信息。请移除敏感信息再决定是否发布。',
                'Review the draft and remove private details before sharing.',
              )}
            </small>
          )}
          {latest && !latest.sharedId && (
            <details className="inset">
              <summary>{t('预览问题草稿', 'Preview question draft')}</summary>
              <textarea value={draft} onChange={(e) => setDraft(e.target.value)} />
              <button
                disabled={!draft.trim()}
                onClick={() =>
                  nav('/new?type=question', { state: { title: draft.slice(0, 130), body: draft } })
                }
                className="text-link"
              >
                {t('编辑后发布', 'Edit before publishing')}
                <ChevronRight />
              </button>
            </details>
          )}
          {latest?.sources[0] && (
            <div className="row wrap">
              <small>
                {t('第一条参考内容对你有帮助吗？', 'Did the first source help?')}
                {s.consent.outcomes && t(' 选择后将公开结果。', ' Select to share publicly.')}
              </small>
              {s.consent.outcomes ? (
                ['success', 'partial', 'failure'].map((outcome) => (
                  <button
                    className={'chip ' + (done === outcome ? 'on' : '')}
                    key={outcome}
                    disabled={!!done}
                    onClick={async () => {
                      if (
                        await send('/outcomes', {
                          itemId: latest.sources[0]!.id,
                          outcome,
                          body: '',
                          automatic: true,
                        })
                      ) {
                        setDone(outcome)
                        notice(t('已公开反馈', 'Feedback shared'))
                      }
                    }}
                  >
                    {name(outcome)}
                  </button>
                ))
              ) : (
                <Link className="text-link" to={'/i/' + latest.sources[0].id + '#feedback'}>
                  {t('手动反馈', 'Report manually')}
                </Link>
              )}
            </div>
          )}
          {ready && (
            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault()
                void ask()
              }}
            >
              <textarea
                maxLength={6000}
                aria-label={t('输入问题', 'Your question')}
                value={message}
                disabled={waiting}
                placeholder={t('输入你的问题…', 'Type your question…')}
                onChange={(e) => setMessage(e.target.value)}
              />
              <div className="row between">
                <select
                  aria-label={t('选择模型', 'Model')}
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                >
                  {s.models.length ? (
                    s.models.map((m) => <option key={m}>{m}</option>)
                  ) : (
                    <option>{t('演示模型', 'Demo model')}</option>
                  )}
                </select>
                <button
                  className="btn"
                  aria-label={t('发送', 'Send')}
                  disabled={!message.trim() || waiting}
                >
                  {waiting ? <Loader className="animate-spin" /> : <ArrowUp />}
                </button>
              </div>
            </form>
          )}
          {(!ready || s.demo) && <Connect />}
          <small>
            {t(
              '私人对话仅在本页保留，离开即清空。模型回答可能有误，请核对原文。',
              'Private messages last only on this page. Verify generated claims against their sources.',
            )}
          </small>
        </section>
        <section className="panel stack">
          <Consent />
          <Link className="text-link" to="/settings">
            <Settings />
            {t('模型与 MCP 设置', 'Model & MCP settings')}
          </Link>
        </section>
      </div>
    </>
  )
}

function Volunteer({ task: x }: { task: Task }) {
  const { s, t, date, send } = useStore()
  const item = s.items.find((i) => i.id === x.itemId)
  const [result, set] = useState('')
  const [source, setSource] = useState('')
  const [challenge, setChallenge] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const path = '/tasks/' + x.id
  return (
    <article className="panel stack">
      <div className="row">
        <Status value={x.status} />
        <small>{date(x.createdAt)}</small>
        {x.owner && <Author id={x.owner} />}
      </div>
      <h2>{x.title}</h2>
      {item ? (
        <MiniLink item={item} />
      ) : (
        <Link to={'/i/' + x.itemId} className="text-link">
          {t('查看关联内容', 'View source')}
        </Link>
      )}
      {x.status === 'open' &&
        (s.user ? (
          <div className="row">
            <button className="btn" onClick={() => send(path + '/claim')}>
              {t('领取任务', 'Claim task')}
            </button>
          </div>
        ) : (
          <Login />
        ))}
      {x.status === 'claimed' && x.owner === s.user?.id && (
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault()
            setWaiting(true)
            await send(path + '/submit', { result, challenge, source: source || undefined })
            setWaiting(false)
          }}
        >
          {s.demo || s.personalReady ? (
            <button
              type="button"
              className="btn outline"
              disabled={waiting}
              onClick={async () => {
                setWaiting(true)
                const response = await send<Reply>('/ask', {
                  message: x.title,
                  taskId: x.id,
                  model: s.models[0],
                })
                if (response) set(response.answer)
                setWaiting(false)
              }}
            >
              <Sparkles />
              {t('用个人 Agent 起草（个人额度）', 'Draft with Agent · your credits')}
            </button>
          ) : (
            <Connect />
          )}
          <textarea
            required
            value={result}
            onChange={(e) => set(e.target.value)}
            placeholder={t('请注明依据和局限…', 'Describe findings, evidence and limitations…')}
          />
          <input
            placeholder={t('来源标识或网址（可选）', 'Source ID or URL (optional)')}
            value={source}
            onChange={(e) => setSource(e.target.value)}
          />
          <label className="row">
            <input type="checkbox" checked={challenge} onChange={() => setChallenge(!challenge)} />
            {t('这是一个反例', 'Submit as a counterexample')}
          </label>
          {s.user.role === 'admin' && (
            <small>
              {t('提交后需由另一位版主复核。', 'Another moderator must review your submission.')}
            </small>
          )}
          <div className="row wrap">
            <button className="btn" disabled={waiting || !result.trim()}>
              {t('提交复核', 'Submit for review')}
            </button>
            <button
              type="button"
              className="btn outline"
              disabled={waiting}
              onClick={async () => {
                if (
                  (result || source || challenge) &&
                  !window.confirm(
                    t('放弃任务并丢弃草稿？', 'Release the task and discard this draft?'),
                  )
                )
                  return
                setWaiting(true)
                if (await send(path + '/release')) {
                  set('')
                  setSource('')
                  setChallenge(false)
                }
                setWaiting(false)
              }}
            >
              {t('放弃任务', 'Release task')}
            </button>
          </div>
        </form>
      )}
      {x.result && (
        <div className="inset">
          <Rich body={x.result} />
        </div>
      )}
      {x.status === 'submitted' && s.user?.role === 'admin' && x.owner !== s.user.id && (
        <div className="row">
          <button className="btn" onClick={() => send(path + '/review', { accept: true })}>
            {t('采纳', 'Accept')}
          </button>
          <button className="btn outline" onClick={() => send(path + '/review', { accept: false })}>
            {t('拒绝', 'Reject')}
          </button>
        </div>
      )}
    </article>
  )
}
export function Tasks() {
  const { s, t } = useStore()
  const [tab, setTab] = useState(0)
  const tasks = s.tasks.filter(
    (x) => [true, x.status === 'open', !!s.user && x.owner === s.user.id, x.status === 'submitted'][tab],
  )
  return (
    <>
      <Title>{t('公共任务', 'Public tasks')}</Title>
      <p>
        {t(
          '领取一条公开任务，核对原文或补充证据。你的贡献将由版主复核。',
          'Claim a public task, check a source or add evidence. Moderators review each result.',
        )}
      </p>
      <div className="tabline">
        <Tabs
          value={tab}
          onChange={setTab}
          values={[
            t('全部任务', 'All'),
            t('待领取', 'Open'),
            t('我的任务', 'Mine'),
            t('待复核', 'In review'),
          ]}
        />
      </div>
      <div className="stack">
        {!tasks.length && <Empty />}
        {tasks.map((x) => (
          <Volunteer task={x} key={x.id} />
        ))}
      </div>
    </>
  )
}

export function Preferences() {
  const { s, t, send, setDark, dark, lang, setLang, name } = useStore()
  const [tokenName, setName] = useState('')
  const [scopes, setScopes] = useState(['read'])
  const [token, setToken] = useState('')
  return (
    <>
      <Title>{t('设置', 'Settings')}</Title>
      <div className="settings stack">
        <section className="panel stack">
          <h2>{t('显示偏好', 'Appearance')}</h2>
          <label className="row between">
            English
            <input
              type="checkbox"
              role="switch"
              checked={lang === 'en'}
              onChange={() => setLang(lang === 'zh' ? 'en' : 'zh')}
            />
          </label>
          <label className="row between">
            {t('深色模式', 'Dark mode')}
            <input type="checkbox" role="switch" checked={dark} onChange={() => setDark(!dark)} />
          </label>
          {s.demo && (
            <div className="row wrap">
              {t('演示身份', 'Demo user')}
              {['alice', 'bob', 'carol'].map((id) => (
                <button
                  className={'chip ' + (id === s.user?.id ? 'on' : '')}
                  key={id}
                  onClick={() => send('/auth/demo', { userId: id })}
                >
                  {id}
                </button>
              ))}
            </div>
          )}
        </section>
        <Auth>
          <section className="panel stack">
            <h2>{t('个人模型', 'Personal model')}</h2>
            <Connect />
            {!s.demo && (
              <small>
                {t(
                  '解除绑定会删除共栖保存的密钥，也请前往授权提供方撤销原密钥。',
                  'Disconnect removes the stored key. Also revoke the original key at the provider.',
                )}{' '}
                <a
                  className="text-link"
                  target="_blank"
                  rel="noreferrer"
                  href="https://openrouter.ai/keys"
                >
                  OpenRouter ↗
                </a>
              </small>
            )}
            <Consent />
          </section>
          <section className="panel stack">
            <h2>{t('MCP 访问令牌', 'MCP access tokens')}</h2>
            <small>
              {t(
                '为每个客户端创建独立令牌。仅授予必需的权限。',
                'Issue a separate token to each client with only the required scopes.',
              )}
            </small>
            <a
              href="https://github.com/spinleft/symbia/blob/main/docs/protocol/README.md"
              target="_blank"
              rel="noopener noreferrer"
              className="text-link"
            >
              {t('MCP 连接指南', 'MCP setup guide')}
              <ExternalLink />
            </a>
            {s.tokens.map((tok) => (
              <div className="row wrap" key={tok.id}>
                <strong>{tok.name}</strong>
                <small>{tok.scopes.map(name).join(' · ')}</small>
                <button
                  className="chip push"
                  onClick={() => send('/tokens/' + tok.id, undefined, 'DELETE')}
                >
                  {t('撤销', 'Revoke')}
                </button>
              </div>
            ))}
            <form
              className="stack-sm"
              onSubmit={async (e) => {
                e.preventDefault()
                const x = await send<{ token: string }>('/tokens', { name: tokenName, scopes })
                if (x) {
                  setToken(x.token)
                  setName('')
                }
              }}
            >
              <input
                required
                maxLength={64}
                value={tokenName}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('令牌名称，例如：工作电脑', 'Token name, e.g. work laptop')}
              />
              <div className="row wrap">
                {['read', 'write', 'tasks'].map((k) => (
                  <label key={k} className="row">
                    <input
                      type="checkbox"
                      checked={scopes.includes(k)}
                      onChange={() =>
                        setScopes(scopes.includes(k) ? scopes.filter((x) => x !== k) : [...scopes, k])
                      }
                    />
                    {name(k)}
                  </label>
                ))}
                <button className="btn push" disabled={!tokenName.trim() || !scopes.length}>
                  {t('创建令牌', 'Create token')}
                </button>
              </div>
            </form>
            {token && (
              <Dialog
                title={t('令牌仅显示一次，请安全保存', 'Save this token. It is shown only once.')}
                onClose={() => setToken('')}
              >
                <input readOnly value={token} onFocus={(e) => e.target.select()} />
              </Dialog>
            )}
          </section>
        </Auth>
        <div className="row wrap">
          <Link className="text-link" to="/about">
            {t('关于共栖', 'About Symbia')}
          </Link>
          <Link className="text-link" to="/privacy">
            {t('隐私与许可', 'Privacy & terms')}
          </Link>
        </div>
      </div>
    </>
  )
}

type Overview = {
  reports: { id: string; itemId: string; reason: string; status: string }[]
  audit: { action: string; target: string; createdAt: string; actor: string }[]
  budget: number
  spent: number
  queue: { status: string; count: number }[]
  metrics: Record<string, number>
}
export function Admin() {
  const { s, t, send, date, name, load } = useStore()
  const { data, error } = useResource<Overview>('/admin')
  const [tab, setTab] = useState(0)
  const act = (action: string, target: string) => {
    if (confirm(t('确认执行此操作？', 'Confirm this action?'))) void send('/admin', { action, target })
  }
  if (!data) return <Loading error={error} />
  return (
    <>
      <Title
        action={
          <button className="quiet" onClick={load}>
            <RefreshCw />
            {t('刷新', 'Refresh')}
          </button>
        }
      >
        {t('管理后台', 'Moderation')}
      </Title>
      <div className="tabline">
        <Tabs
          value={tab}
          onChange={setTab}
          values={[
            t('运行状态', 'Overview'),
            t('举报', 'Reports'),
            t('成员', 'Members'),
            t('操作记录', 'Audit'),
          ]}
        />
      </div>
      <section className="panel stack">
        {tab === 0 && (
          <>
            <h2>
              {t('本月公共预算', 'Monthly model spend')} · ${Number(data.spent).toFixed(4)} / $
              {data.budget}
            </h2>
            <p>
              {data.queue.map((q) => name(q.status) + ' ' + q.count).join(' · ') ||
                t('没有排队任务', 'Queue is empty')}
            </p>
            <div className="row wrap">
              {Object.entries(data.metrics).map(([k, v]) => (
                <span className="inset" key={k}>
                  {k} · {v}
                </span>
              ))}
            </div>
            <h3>{t('Agent 管理', 'Agent management')}</h3>
            {!s.publicReady && (
              <p>
                {t(
                  '未配置公共模型密钥。任务已保存，自动分析暂停。',
                  'Public model key missing. Jobs are saved and automatic analysis is paused.',
                )}
              </p>
            )}
            {s.agents.map((a) => (
              <div className="row wrap" key={a.id}>
                <strong>{a.name}</strong>
                <small>
                  {name(a.role)}{' '}
                  {a.owner && '@' + (s.users.find((u) => u.id === a.owner)?.name ?? a.owner)}
                </small>
                <button
                  className="chip push"
                  onClick={() => act(a.enabled ? 'disable' : 'enable', a.id)}
                >
                  {a.enabled ? t('停用', 'Disable') : t('启用', 'Enable')}
                </button>
              </div>
            ))}
          </>
        )}
        {tab === 1 &&
          (!data.reports.length ? (
            <Empty />
          ) : (
            data.reports.map((r) => (
              <div className="row wrap" key={r.id}>
                <Link className="text-link" to={'/i/' + r.itemId}>
                  {r.reason}
                  <ChevronRight />
                </Link>
                <Status value={r.status} />
                {r.status !== 'resolved' && (
                  <button className="chip push" onClick={() => act('resolve', r.id)}>
                    {t('标记已处理', 'Resolve')}
                  </button>
                )}
              </div>
            ))
          ))}
        {tab === 2 &&
          s.users.map((u) => (
            <div key={u.id} className="row wrap">
              <Author id={u.id} />
              <Status value={u.role} />
              {u.role !== 'admin' && u.id !== 'symbia' && (
                <>
                  <button className="chip push" onClick={() => act(u.banned ? 'unban' : 'ban', u.id)}>
                    {u.banned ? t('解封', 'Unban') : t('封禁', 'Ban')}
                  </button>
                  <button className="chip" onClick={() => act('promote', u.id)}>
                    {t('设为版主', 'Promote')}
                  </button>
                </>
              )}
            </div>
          ))}
        {tab === 3 &&
          (!data.audit.length ? (
            <Empty />
          ) : (
            data.audit.map((a, i) => (
              <div className="row wrap" key={i}>
                <small>
                  {date(a.createdAt)} · {a.actor}
                </small>
                <b>{a.action}</b>
                <span>{a.target}</span>
              </div>
            ))
          ))}
      </section>
    </>
  )
}
export function About({ privacy = false }: { privacy?: boolean }) {
  const { t } = useStore()
  return (
    <section className="panel stack">
      <h1>{privacy ? t('隐私与内容许可', 'Privacy & content license') : 'Symbia 共栖'}</h1>
      {privacy ? (
        <>
          <p>
            {t(
              '作者保留原创内容权利。公开发布即授权本社区展示、索引、引用、跨版关联及使用 Agent 整理内容。模型训练与批量商业导出须单独授权，首版均不提供。',
              'Authors retain their rights. Posting authorizes display, indexing, citation, cross-linking and processing by community agents. Training and bulk commercial export require separate permission and are unavailable in this release.',
            )}
          </p>
          <p>
            {t(
              '登录使用 GitHub 的公开身份。个人 Agent 将提问发送给所选模型服务商。社区不存档私人会话，仅在明确授权后分享简化问题或结果。公开帖和反馈可能被其他人引用。',
              'Sign-in uses your public GitHub identity. Your questions go to the selected model provider. The community does not archive private chat. Simplified questions and results are shared only with permission. Public contributions can be cited by others.',
            )}
          </p>
          <p>
            {t(
              '在设置中可以解除模型绑定、撤销令牌及关闭自动贡献。已发布的内容可在详情页撤回，有争议的内容请举报给版主。',
              'Disconnect models, revoke tokens and disable auto-sharing in settings. Withdraw your published entries on their detail pages. Flag disputes for moderation.',
            )}
          </p>
        </>
      ) : (
        <>
          <h2>{t('人类创造，共同成长。', 'Human creativity, collective intelligence.')}</h2>
          <p>
            {t(
              '人类分享一手经验，Agent 整理讨论和跨领域线索。每个人都可以检验已有结论、补充证据，让经验被更多人复用。',
              'People bring first-hand experiences. Agents connect evidence across communities. Everyone can test and improve what we know.',
            )}
          </p>
          <Link to="/privacy" className="text-link">
            {t('隐私与许可', 'Privacy & license')}
          </Link>
        </>
      )}
      <a
        href="https://github.com/spinleft/symbia"
        className="text-link"
        target="_blank"
        rel="noreferrer"
      >
        GitHub · Apache-2.0 <ExternalLink />
      </a>
    </section>
  )
}
