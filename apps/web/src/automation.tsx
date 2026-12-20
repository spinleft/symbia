import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Clock,
  FolderPlus,
  Inbox,
  LockKeyhole,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Workflow,
} from 'lucide-react'
import type { AutomationState } from '../../../packages/protocol/automation.ts'
import { Dialog, Empty, Loading, Tabs, Title } from './components'
import { billingLabel, formatUsage } from './usage'
import { PersonalRuns } from './model-runs'
import { useResource, useStore } from './store'
import {
  NewProject,
  NewRule,
  NewSource,
  SourceText,
  useAutomationLabels,
  type Project,
  type Job,
  type Rule,
} from './automation-editors'
import { ReviewDraft } from './automation-review'

type Modal =
  | { kind: 'project' }
  | { kind: 'source' | 'rule' | 'review'; id: string }
  | { kind: 'delete'; path: string; title: string; related: string[] }

function Failure({ code }: { code: string | null }) {
  const { t } = useStore()
  if (!code || code === 'paused') return null
  const labels: Record<string, string> = {
    budget: t('月限额不足，下个账期再恢复。', 'Insufficient budget. Resume next billing period.'),
    connection: t(
      '原连接不可用，请检查模型设置。',
      'Connection unavailable. Check model settings.',
    ),
    privacy: t('经验保存已关闭。', 'Experience saving is off.'),
    expired: t('授权过期，请重新预演规则。', 'Authorization expired. Preview a new rule.'),
    sources: t('请检查项目资料是否变更或到期。', 'Check for changed or expired sources.'),
    provider: t('模型服务不可用。', 'Model provider unavailable.'),
    unsent: t('请求未发出。', 'Request was not sent.'),
    interrupted: t('执行中断。', 'Execution interrupted.'),
    uncertain: t('用量待核对，暂不重试。', 'Usage is unconfirmed. Retries are on hold.'),
    permission: t('请检查规则授权。', 'Check rule permissions.'),
    invalid_output: t('生成结果未通过校验。', 'Generated content failed validation.'),
  }
  return <small className="caution">{labels[code] ?? code}</small>
}

function Run({
  job,
  rule,
  project,
  writable,
}: {
  job: Job
  rule: Rule
  project: Project
  writable: boolean
}) {
  const { t, name, send } = useStore()
  const { trigger, action, stamp } = useAutomationLabels()
  const [busy, setBusy] = useState(false)
  const status = {
    queued: name('queued'),
    running: name('running'),
    done: name('done'),
    failed: name('failed'),
    cancelled: t('已取消', 'Cancelled'),
    blocked: t('等待恢复', 'Blocked'),
    uncertain: t('待核对', 'Unconfirmed'),
  }
  const unit = job.unit ?? rule.unit
  const retry =
    writable &&
    ['failed', 'blocked'].includes(job.status) &&
    job.attempts < 3 &&
    job.billing !== 'uncertain'
  return (
    <article className="panel stack-sm">
      <div className="row wrap">
        <span
          className={
            'badge ' + (job.status === 'failed' ? 'b-failure' : job.error ? 'b-partial' : '')
          }
        >
          {status[job.status]}
        </span>
        <strong>
          {project.name} · {action[rule.action]}
        </strong>
        <time className="push" dateTime={job.createdAt}>
          {stamp(Date.parse(job.createdAt))}
        </time>
      </div>
      <p>
        {trigger[job.trigger]} · {rule.model}
      </p>
      <small>
        {project.sources
          .filter((src) => job.sourceIds.includes(src.id))
          .map((src) => src.title)
          .join(' · ')}
      </small>
      <Failure code={job.error} />
      <div className="row wrap">
        <small>
          {t('尝试次数', 'Attempts')} · {job.attempts}
        </small>
        {job.amount != null && (
          <small>
            {billingLabel(job.billing, unit, t)} · {formatUsage(job.amount, unit, t)}
          </small>
        )}
        {retry &&
          (rule.paused ? (
            <small>{t('请先恢复规则。', 'Resume the rule first.')}</small>
          ) : (
            <button
              className="chip push"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                await send('/automation-jobs/' + job.id + '/retry')
                setBusy(false)
              }}
            >
              <RefreshCw />
              {t('重试任务', 'Retry job')}
            </button>
          ))}
      </div>
    </article>
  )
}

