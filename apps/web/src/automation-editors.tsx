import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, ChevronRight, LockKeyhole, Search } from 'lucide-react'
import type { Experience } from '../../../packages/protocol/index.ts'
import type {
  AutomationState,
  AutomationSource,
  RuleInput,
  RulePreview,
  SourceInput,
} from '../../../packages/protocol/automation.ts'
import { unsafeSummary } from '../../../packages/protocol/experience-safety.ts'
import { Dialog, Loading, Status } from './components'
import { modelChoices } from './connections'
import { TokenLimit, validTokenLimit } from './personal-budget'
import { useExperienceSearch } from './experiences'
import { request, useStore } from './store'
import { formatUsage, usd } from './usage'

export type Project = AutomationState['projects'][number]
export type Rule = AutomationState['rules'][number]
export type Job = AutomationState['jobs'][number]
export type Draft = AutomationState['drafts'][number]

export function useAutomationLabels() {
  const { t, lang } = useStore()
  return {
    kind: {
      experience: t('私密经验', 'Private experience'),
      step: t('工作步骤', 'Work step'),
      chat: t('对话选段', 'Chat excerpt'),
    },
    action: {
      summary: t('经验摘要', 'Experience summary'),
      merge: t('合并建议', 'Merge suggestion'),
      post: t('帖子草稿', 'Post draft'),
      weekly: t('每周回顾', 'Weekly recap'),
    },
    trigger: {
      enabled: t('首次启用', 'Rule enabled'),
      changed: t('项目资料变更', 'Project material changed'),
      weekly: t('每周定时', 'Weekly schedule'),
    },
    stamp: new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format,
  }
}

function localTime(days: number) {
  const when = new Date(Date.now() + days * 86_400_000)
  return new Date(when.getTime() - when.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function Expiry({ value, set }: { value: string; set: (v: string) => void }) {
  const { t } = useStore()
  return (
    <label>
      {t('到期时间', 'Expires')} · {Intl.DateTimeFormat().resolvedOptions().timeZone}
      <input
        required
        type="datetime-local"
        value={value}
        min={localTime(0)}
        max={localTime(365)}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  )
}

export function SourceText({ source }: { source: AutomationSource }) {
  const { t } = useStore()
  const { kind, stamp } = useAutomationLabels()
  return (
    <details className="inset">
      <summary className="row">
        <ChevronRight size={16} />
        <span>
          {kind[source.kind]} · {source.title}
        </span>
      </summary>
      <p className="library-text">{source.body}</p>
      {source.expiresAt && (
        <small>
          {t('到期', 'Expires')} · {stamp(Date.parse(source.expiresAt))}
        </small>
      )}
    </details>
  )
}

export function NewProject({ close }: { close: (id?: string) => void }) {
  const { t, send } = useStore()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const unsafe = unsafeSummary({ title: name, summary: '' })
  return (
    <Dialog title={t('新建私密项目', 'New private project')} onClose={() => !busy && close()}>
      <form
        className="stack"
        autoComplete="off"
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy || !name.trim() || unsafe) return
          setBusy(true)
          const result = await send<{ id: string }>('/projects', { name: name.trim() })
          setBusy(false)
          if (result) close(result.id)
        }}
      >
        <label>
          {t('项目名称', 'Project name')}
          <input
            autoFocus
            required
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('例如，夜景摄影对照实验', 'For example, Night photography')}
          />
        </label>
        {unsafe && <SafetyWarning />}
        <p>
          {t(
            '项目只对你可见。创建后，选择要整理的资料，再预演并启用规则。',
            'Only you can see this project. Add material, then preview a rule before enabling it.',
          )}
        </p>
        <button className="btn push" disabled={busy || !name.trim() || unsafe}>
          {t('创建项目', 'Create project')}
        </button>
      </form>
    </Dialog>
  )
}

export function SafetyWarning() {
  const { t } = useStore()
  return (
    <small role="alert" className="caution">
      {t(
        '请移除凭据、个人路径或联系方式。',
        'Remove credentials, personal paths or contact details.',
      )}
    </small>
  )
}

