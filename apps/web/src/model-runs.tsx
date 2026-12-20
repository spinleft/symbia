import { useState } from 'react'
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react'
import type { Translate } from '../../../packages/i18n/index.ts'
import { usd } from './connections'
import { useResource, useStore } from './store'

const purposes = {
  interactive: ['个人问答', 'Personal chat'],
  volunteer: ['志愿任务草稿', 'Volunteer draft'],
  automation: ['个人自动化', 'Personal automation'],
  answer: ['公开解答', 'Public answer'],
  maintenance: ['公共维护', 'Public maintenance'],
} as const
const states = {
  running: ['执行中', 'Running'],
  succeeded: ['成功', 'Succeeded'],
  failed: ['失败', 'Failed'],
  discarded: ['结果未采用', 'Discarded'],
} as const
const billing = {
  charged: ['已结算', 'Settled'],
  uncertain: ['待核对', 'Unconfirmed'],
  reserved: ['已预留', 'Reserved'],
} as const
const tokenUsage = {
  charged: ['已用', 'Used'],
  uncertain: ['待核对 · 已预留', 'Unconfirmed · Reserved'],
  reserved: billing.reserved,
} as const
const failures = {
  interrupted: ['执行中断', 'Execution interrupted'],
  timeout: ['请求超时', 'Request timed out'],
  network: ['网络连接失败', 'Network error'],
  http: ['服务商返回错误', 'Provider request failed'],
  invalid_response: ['响应格式有误或不完整', 'Malformed or incomplete response'],
  unsent: ['请求未发出', 'Request not sent'],
  provider: ['模型服务不可用', 'Model service unavailable'],
  invalid_output: ['结果未通过校验', 'Output failed validation'],
  stale: ['来源或授权已变化', 'Sources or permissions changed'],
  revoked: ['授权已撤销', 'Authorization revoked'],
  write: ['结果写入失败', 'Could not save result'],
} as const

export type BudgetUnit = 'tokens' | 'usd'
const count = new Intl.NumberFormat('en-US').format

export function formatUsage(
  value: number,
  unit: BudgetUnit | undefined,
  t: Translate,
  limit?: number,
) {
  if (unit !== 'tokens') return limit == null ? usd(value) : `${usd(value)} / ${usd(limit)}`
  const quantity = limit == null ? count(value) : `${count(value)} / ${count(limit)}`
  return quantity + ' ' + t('Token', (limit ?? value) === 1 ? 'token' : 'tokens')
}

export type ModelRun = {
  id: string
  purpose: keyof typeof purposes
  provider: string
  model: string
  connectionId: string | null
  runStatus: keyof typeof states
  billing: keyof typeof billing
  unit?: BudgetUnit
  amount: number
  reserved: number
  promptTokens?: number | null
  completionTokens?: number | null
  totalTokens?: number | null
  failureCode: keyof typeof failures | null
  createdAt: string
  finishedAt: string | null
  durationMs: number | null
}