function RuleRow({
  rule,
  writable,
  remove,
}: {
  rule: Rule
  writable: boolean
  remove: () => void
}) {
  const { s, t, lang, send } = useStore()
  const { action, stamp } = useAutomationLabels()
  const [busy, setBusy] = useState(false)
  const connection = s.connections.find((c) => c.id === rule.connectionId)
  const disabled = rule.unit === 'tokens' && !connection?.ready
  const expired = Date.parse(rule.expiresAt) <= Date.now()
  return (
    <div className="stack-sm">
      <div className="row wrap">
        <h3>{action[rule.action]}</h3>
        <span className={rule.paused || expired ? 'badge b-partial' : 'badge'}>
          {expired
            ? t('已过期', 'Expired')
            : rule.paused
              ? t('已暂停', 'Paused')
              : t('已启用', 'Enabled')}
        </span>
        {!expired && (writable || !rule.paused) && (
          <button
            className="chip push"
            disabled={busy || (rule.paused && disabled)}
            onClick={async () => {
              setBusy(true)
              await send('/rules/' + rule.id + '/pause', { paused: !rule.paused })
              setBusy(false)
            }}
          >
            {rule.paused ? (
              <>
                <Play />
                {t('恢复规则', 'Resume rule')}
              </>
            ) : (
              <>
                <Pause />
                {t('暂停规则', 'Pause rule')}
              </>
            )}
          </button>
        )}
        <button
          className="ib"
          aria-label={t('删除规则', 'Delete rule') + ' ' + action[rule.action]}
          onClick={remove}
        >
          <Trash2 />
        </button>
      </div>
      <small>
        {connection?.name} · {rule.model}
      </small>
      <small>
        {t('本月已用及预留', 'This month with reservations')} (UTC) ·{' '}
        {formatUsage(rule.spent, rule.unit, t, rule.monthlyLimit)}
      </small>
      {rule.nextRunAt && !expired && !rule.paused && (
        <small>
          {t('下次回顾', 'Next recap')} ·{' '}
          {new Date(rule.nextRunAt).toLocaleString(lang, {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone: rule.timeZone,
          })}{' '}
          · {rule.timeZone}
        </small>
      )}
      <small>
        {t('到期', 'Expires')} · {stamp(Date.parse(rule.expiresAt))}
      </small>
      {!expired && disabled ? (
        <Link className="text-link" to="/settings">
          {t('前往设置检查个人模型', 'Check your personal model in settings')}
        </Link>
      ) : rule.reason === 'connection' && rule.unit === 'tokens' && !expired ? (
        <small>{t('请手动恢复规则。', 'Resume the rule manually.')}</small>
      ) : (
        <Failure code={rule.reason} />
      )}
    </div>
  )
}

function ProjectCard({
  project,
  data,
  writable,
  open,
}: {
  project: Project
  data: AutomationState
  writable: boolean
  open: (m: Modal) => void
}) {
  const { t } = useStore()
  const { action } = useAutomationLabels()
  const rules = data.rules.filter((r) => r.projectId === project.id)
  const jobs = data.jobs.filter((j) => rules.some((r) => r.id === j.ruleId))
  function remove(path: string, title: string, affected: Job[]) {
    const related = data.drafts
      .filter((d) => affected.some((j) => j.id === d.jobId))
      .map((d) => d.title)
    open({ kind: 'delete', path, title, related })
  }
  return (
    <article className="panel divide">
      <div className="row between">
        <h2>{project.name}</h2>
        <button
          className="quiet"
          onClick={() => remove('/projects/' + project.id, project.name, jobs)}
        >
          <Trash2 />
          {t('删除项目', 'Delete project')}
        </button>
      </div>
      <section className="stack-sm">
        <div className="row between wrap">
          <h3>
            {t('项目资料', 'Project material')} · {project.sources.length}/4
          </h3>
          {writable && project.sources.length < 4 && (
            <button className="chip" onClick={() => open({ kind: 'source', id: project.id })}>
              <Plus />
              {t('添加资料', 'Add material')}
            </button>
          )}
        </div>
        {project.sources.map((src) => (
          <div className="row" key={src.id}>
            <div className="grow">
              <SourceText source={src} />
            </div>
            <button
              className="ib"
              aria-label={t('移除资料', 'Remove material') + ' ' + src.title}
              onClick={() =>
                remove(
                  '/project-sources/' + src.id,
                  src.title,
                  jobs.filter((j) => j.sourceIds.includes(src.id)),
                )
              }
            >
              <Trash2 />
            </button>
          </div>
        ))}
        {!project.sources.length && (
          <small>
            {t(
              '选择经验库记录，或预览并导入一段工作步骤或对话。',
              'Choose an experience or preview and add a work step or chat excerpt.',
            )}
          </small>
        )}
      </section>
      <section className="divide">
        <div className="row between wrap">
          <h3>
            {t('自动化规则', 'Rules')} · {rules.length}
          </h3>
          {writable && (
            <button
              className="btn"
              disabled={!project.sources.length}
              onClick={() => open({ kind: 'rule', id: project.id })}
            >
              <Plus />
              {t('新建规则', 'New rule')}
            </button>
          )}
        </div>
        {rules.map((rule) => (
          <RuleRow
            key={rule.id}
            rule={rule}
            writable={writable}
            remove={() =>
              remove(
                '/rules/' + rule.id,
                action[rule.action],
                jobs.filter((j) => j.ruleId === rule.id),
              )
            }
          />
        ))}
      </section>
    </article>
  )
}