type Entry = Experience & { id: string }
function ExperiencePicker({ pick }: { pick: (entry: Entry) => void }) {
  const { t, date } = useStore()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState({ query: '', offset: 0 })
  const { page, error } = useExperienceSearch(filter)
  return (
    <>
      <form
        className="row"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault()
          setFilter({ query: query.trim(), offset: 0 })
        }}
      >
        <input
          type="search"
          maxLength={240}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label={t('经验关键词', 'Search private entries')}
          placeholder={t('搜索我的经验', 'Search my experiences')}
        />
        <button className="btn outline" aria-label={t('搜索经验', 'Search experiences')}>
          <Search />
        </button>
      </form>
      {!page ? (
        <Loading error={error} />
      ) : page.experiences.length === 0 ? (
        <Link className="text-link" to="/experiences">
          {t('没有匹配结果，打开经验库', 'No matches. Open your library')} <ArrowRight />
        </Link>
      ) : (
        page.experiences.map((entry) => (
          <button
            key={entry.id}
            className="row between inset text-left"
            onClick={() => pick(entry)}
          >
            <span>
              {entry.title}
              <small className="block">
                {date(entry.createdAt)} · {entry.summary.slice(0, 80)}
              </small>
            </span>
            <ArrowRight size={16} />
          </button>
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
    </>
  )
}

type EditorProps = { project: Project; close: () => void }
export function NewSource({ project, rules, close }: EditorProps & { rules: Rule[] }) {
  const { s, t, send } = useStore()
  const { kind, action, stamp } = useAutomationLabels()
  const [type, setType] = useState<SourceInput['kind']>('experience')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [expiry, setExpiry] = useState(() => localTime(30))
  const [preview, review] = useState<{ input: SourceInput; entry?: Entry }>()
  const [busy, setBusy] = useState(false)
  const unsafe = unsafeSummary({ title, summary: body })
  const active = rules.filter((r) => !r.paused)
  return (
    <Dialog
      title={
        preview ? t('检查项目资料', 'Review material') : t('添加项目资料', 'Add project material')
      }
      onClose={() => !busy && close()}
    >
      <div className="stack-sm">
        <small className="row">
          <LockKeyhole size={15} /> {project.name}
        </small>
        {!preview ? (
          <>
            <label>
              {t('资料类型', 'Source type')}
              <select value={type} onChange={(e) => setType(e.target.value as SourceInput['kind'])}>
                {(['experience', 'step', 'chat'] as const).map((k) => (
                  <option key={k} value={k}>
                    {kind[k]}
                  </option>
                ))}
              </select>
            </label>
            {type === 'experience' ? (
              <ExperiencePicker
                pick={(entry) =>
                  review({ input: { kind: 'experience', experienceId: entry.id }, entry })
                }
              />
            ) : (
              <form
                className="stack-sm"
                autoComplete="off"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (unsafe || !title.trim() || !body.trim()) return
                  review({
                    input: {
                      kind: type,
                      title: title.trim(),
                      body: body.trim(),
                      expiresAt: new Date(expiry).toISOString(),
                      confirmed: true,
                    },
                  })
                }}
              >
                <small>
                  {t(
                    '只粘贴必要选段，去掉身份信息。请勿导入完整会话、临时对话或附件。',
                    'Paste only what you need and remove identifiers. Omit full chats, temporary conversations and attachments.',
                  )}
                </small>
                <label>
                  {t('资料标题', 'Source title')}
                  <input
                    required
                    maxLength={140}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
                <label>
                  {kind[type]}
                  <textarea
                    required
                    rows={5}
                    maxLength={2000}
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                  />
                </label>
                <Expiry value={expiry} set={setExpiry} />
                {unsafe && <SafetyWarning />}
                <button disabled={unsafe || !title.trim() || !body.trim()} className="btn push">
                  {t('预览选段', 'Preview excerpt')}
                </button>
              </form>
            )}
          </>
        ) : (
          <>
            <div className="inset stack-sm">
              <strong>
                {kind[preview.input.kind]} · {preview.entry?.title ?? title.trim()}
              </strong>
              <p className="library-text">{preview.entry?.summary ?? body.trim()}</p>
              {preview.entry && (
                <>
                  <p>{preview.entry.conditions}</p>
                  <Status value={preview.entry.outcome} />
                </>
              )}
            </div>
            {preview.input.kind === 'experience' ? (
              <small>
                {t(
                  '关联经验的标题、结果、摘要和条件。编辑原记录时项目会同步更新。',
                  'This links the title, result, summary and conditions. Later edits update the project too.',
                )}
              </small>
            ) : (
              <small>
                {t(
                  '选段保存在本站。选段和关联草稿将在此时到期',
                  'This site stores the excerpt. It and linked drafts expire on',
                )}{' '}
                · {stamp(Date.parse(preview.input.expiresAt))}
              </small>
            )}
            {active.length > 0 && (
              <div className="stack-sm">
                <strong className="caution">
                  {s.demo
                    ? t('以下演示规则会使用这条资料。', 'These demo rules will use this source.')
                    : t(
                        '加入后，以下规则可能立即将项目资料发给模型并产生费用。',
                        'Adding this material may immediately send project data to these models and incur charges.',
                      )}
                </strong>
                {active.map((r) => (
                  <small key={r.id}>
                    {action[r.action]} · {s.connections.find((c) => c.id === r.connectionId)?.name}{' '}
                    · {r.model}
                  </small>
                ))}
              </div>
            )}
            <div className="row wrap">
              <button className="quiet" disabled={busy} onClick={() => review(undefined)}>
                {t('返回修改', 'Go back')}
              </button>
              <button
                className="btn push"
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  if (await send('/projects/' + project.id + '/sources', preview.input)) close()
                  setBusy(false)
                }}
              >
                {t('确认加入项目', 'Confirm addition')}
              </button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  )
}

