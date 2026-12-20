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
  Inbox,
} from 'lucide-react'
import { useStore, useResource, type Item, type Reply, type Task } from './store'
import { ExperienceSettings } from './experiences'
import { ConnectionSettings, modelChoices } from './connections'
import { PersonalRuns, PublicRuns, type ModelRun } from './model-runs'
import { formatUsage, type BudgetUnit } from './usage'
import { StartAttemptButton } from './attempts'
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

function Connect({ settings = false }: { settings?: boolean }) {
  const { t, s, send } = useStore()
  const managed = s.connections.find((c) => c.managed)
  if (managed && !settings && !managed.ready)
    return (
      <Link className="text-link" to="/settings">
        <Settings />
        {t('个人模型已停用，前往设置启用', 'Personal model disabled. Enable it in settings')}
      </Link>
    )
  if (managed && !s.modelProviders.length) return null
  if (!s.modelsEnabled)
    return (
      <p>{t('站点尚未启用个人模型授权。', 'Personal model authorization is not configured.')}</p>
    )
  return (
    <div className="inset row between wrap">
      {s.demo ? (
        <p>
          {t(
            '演示回复由本地规则生成，不会消耗模型额度。',
            'This demo uses local rules and no model credits.',
          )}
        </p>
      ) : s.connections.some((c) => c.id === 'openrouter' && c.ready) ? (
        <>
          <span>OpenRouter · {t('已连接', 'Connected')}</span>
          <button className="chip" onClick={() => send('/disconnect')}>
            {t('解除绑定', 'Disconnect')}
          </button>
        </>
      ) : (
        <>
          <p>
            {t('OpenRouter 使用你在该平台的余额。', 'OpenRouter uses your OpenRouter balance.')}
          </p>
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
  if (s.experienceMode !== 'manual')
    return (
      <Link className="text-link" to="/experiences">
        <Shield />
        {t('当前模式已关闭自动公开', 'Automatic sharing is disabled in this mode')}
      </Link>
    )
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
// The selected connection is pinned for the whole conversation. Revocation must
// never silently send the history to a different endpoint.
function usePersonalModel() {
  const { s, t } = useStore()
  const choices = modelChoices(s.connections)
  const [selected, select] = useState(choices[0]?.id)
  const current = selected ? choices.find((c) => c.id === selected) : choices[0]
  const connection = current?.connection
  const provider = s.modelProviders.find((p) => p.id === connection?.provider)
  const destination = connection?.managed
    ? connection.name + ' · ' + connection.host
    : provider && provider.name + ' · ' + new URL(provider.endpoint).host
  const exhausted =
    connection?.managed && connection.monthlyLimit - connection.spent < connection.reservation
  return {
    ready: !!current && !exhausted,
    unavailable: !current,
    disclosure: destination && (
      <small>
        {t('使用个人额度，发送至', 'Personal credits · Sent to')} {destination}
        {connection?.monthlyLimit != null && (
          <>
            {' '}
            · {t('本月已用及预留', 'This month including reservations')}{' '}
            {formatUsage(connection.spent, connection.unit, t, connection.monthlyLimit)}
          </>
        )}
        {connection?.managed && (
          <>
            {' '}
            · {t('每次预留', 'Reserved per call')}{' '}
            {formatUsage(connection.reservation, connection.unit, t)}
            {exhausted && (
              <span className="caution block" role="status">
                {t(
                  '本月个人额度不足以再次调用。',
                  'Not enough personal budget for another call this month.',
                )}
              </span>
            )}
          </>
        )}
      </small>
    ),
    pin: () => current && select(current.id),
    fields: current && {
      connectionId: current.connection.id,
      model: current.model,
      ...(connection?.managed && { settingsVersion: connection.settingsVersion }),
    },
    picker: (disabled: boolean) => (
      <select
        aria-label={t('选择模型', 'Model')}
        disabled={disabled}
        value={current?.id ?? ''}
        onChange={(e) => select(e.target.value)}
      >
        {!current && (
          <option value="">{t('连接已失效，请重新选择', 'Connection unavailable')}</option>
        )}
        {choices.map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
      </select>
    ),
  }
}

export function Agent() {
  const { s, t, send, name, notice } = useStore()
  const loc = useLocation()
  const model = usePersonalModel()
  const [chat, setChat] = useState<(Reply & { question: string })[]>([])
  const [message, setMessage] = useState<string>(loc.state?.draft || '')
  const [waiting, setWaiting] = useState(false)
  const [temporary, setTemporary] = useState(false)
  const [focus, setFocus] = useState<string | undefined>(loc.state?.itemId)
  const [recall, setRecall] = useState(false)
  const noSharing = temporary || recall || !!focus
  const [draft, setDraft] = useState('')
  const [done, setDone] = useState('')
  const [tested, setTested] = useState(false)
  const [targetId, setTargetId] = useState('')
  const nav = useNavigate()
  const latest = chat.at(-1)
  const target = latest?.sources.find((s) => s.id === targetId)
  const ready = model.ready
  async function ask() {
    if (waiting || !message.trim() || !ready) return
    model.pin()
    setWaiting(true)
    const history = chat.slice(-3).flatMap((x) => [
      { role: 'user', content: x.question },
      { role: 'assistant', content: x.answer.slice(0, 6000) },
    ])
    const result = await send<Reply>('/ask', {
      message,
      ...model.fields,
      history,
      temporary,
      itemId: focus,
      answerId: focus ? loc.state?.answerId : undefined,
      useExperiences: recall,
    })
    if (result) {
      setChat([...chat, { ...result, question: message }])
      setDraft(result.draft)
      setMessage('')
      setDone('')
      setTested(false)
      setTargetId(result.sources.length === 1 ? result.sources[0].id : '')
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
              setTemporary(false)
              setFocus(undefined)
              setRecall(false)
              nav('/agent', { replace: true, state: null })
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
      <nav className="row wrap" aria-label={t('问答方式', 'Ways to ask')}>
        <Link className="chip" to="/explore">
          {t('查资料', 'Find resources')}
        </Link>
        <Link className="chip" to="/ask">
          {t('请社区一起解答', 'Ask the community')}
        </Link>
        <span className="chip on" aria-current="page">
          {t('问我的 Agent', 'Ask my Agent')}
        </span>
        <Link className="text-link push" to="/attempts">
          {t('我的尝试', 'My attempts')}
        </Link>
      </nav>
      <div className="agent-grid">
        <section className="panel stack">
          <label className="row between">
            {t('临时会话 · 不保存经验或自动公开', 'Temporary chat · no capture or auto-sharing')}
            <input
              type="checkbox"
              role="switch"
              checked={temporary}
              disabled={waiting || chat.length > 0}
              onChange={(e) => {
                setTemporary(e.target.checked)
                if (e.target.checked) setRecall(false)
              }}
            />
          </label>
          {focus && (
            <Link
              className="inset stack-sm"
              to={loc.state?.answerId ? '/answers/' + loc.state.answerId : '/i/' + focus}
            >
              <small>
                {loc.state?.answerId
                  ? t('正在讨论这份公开解答', 'Discussing this public answer')
                  : t('正在讨论', 'Discussing')}
              </small>
              <strong>{loc.state?.title ?? s.items.find((i) => i.id === focus)?.title} ↗</strong>
            </Link>
          )}
          {!temporary && (
            <label className="row">
              <input
                type="checkbox"
                checked={recall}
                disabled={waiting || !!chat.length}
                onChange={(e) => setRecall(e.target.checked)}
              />
              {t(
                '本次参考我的私密经验（每次提问最多 3 条会发送给所选模型）',
                'Use my private notes for this chat (up to 3 per message sent to the selected model)',
              )}
            </label>
          )}
          {noSharing && (
            <small>
              {t('此对话不会自动保存或公开。', 'Auto-save and sharing are off for this chat.')}
            </small>
          )}
          {!chat.length && !focus && (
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
              {x.experienceSaved && (
                <Link className="text-link" to="/experiences">
                  <Check />
                  {t('摘要已存入个人经验库', 'Summary saved privately')}
                </Link>
              )}
              {x.experienceSaveFailed && (
                <small role="status">
                  {t(
                    '经验未保存，请检查保存方式或稍后手动记录。',
                    'Summary not saved. Check your settings or save manually later.',
                  )}
                </small>
              )}
              {x.sources.length > 0 && (
                <div className="inset stack-sm">
                  <h3>{t('参考内容', 'Sources')}</h3>
                  {x.sources.map((y, index) => (
                    <div className="stack-sm" key={y.id}>
                      <div className="row wrap">
                        <small>
                          [{index + 1}] · v{y.version}
                        </small>
                        <MiniLink item={y} />
                      </div>
                      {y.conditions && <small>{y.conditions}</small>}
                      {!temporary && y.type !== 'question' && <StartAttemptButton item={y} />}
                    </div>
                  ))}
                </div>
              )}
              {!!x.practiceSources.length && (
                <div className="stack-sm">
                  <h3>{t('参考实践', 'Practice reports')}</h3>
                  {x.practiceSources.map((p) => (
                    <Link className="text-link" key={p.id} to={'/p/' + p.id}>
                      {p.title} ↗
                    </Link>
                  ))}
                </div>
              )}
              {recall && (
                <small>
                  {t('本次参考的私密经验', 'Private notes used')} · {x.privateCount}
                </small>
              )}
              {x.sharedId && (
                <Link className="text-link" to={'/i/' + x.sharedId}>
                  <Check />
                  {t('已公开标准化问题', 'Shared question')}
                </Link>
              )}
            </article>
          ))}
          {!noSharing && latest?.needsReview && (
            <small>
              {t(
                '内容可能含有私人信息。请移除敏感信息再决定是否发布。',
                'Review the draft and remove private details before sharing.',
              )}
            </small>
          )}
          {!noSharing && latest && !latest.sharedId && (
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
          {!noSharing && !!latest?.sources.length && (
            <div className="row wrap">
              <label style={{ maxWidth: '100%' }}>
                {t('我实际试过的内容', 'Source I tried')}
                <select
                  value={targetId}
                  onChange={(event) => {
                    setTargetId(event.target.value)
                    setTested(false)
                    setDone('')
                  }}
                >
                  <option value="">{t('选择引用', 'Choose a source')}</option>
                  {latest.sources.map((s, i) => (
                    <option key={s.id} value={s.id}>
                      [{i + 1}] {s.title} · v{s.version}
                    </option>
                  ))}
                </select>
              </label>
              {target && (
                <>
                  <small>
                    {t('记录实际尝试的效果', 'Report a real attempt')} · {target.title}
                    {s.consent.outcomes &&
                      t(
                        ' 将公开你的署名、试用版本和结果。',
                        ' Shares your name, tried version and outcome.',
                      )}
                  </small>
                  {s.consent.outcomes && (
                    <label className="row">
                      <input
                        type="checkbox"
                        checked={tested}
                        onChange={(e) => setTested(e.target.checked)}
                      />
                      {t('我已实际尝试', 'I tried this myself')} v{target.version}
                    </label>
                  )}
                  {s.consent.outcomes
                    ? ['success', 'partial', 'failure'].map((outcome) => (
                        <button
                          className={'chip ' + (done === outcome ? 'on' : '')}
                          key={outcome}
                          disabled={!tested || !!done}
                          onClick={async () => {
                            setDone('pending')
                            const ok = await send('/outcomes', {
                              itemId: target.id,
                              outcome,
                              body: '',
                              usedVersion: target.version,
                              expectedVersion: target.version,
                              confirmed: true,
                            })
                            setDone(ok ? outcome : '')
                            if (ok) notice(t('已公开反馈', 'Feedback shared'))
                          }}
                        >
                          {t('公开', 'Share')} · {name(outcome)}
                        </button>
                      ))
                    : null}
                  <Link
                    className="text-link"
                    to={'/i/' + target.id + '#feedback'}
                    state={{ triedVersion: target.version }}
                  >
                    {t('手动反馈', 'Report manually')}
                  </Link>
                </>
              )}
            </div>
          )}
          {s.personalReady && (
            <form
              className="composer chat-form"
              onSubmit={(e) => {
                e.preventDefault()
                void ask()
              }}
            >
              {model.disclosure}
              <textarea
                maxLength={6000}
                aria-label={t('输入问题', 'Your question')}
                value={message}
                disabled={waiting}
                placeholder={t('输入你的问题…', 'Type your question…')}
                onChange={(e) => setMessage(e.target.value)}
              />
              <div className="row between">
                {model.picker(waiting || !!chat.length)}
                <button
                  className="btn"
                  aria-label={t('发送', 'Send')}
                  disabled={!ready || !message.trim() || waiting}
                >
                  {waiting ? <Loader className="animate-spin" /> : <ArrowUp />}
                </button>
              </div>
            </form>
          )}
          {(!s.personalReady || s.demo) && <Connect />}
          {model.unavailable && s.personalReady && (
            <p role="status">
              {t(
                '原连接不可用，请开启新对话并选择连接。',
                'This connection is unavailable. Start a new chat to choose another.',
              )}
            </p>
          )}
          <small>
            {t(
              '离开本页会清空对话。模型服务仍会处理消息。请核对生成内容。',
              'Leaving clears the chat. Your model provider still processes messages. Verify generated claims.',
            )}
          </small>
        </section>
        <section className="panel stack">
          <Link className="text-link" to="/experiences">
            <BookOpen />
            {t('个人经验库', 'My experiences')}
          </Link>
          <small>
            {noSharing || s.experienceMode !== 'private'
              ? t('本次不会自动保存经验。', 'Auto-save is off for this chat.')
              : t(
                  '会自动保存亲身尝试的私密摘要。',
                  'First-hand attempts can be summarized and saved privately.',
                )}
          </small>
          {!noSharing && <Consent />}
          <Link className="text-link" to="/automations">
            <Inbox />
            {t('自动化与待审稿', 'Automations and inbox')}
          </Link>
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
  const model = usePersonalModel()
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
            <>
              {model.picker(waiting)}
              {model.disclosure}
              <button
                type="button"
                className="btn outline"
                disabled={waiting || !model.ready}
                onClick={async () => {
                  setWaiting(true)
                  const response = await send<Reply>('/ask', {
                    message: x.title,
                    taskId: x.id,
                    ...model.fields,
                  })
                  if (response) set(response.answer)
                  setWaiting(false)
                }}
              >
                <Sparkles />
                {t('用个人 Agent 起草（个人额度）', 'Draft with Agent · your credits')}
              </button>
            </>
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
    (x) =>
      [true, x.status === 'open', !!s.user && x.owner === s.user.id, x.status === 'submitted'][tab],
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
          <Link className="text-link" to="/experiences">
            <BookOpen />
            {t('打开个人经验库', 'Open my library')}
          </Link>
          <ExperienceSettings />
          <section className="panel stack">
            <h2>{t('个人模型', 'Personal model')}</h2>
            <ConnectionSettings />
            <Connect settings />
            {s.connections.some((c) => c.id === 'openrouter') && (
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
            <PersonalRuns key={s.user?.id} />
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
                {[
                  'read',
                  'write',
                  'tasks',
                  'experience:read',
                  'experience:write',
                  'attempt:read',
                  'attempt:write',
                ].map((k) => (
                  <label key={k} className="row">
                    <input
                      type="checkbox"
                      checked={scopes.includes(k)}
                      onChange={() =>
                        setScopes(
                          scopes.includes(k) ? scopes.filter((x) => x !== k) : [...scopes, k],
                        )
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
  runs: ModelRun[]
  reports: { id: string; itemId: string; reason: string; status: string }[]
  audit: { action: string; target: string; createdAt: string; actor: string }[]
  budgetUnit: BudgetUnit
  reservation: number
  budget: number
  spent: number
  answerSpent: number
  answerBudget: number
  queue: { status: string; count: number }[]
  metrics: Record<string, number>
}
export function Admin() {
  const { s, t, send, date, name, load } = useStore()
  const { data, error } = useResource<Overview>('/admin')
  const [tab, setTab] = useState(0)
  const act = (action: string, target: string) => {
    if (confirm(t('确认执行此操作？', 'Confirm this action?')))
      void send('/admin', { action, target })
  }
  if (!data) return <Loading error={error} />
  const reserve = formatUsage(data.reservation, data.budgetUnit, t)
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
            <section className="stack-sm" aria-labelledby="public-budget">
              <h2 id="public-budget">{t('本月公共预算', 'Monthly public model budget')}</h2>
              <div className="row between wrap">
                {t('已用及预留', 'Used and reserved')}
                <strong>{formatUsage(data.spent, data.budgetUnit, t, data.budget)}</strong>
              </div>
              <div className="row between wrap">
                {t('其中公开解答', 'Public answers within total')}
                <strong>
                  {formatUsage(data.answerSpent, data.budgetUnit, t, data.answerBudget)}
                </strong>
              </div>
              <small>
                {t(
                  `每次调用预留 ${reserve}。确认前按预留额度计入预算，确认后按实际用量计算。`,
                  `Each call reserves ${reserve}. The reservation counts toward the budget until confirmed usage replaces it.`,
                )}
              </small>
            </section>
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
            <PublicRuns runs={data.runs} />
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
                  <button
                    className="chip push"
                    onClick={() => act(u.banned ? 'unban' : 'ban', u.id)}
                  >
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
              '使用 GitHub 公开身份登录。消息会发送给所选模型服务商。共栖不归档个人对话。私密摘要与个人尝试保存在站点数据库，只有本人和授权客户端可通过应用读取。站点管理员可接触数据库和备份。公开分享的副本可能被他人引用。',
              'GitHub sign-in uses your public identity. Messages go to the selected model provider. Symbia does not archive chats. With auto-save, private summaries go to the site database. Only you and authorized clients can read them through the app. Operators have database and backup access. Public copies may be cited.',
            )}
          </p>
          <p>
            {t(
              '个人自动化只使用你加入项目的经验、工作步骤和对话选段。本站保存项目、规则和私密草稿，不归档完整会话或附件。启用规则后，所选模型服务商可在你离线时收到项目资料，包括后续变更。你可以暂停或删除规则。发布帖子需另行审核。删除资料不会撤回公开副本，也无法清除第三方记录或已有备份。',
              'Personal automations use the experiences, steps and chat excerpts you add to a project. This site stores projects, rules and private drafts. Full chats and attachments are excluded. Enabled rules can send project material and later changes to your model provider while you are offline. Pause or delete a rule at any time. Posting requires separate review. Deleting material leaves public copies, provider records and existing backups intact.',
            )}
          </p>
          <p>
            {t(
              '社区解答对所有人可见。公开问题先发布，即使模型未能解答也会保留。个人模型不可用时不会自动改用公共额度。',
              'Community answers are public. Submitted questions remain public even if generation fails. Private requests never fall back to community credits.',
            )}
          </p>
          <p>
            {t(
              '普通帖子默认不触发公共 Agent 整理。选择参考私密经验后，每次提问最多将三条相关记录发给所选模型。分享为帖子和公开实践需要分别确认。公开图片会被重新编码，画面内的信息仍可被看到。',
              'Community analysis of new posts is opt-in. Enabling private recall sends up to three relevant records per question to the selected model. Posts and public reports require separate review. Re-encoding public images preserves visible information.',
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