function DeleteRecord({
  modal,
  close,
}: {
  modal: Extract<Modal, { kind: 'delete' }>
  close: () => void
}) {
  const { t, send } = useStore()
  const [busy, setBusy] = useState(false)
  return (
    <Dialog title={t('确认删除？', 'Delete permanently?')} onClose={() => !busy && close()}>
      <div className="stack">
        <strong>{modal.title}</strong>
        {modal.path.startsWith('/projects/') && (
          <p>
            {t(
              '将删除整个项目、所有选段、规则和任务。',
              'This deletes the project, its excerpts, rules and jobs.',
            )}
          </p>
        )}
        {modal.related.length > 0 && (
          <div className="inset">
            <strong>{t('关联草稿也会删除', 'Linked drafts will also be deleted')}</strong>
            {modal.related.map((title, i) => (
              <p key={i}>{title}</p>
            ))}
          </div>
        )}
        <p>
          {t(
            '删除后无法恢复。独立保存的经验、公开帖子和已产生的费用会保留。',
            'This cannot be undone. Library entries, public posts and charges already incurred will remain.',
          )}
        </p>
        <div className="row wrap">
          <button disabled={busy} className="quiet" onClick={close}>
            {t('取消', 'Cancel')}
          </button>
          <button
            className="btn push"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              if (await send(modal.path, undefined, 'DELETE')) close()
              setBusy(false)
            }}
          >
            {t('确认删除', 'Delete permanently')}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