export function NewRule({ project, close }: EditorProps) {
  const { s, t, send, notice } = useStore()
  const { action, stamp } = useAutomationLabels()
  const choices = modelChoices(s.connections)
  const [type, setType] = useState<RuleInput['action']>('summary')
  const [modelId, setModel] = useState(choices[0]?.id)
  const [customLimit, setLimit] = useState<string>()
  const [expiry, setExpiry] = useState(() => localTime(30))
  const [busy, setBusy] = useState(false)
  const [preview, review] = useState<{ input: RuleInput; result: RulePreview }>()
  const current = choices.find((c) => c.id === modelId)
  const connection = current?.connection
  const provider = s.modelProviders.find((p) => p.id === connection?.provider)
  const budget =
    customLimit ?? (connection?.managed ? String(connection.monthlyLimit) : s.demo ? '0' : '')
  const valid = connection?.managed
    ? validTokenLimit(budget, connection.reservation, connection.monthlyLimit)
    : !!budget && Number(budget) >= (provider?.maxCost ?? 0) && Number(budget) <= 10000
  const timeZone = preview?.input.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const missing = type === 'merge' && project.sources.length < 2
  const schedule =
    type === 'weekly'
      ? t('每周一上午 9 点', 'Mondays at 09:00') + ' · ' + timeZone
      : t(
          '启用时运行一次，此后每次添加或编辑项目资料时运行。',
          'Runs once when enabled, then whenever material is added or edited.',
        )
  return (
    <Dialog
      title={preview ? t('规则预演', 'Rule preview') : t('新建规则', 'New rule')}
      onClose={() => !busy && close()}
    >
      {!preview ? (
        <form
          className="stack-sm"
          autoComplete="off"
          onSubmit={async (e) => {
            e.preventDefault()
            if (!current || busy || missing || !valid) return
            const input: RuleInput = {
              projectId: project.id,
              action: type,
              connectionId: current.connection.id,
              model: current.model,
              ...(connection?.managed && { unit: connection.unit }),
              monthlyLimit: Number(budget),
              timeZone,
              expiresAt: new Date(expiry).toISOString(),
            }
            setBusy(true)
            try {
              const result = await request<RulePreview>('/rules/preview', input)
              if ((result.unit ?? 'usd') !== (input.unit ?? 'usd')) {
                notice(
                  t(
                    '额度单位已变化，请刷新后重试。',
                    'Budget unit changed. Refresh and try again.',
                  ),
                )
                return
              }
              review({ input, result })
            } catch (error) {
              notice((error as Error).message)
            } finally {
              setBusy(false)
            }
          }}
        >
          <fieldset className="stack-sm" disabled={busy}>
            <small>
              {project.name} · {project.sources.length} {t('条资料', 'sources')}
            </small>
            <label>
              {t('生成内容', 'Draft type')}
              <select value={type} onChange={(e) => setType(e.target.value as RuleInput['action'])}>
                {(['summary', 'merge', 'post', 'weekly'] as const).map((k) => (
                  <option key={k} value={k}>
                    {action[k]}
                  </option>
                ))}
              </select>
            </label>
            <small>{schedule}</small>
            {missing && (
              <small className="caution">
                {t('合并至少需要两条资料。', 'A merge needs at least two sources.')}
              </small>
            )}
            {choices.length ? (
              <label>
                {t('模型连接', 'Model connection')}
                <select
                  value={current?.id ?? ''}
                  onChange={(e) => {
                    setModel(e.target.value)
                    setLimit(undefined)
                  }}
                >
                  {!current && (
                    <option value="">{t('请重新选择连接', 'Select a connection')}</option>
                  )}
                  {choices.map((c) => (
                    <option value={c.id} key={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <Link className="text-link" to="/settings">
                {t('前往设置启用个人模型', 'Enable your personal model in settings')} <ArrowRight />
              </Link>
            )}
            {connection?.managed ? (
              <>
                <TokenLimit
                  label={t('此规则每月限额（Token）', 'Monthly rule limit (tokens)')}
                  value={budget}
                  set={setLimit}
                  min={connection.reservation}
                  max={connection.monthlyLimit}
                />
                <small>
                  {t('单次预留', 'Per call')}{' '}
                  {formatUsage(connection.reservation, connection.unit, t)} ·{' '}
                  {t('个人已用及预留', 'Personal usage including reservations')}{' '}
                  {formatUsage(connection.spent, connection.unit, t, connection.monthlyLimit)}
                </small>
                <small>
                  {t(
                    '规则用量同时计入个人额度，与公共预算分开。两项限额按 UTC 月重置，任一余额不足时规则暂停。',
                    'Rule usage counts toward your personal budget, separate from the public budget. Both limits reset monthly in UTC. The rule pauses if either runs low.',
                  )}
                </small>
                {connection.monthlyLimit - connection.spent < connection.reservation && (
                  <small className="caution">
                    {t(
                      '本月个人额度不足以再次调用。',
                      'Not enough personal budget for another call this month.',
                    )}
                  </small>
                )}
              </>
            ) : (
              connection && (
                <>
                  <label>
                    {t('此规则每月限额（美元）', 'Monthly rule limit (USD)')}
                    <input
                      type="number"
                      required
                      min={provider?.maxCost ?? 0}
                      max={10000}
                      step="any"
                      value={budget}
                      onChange={(e) => setLimit(e.target.value)}
                    />
                  </label>
                  {provider && !s.demo && (
                    <small>
                      {t('单次预留', 'Per call')} · {usd(provider.maxCost)}
                    </small>
                  )}
                  <small>
                    {s.demo
                      ? t('本地演示不会扣费。', 'This local demo is free.')
                      : t(
                          '单独按 UTC 月计费。余额不足时暂停，请同时在服务商处设置上限。',
                          'This separate budget resets monthly in UTC. The rule pauses on insufficient funds. Set a limit with your provider too.',
                        )}
                  </small>
                </>
              )
            )}
            <Expiry value={expiry} set={setExpiry} />
          </fieldset>
          <div className="row wrap">
            <small>{t('预演不会调用模型。', 'Preview makes no model call.')}</small>
            <button className="btn push" disabled={!current || busy || missing || !valid}>
              {t('预演规则', 'Preview rule')}
            </button>
          </div>
        </form>
      ) : (
        <div className="stack">
          <div className="stack-sm">
            <h3>
              {project.name} · {action[type]}
            </h3>
            <p>{schedule}</p>
            {preview.result.nextRunAt && (
              <small>
                {t('首次运行', 'First run')} · {stamp(Date.parse(preview.result.nextRunAt))}
              </small>
            )}
            <small>
              {t('到期', 'Expires')} · {stamp(Date.parse(preview.input.expiresAt))}
            </small>
          </div>
          <div className="stack-sm">
            <strong>
              {t('将读取的资料', 'Material to read')} · {preview.result.sources.length}
            </strong>
            {preview.result.sources.map((source) => (
              <SourceText key={source.id} source={source} />
            ))}
          </div>
          <div className="inset stack-sm">
            <strong>
              {connection &&
                !connection.managed &&
                connection.name !== preview.result.provider &&
                connection.name + ' · '}
              {preview.result.provider} · {preview.input.model}
            </strong>
            <div className="row between wrap">
              {t('单次预留', 'Per call')}{' '}
              <strong>{formatUsage(preview.result.reservation, preview.result.unit, t)}</strong>
            </div>
            <div className="row between wrap">
              {t('UTC 月限额', 'Monthly limit (UTC)')}{' '}
              <strong>{formatUsage(preview.input.monthlyLimit, preview.input.unit, t)}</strong>
            </div>
            <small>
              {t(
                '仅写入私密收件箱，审核后才能保存或发布。',
                'Drafts go to your private inbox. Saving or posting requires review.',
              )}
            </small>
          </div>
          <small>
            {s.demo
              ? t(
                  '仅本地演示，资料不会发送给外部服务商。',
                  'Local demo only. No material is sent to an external provider.',
                )
              : preview.input.unit === 'tokens'
                ? t(
                    '启用后，你授权在离线时将本项目资料和后续更新发送至上述模型，消耗你的个人 Token 额度。',
                    'Enabling authorizes the model above to receive this project’s material and future updates while you are offline, using your personal token budget.',
                  )
                : t(
                    '启用后，你授权在离线时将本项目资料和后续更新发送给上述模型服务商，按实际用量计费。',
                    'By enabling, you authorize sending this project’s material and future updates to the provider above while offline. Usage may incur charges.',
                  )}
          </small>
          <div className="row wrap">
            <button className="quiet" disabled={busy} onClick={() => review(undefined)}>
              {t('返回修改', 'Go back')}
            </button>
            <button
              className="btn push"
              disabled={busy || !current}
              onClick={async () => {
                setBusy(true)
                const result = await send('/rules', {
                  ...preview.input,
                  previewId: preview.result.previewId,
                  confirmed: true,
                })
                setBusy(false)
                if (result) {
                  notice(t('规则已启用', 'Rule enabled'))
                  close()
                } else review(undefined)
              }}
            >
              {t('确认启用规则', 'Enable rule')}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  )
}