function RunList({ runs, personal = false }: { runs: ModelRun[]; personal?: boolean }) {
  const { s, t, lang } = useStore()
  const [all, setAll] = useState(false)
  const rows = runs.filter((r) =>
    personal
      ? r.purpose === 'interactive' || r.purpose === 'volunteer' || r.purpose === 'automation'
      : !r.connectionId && (r.purpose === 'answer' || r.purpose === 'maintenance'),
  )
  if (!rows.length) return <small>{t('暂无调用记录。', 'No model calls yet.')}</small>
  const time = new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-US', {
    dateStyle: 'medium',
    timeStyle: 'medium',
  })
  return (
    <>
      <small>
        {personal
          ? t(
              '仅显示最近 30 次调用，不含对话正文。待核对金额按预留额显示。',
              'Up to 30 recent calls, without conversation text. Unconfirmed amounts show the reservation.',
            )
          : t(
              '仅显示最近 30 次调用，不含对话正文。不同单位的用量分开统计。',
              'Up to 30 recent calls, without conversation text. Usage is tallied separately for each unit.',
            )}
      </small>
      <ol className="divide">
        {(all ? rows : rows.slice(0, 5)).map((r) => {
          const connection =
            personal && r.connectionId
              ? s.connections.find((c) => c.id === r.connectionId)
              : undefined
          const status = states[r.runStatus]
          const reason = r.failureCode && failures[r.failureCode]
          const usage = (r.unit === 'tokens' ? tokenUsage : billing)[r.billing]
          const settled = r.billing === 'charged'
          const breakdown = [
            r.promptTokens != null && t('输入', 'Input') + ' ' + count(r.promptTokens),
            r.completionTokens != null && t('输出', 'Output') + ' ' + count(r.completionTokens),
            r.totalTokens != null && r.unit !== 'tokens' && formatUsage(r.totalTokens, 'tokens', t),
          ].filter(Boolean)
          const purpose = purposes[r.purpose]
          const badge =
            r.runStatus === 'failed' ? 'b-failure' : r.runStatus === 'succeeded' ? '' : 'b-partial'
          return (
            <li className="stack-sm" key={r.id}>
              <div className="row wrap">
                <strong>{t(purpose[0], purpose[1])}</strong>
                <span className={'badge ' + badge}>{t(status[0], status[1])}</span>
                <span className="push">
                  {t(usage[0], usage[1])} {formatUsage(settled ? r.amount : r.reserved, r.unit, t)}
                </span>
              </div>
              <span>
                {r.provider === 'demo' ? (
                  t('本地演示', 'Local demo')
                ) : (
                  <>
                    {connection && connection.id !== 'openrouter' && connection.name + ' · '}
                    {r.provider === 'openrouter'
                      ? 'OpenRouter'
                      : r.provider === 'deepseek'
                        ? 'DeepSeek'
                        : r.provider}{' '}
                    · {r.model}
                  </>
                )}
              </span>
              <div className="row wrap">
                <time dateTime={r.createdAt}>{time.format(new Date(r.createdAt))}</time>
                {r.durationMs !== null && <small>{r.durationMs} ms</small>}
                {breakdown.length > 0 && <small>{breakdown.join(' · ')}</small>}
                {settled && r.reserved > 0 && (
                  <small>
                    {t('原预留', 'Originally reserved')} {formatUsage(r.reserved, r.unit, t)}
                  </small>
                )}
              </div>
              {reason && <small>{t(reason[0], reason[1])}</small>}
            </li>
          )
        })}
      </ol>
      {rows.length > 5 && (
        <button type="button" className="quiet" onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? t('收起较早记录', 'Show fewer calls') : t('查看更早记录', 'Show earlier calls')}
        </button>
      )}
    </>
  )
}

function PersonalHistory() {
  const { t } = useStore()
  const { data, error } = useResource<{ runs: ModelRun[] }>('/model-runs')
  if (error || (data && !Array.isArray(data.runs)))
    return (
      <small role="alert">
        {t('暂时无法读取记录，请刷新重试。', 'Could not load calls. Refresh to retry.')}
      </small>
    )
  if (!data) return <small role="status">{t('正在读取…', 'Loading…')}</small>
  return <RunList runs={data.runs} personal />
}

export function PersonalRuns() {
  const { t } = useStore()
  const [open, setOpen] = useState(false)
  const [revision, setRevision] = useState(0)
  const title = t('最近模型调用', 'Recent model calls')
  return (
    <section className="stack-sm" aria-label={title}>
      <div className="row between wrap">
        <button
          type="button"
          className="text-link"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />} {title}
        </button>
        {open && (
          <button type="button" className="quiet" onClick={() => setRevision(revision + 1)}>
            <RefreshCw /> {t('刷新调用记录', 'Refresh calls')}
          </button>
        )}
      </div>
      {open && <PersonalHistory key={revision} />}
    </section>
  )
}

export function PublicRuns({ runs }: { runs: ModelRun[] }) {
  const { t } = useStore()
  const title = t('最近公共模型调用', 'Recent public model calls')
  return (
    <section className="stack-sm" aria-label={title}>
      <h3>{title}</h3>
      {Array.isArray(runs) ? (
        <RunList runs={runs} />
      ) : (
        <small role="alert">
          {t(
            '暂时无法读取公共记录，请刷新重试。',
            'Could not load public calls. Refresh to retry.',
          )}
        </small>
      )}
    </section>
  )
}