export default function Automations() {
  const { s, t, load, date, send } = useStore()
  const { action } = useAutomationLabels()
  const [tick, refresh] = useState(0)
  const { data, error } = useResource<AutomationState>('/automations', tick)
  const [modal, open] = useState<Modal>()
  const [tab, setTab] = useState(0)
  const [query, search] = useState('')
  const [busy, setBusy] = useState(false)
  const close = () => open(undefined)
  const working = data?.jobs.filter((job) => ['queued', 'running'].includes(job.status)).length ?? 0
  useEffect(() => {
    if (!working || !data?.enabled || document.hidden) return
    const timeout = window.setTimeout(() => refresh((n) => n + 1), 2000)
    return () => window.clearTimeout(timeout)
  }, [data, working])
  if (!data) return <Loading error={error} />
  const writable = data.enabled && s.experienceMode !== 'off'
  const projects = new Map(data.projects.map((p) => [p.id, p]))
  const rules = new Map(data.rules.map((r) => [r.id, r]))
  const jobs = new Map(data.jobs.map((j) => [j.id, j]))
  function context(jobId: string) {
    const job = jobs.get(jobId)!
    const rule = rules.get(job.ruleId)!
    return { job, rule, project: projects.get(rule.projectId)! }
  }
  const match = (value: string) => value.toLowerCase().includes(query.trim().toLowerCase())
  const visibleProjects = data.projects.filter((p) => match(p.name))
  const visibleJobs = data.jobs.filter((j) => match(context(j.id).project.name))
  const visibleDrafts = data.drafts
    .filter((d) => match(d.title) || match(context(d.jobId).project.name))
    .sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending'))
  const pending = data.drafts.filter((d) => d.status === 'pending').length
  const project =
    modal && (modal.kind === 'source' || modal.kind === 'rule') ? projects.get(modal.id) : undefined
  const draft = modal?.kind === 'review' ? data.drafts.find((d) => d.id === modal.id) : undefined
  function switchTab(i: number) {
    setTab(i)
    search('')
  }
  const newProject = writable && (
    <button className="btn" onClick={() => open({ kind: 'project' })}>
      <FolderPlus />
      {t('新建项目', 'New project')}
    </button>
  )
  return (
    <>
      <Title
        icon={Workflow}
        action={
          <button className="quiet" onClick={load}>
            <RefreshCw />
            {t('刷新', 'Refresh')}
          </button>
        }
      >
        {t('个人自动化', 'Automations')}
      </Title>
      <div className="agent-grid">
        <div className="stack">
          {!data.enabled && (
            <p className="inset">
              {t('此站点未启用个人自动化。', 'Personal automations are disabled on this site.')}
            </p>
          )}
          {s.experienceMode === 'off' && (
            <Link to="/experiences" className="text-link">
              {t(
                '已停存。可查看、删除或前往经验库恢复保存。',
                'Saving is off. View or delete records, or resume saving in your library.',
              )}
            </Link>
          )}
          {!data.projects.length ? (
            <section className="panel library-empty stack">
              <Inbox size={36} />
              <h2>{t('让 Agent 整理你的项目资料', 'Turn project notes into drafts')}</h2>
              <p>
                {t(
                  '选择私密经验或导入选段，预演一条规则。摘要、合并建议、帖子草稿和每周回顾都会先交给你审核。',
                  'Choose private experiences or add excerpts, then preview a rule. Review summaries, merge suggestions, post drafts and weekly recaps here.',
                )}
              </p>
              {newProject}
            </section>
          ) : (
            <>
              <div className="tabline">
                <Tabs
                  value={tab}
                  onChange={switchTab}
                  values={[
                    t('收件箱', 'Inbox') + ' · ' + pending,
                    t('项目与规则', 'Projects & rules'),
                    t('任务记录', 'Jobs'),
                  ]}
                />
              </div>
              <div className="row">
                <input
                  type="search"
                  autoComplete="off"
                  id="library-query"
                  value={query}
                  aria-label={t('筛选私密记录', 'Filter private records')}
                  placeholder={
                    !tab
                      ? t('筛选项目或草稿标题', 'Filter projects or draft titles')
                      : t('筛选项目', 'Filter projects')
                  }
                  onChange={(e) => search(e.target.value)}
                />
                {tab === 1 && <div className="shrink-0">{newProject}</div>}
              </div>
              {working > 0 && (
                <small role="status" className="row">
                  <Clock size={15} />
                  {t('排队或运行中', 'Queued or running')} · {working}
                </small>
              )}
              {tab === 0 &&
                (visibleDrafts.length ? (
                  visibleDrafts.map((d) => {
                    const { project } = context(d.jobId)
                    const active = d.status === 'pending'
                    return (
                      <article key={d.id} className="panel stack-sm">
                        <div className="row wrap">
                          <span className="badge">
                            {active
                              ? t('待审核', 'For review')
                              : d.status === 'ignored'
                                ? t('已忽略', 'Ignored')
                                : d.itemId
                                  ? t('已发布', 'Published')
                                  : t('已私密保存', 'Saved privately')}
                          </span>
                          <small>
                            {project.name} · {action[d.action]} · v{d.revision}
                          </small>
                          <time className="push" dateTime={d.createdAt}>
                            {date(d.createdAt)}
                          </time>
                        </div>
                        <h2>{d.title}</h2>
                        <p className="line-clamp-3 library-text">{d.body}</p>
                        <div className="row wrap">
                          <button
                            className="btn outline"
                            onClick={() => open({ kind: 'review', id: d.id })}
                          >
                            {active && s.experienceMode !== 'off'
                              ? t('审核草稿', 'Review draft')
                              : t('查看草稿', 'View draft')}
                          </button>
                          {d.itemId && (
                            <Link className="text-link" to={'/i/' + d.itemId}>
                              {t('查看帖子', 'Open post')}
                            </Link>
                          )}
                          {active && s.experienceMode !== 'off' && (
                            <button
                              className="quiet"
                              disabled={busy}
                              onClick={async () => {
                                setBusy(true)
                                await send('/drafts/' + d.id + '/review', {
                                  action: 'ignore',
                                  revision: d.revision,
                                })
                                setBusy(false)
                              }}
                            >
                              {t('忽略', 'Ignore')}
                            </button>
                          )}
                          <button
                            className="quiet push"
                            onClick={() =>
                              open({
                                kind: 'delete',
                                path: '/drafts/' + d.id,
                                title: d.title,
                                related: [],
                              })
                            }
                          >
                            <Trash2 />
                            {t('删除草稿', 'Delete draft')}
                          </button>
                        </div>
                      </article>
                    )
                  })
                ) : (
                  <Empty
                    title={
                      query
                        ? t('没有匹配的草稿', 'No matching drafts')
                        : t('暂无草稿', 'No drafts yet')
                    }
                  >
                    <button className="text-link" onClick={() => switchTab(1)}>
                      {t('查看项目与规则', 'View projects and rules')}
                    </button>
                  </Empty>
                ))}
              {tab === 1 &&
                (visibleProjects.length ? (
                  visibleProjects.map((p) => (
                    <ProjectCard
                      project={p}
                      data={data}
                      writable={writable}
                      key={p.id}
                      open={open}
                    />
                  ))
                ) : (
                  <Empty title={t('没有匹配的项目', 'No matching projects')} />
                ))}
              {tab === 2 &&
                (visibleJobs.length ? (
                  visibleJobs.map((j) => <Run {...context(j.id)} key={j.id} writable={writable} />)
                ) : (
                  <Empty title={t('暂无任务', 'No jobs yet')} />
                ))}
            </>
          )}
        </div>
        <aside className="stack">
          <section className="panel stack-sm">
            <h3>
              <LockKeyhole />
              {t('仅本人可见', 'Private to you')}
            </h3>
            <p>
              {t(
                '启用规则后，指定模型可在你离线时处理项目资料。每份草稿都需要你审核，系统不会自动发布。',
                'Enabled rules let your chosen model process project material while you are offline. You review each draft before anything is published.',
              )}
            </p>
            {data.enabled && (
              <small>
                {data.worker === 'wake'
                  ? t(
                      '此站点按访问唤醒。休眠期间的任务要等下次唤醒，周报可能延迟。',
                      'This site wakes on access. Jobs wait for the next visit while asleep, so recaps may arrive late.',
                    )
                  : t(
                      '后台服务定期检查待执行任务。',
                      'A background worker checks regularly for due jobs.',
                    )}
              </small>
            )}
            <Link className="text-link" to="/experiences">
              {t('个人经验库', 'My experiences')}
            </Link>
            <Link className="text-link" to="/settings">
              {t('模型与保存设置', 'Model and privacy settings')}
            </Link>
            <Link className="text-link" to="/privacy">
              {t('数据与隐私', 'Data and privacy')}
            </Link>
          </section>
          <section className="panel">
            <PersonalRuns />
          </section>
        </aside>
      </div>
      {modal?.kind === 'project' && writable && (
        <NewProject
          close={(id) => {
            close()
            if (id) switchTab(1)
          }}
        />
      )}
      {modal?.kind === 'source' && writable && project && (
        <NewSource
          project={project}
          rules={data.rules.filter((r) => r.projectId === project.id)}
          close={close}
        />
      )}
      {modal?.kind === 'rule' && writable && project && <NewRule project={project} close={close} />}
      {modal?.kind === 'delete' && <DeleteRecord modal={modal} close={close} />}
      {draft && (
        <ReviewDraft
          key={[draft.id, draft.revision, draft.status, s.user?.name, s.experienceMode].join('/')}
          {...context(draft.jobId)}
          draft={draft}
          writable={s.experienceMode !== 'off'}
          close={close}
        />
      )}
    </>
  )
}
