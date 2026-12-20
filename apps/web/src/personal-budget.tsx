import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Bot, SlidersHorizontal, Workflow } from 'lucide-react'
import { Dialog } from './components'
import type { TokenConnection } from './connections'
import { request, RequestError, useStore } from './store'
import { count, formatUsage } from './usage'

export function validTokenLimit(value: string, min: number, max: number) {
  const limit = Number(value)
  return Number.isSafeInteger(limit) && limit >= min && limit <= max
}

export function TokenLimit({
  label,
  value,
  set,
  min,
  max,
}: {
  label: string
  value: string
  set: (value: string) => void
  min: number
  max: number
}) {
  const { t } = useStore()
  const invalid = !validTokenLimit(value, min, max)
  return (
    <>
      <label>
        {label}
        <input
          type="number"
          required
          inputMode="numeric"
          min={min}
          max={max}
          step={1}
          value={value}
          aria-invalid={invalid}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <small className={invalid ? 'caution' : undefined}>
        {t('可填整数', 'Whole numbers only')} · {count(min)} – {formatUsage(max, 'tokens', t)}
      </small>
    </>
  )
}

function EditBudget({ connection: c, close }: { connection: TokenConnection; close: () => void }) {
  const { t, load, notice } = useStore()
  const [settingsVersion] = useState(c.settingsVersion)
  const [enabled, setEnabled] = useState(c.ready)
  const [limit, setLimit] = useState(String(c.monthlyLimit))
  const [busy, setBusy] = useState(false)
  const changed = c.ready !== enabled || Number(limit) !== c.monthlyLimit
  const valid = validTokenLimit(limit, c.reservation, c.maxMonthlyLimit)
  const stale = c.settingsVersion !== settingsVersion
  const conflict = t(
    '个人额度设置已变更，请重新打开后再试。',
    'Personal budget changed. Reopen to try again.',
  )
  return (
    <Dialog title={t('管理个人额度', 'Manage personal budget')} onClose={() => !busy && close()}>
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy || stale || !changed || !valid) return
          setBusy(true)
          try {
            await request('/connections/' + c.id + '/budget', {
              settingsVersion,
              enabled,
              monthlyLimit: Number(limit),
            })
            await load()
            notice(t('个人额度已更新。', 'Personal budget updated.'))
            close()
          } catch (error) {
            if (error instanceof RequestError && error.status === 409) {
              await load()
              notice(conflict)
              close()
            } else notice((error as Error).message)
          } finally {
            setBusy(false)
          }
        }}
      >
        {stale && (
          <small role="alert" className="caution">
            {conflict}
          </small>
        )}
        <fieldset className="stack-sm" disabled={busy || stale}>
          <label className="row between">
            {t('启用个人模型', 'Enable personal model')} · {c.name}
            <input
              type="checkbox"
              role="switch"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
          </label>
          <small className={enabled ? undefined : 'caution'}>
            {t(
              '停用会暂停关联规则并取消排队的任务。重新启用后，请在个人自动化中逐条恢复规则。',
              'Disabling pauses linked rules and cancels queued jobs. After enabling, resume rules individually in Automations.',
            )}
          </small>
          <TokenLimit
            label={t('个人每月限额（Token）', 'Personal monthly limit (tokens)')}
            value={limit}
            set={setLimit}
            min={c.reservation}
            max={c.maxMonthlyLimit}
          />
          <small>
            {t(
              '调整限额仅影响后续调用。本月用量和各规则的限额会保留。',
              'Changes apply to future calls. Usage this month and existing rule limits are preserved.',
            )}
          </small>
          {enabled && valid && Number(limit) - c.spent < c.reservation && (
            <small className="caution">
              {t(
                '按此限额，本月余额不足以再调用一次。',
                'This limit leaves too little for another call this month.',
              )}
            </small>
          )}
        </fieldset>
        <div className="row wrap">
          <button type="button" className="quiet" disabled={busy} onClick={close}>
            {t('取消', 'Cancel')}
          </button>
          <button className="btn push" disabled={busy || stale || !changed || !valid}>
            {t('保存更改', 'Save changes')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export function PersonalBudget({ connection: c }: { connection: TokenConnection }) {
  const { t } = useStore()
  const [editing, setEditing] = useState(false)
  const remaining = Math.max(0, c.monthlyLimit - c.spent)
  const exhausted = remaining < c.reservation
  return (
    <section className="inset stack-sm" aria-label={t('个人 Token 额度', 'Personal token budget')}>
      <div className="row wrap">
        <strong>{c.name}</strong>
        <span className={c.ready ? 'badge' : 'badge b-partial'}>
          {c.ready ? t('仅本人可用', 'Only you') : t('已停用', 'Disabled')}
        </span>
        <button type="button" className="chip push" onClick={() => setEditing(true)}>
          <SlidersHorizontal />
          {t('管理个人额度', 'Manage budget')}
        </button>
      </div>
      <small>
        {c.host} · {c.models.join(' · ')}
      </small>
      <div className="row between wrap">
        <span>{t('本月已用及预留', 'Used and reserved this month')} (UTC)</span>
        <strong className="tabular-nums">{formatUsage(c.spent, c.unit, t, c.monthlyLimit)}</strong>
      </div>
      <progress
        aria-label={t('个人额度使用进度', 'Personal budget used')}
        className="budget-progress"
        value={Math.min(c.spent, c.monthlyLimit)}
        max={c.monthlyLimit}
      />
      <div className="row between wrap">
        <small>
          {t('每次预留', 'Per call')} {formatUsage(c.reservation, c.unit, t)}
        </small>
        <small className={exhausted ? 'caution' : undefined}>
          {t('剩余', 'Remaining')} {formatUsage(remaining, c.unit, t)}
        </small>
      </div>
      <small>
        {t(
          '个人问答、志愿任务草稿和自动化共用此额度，与公共预算分开。每次先预留，确认后按实际用量扣减。',
          'Chats, volunteer drafts and automations share this budget, separate from the public budget. Each reservation counts until actual usage is confirmed.',
        )}
      </small>
      {c.ready && exhausted && (
        <small className="caution">
          {t(
            '本月余额不足以预留下一次调用。',
            'The remaining monthly budget cannot cover another call.',
          )}
        </small>
      )}
      <div className="row between wrap">
        {c.ready && (
          <Link className="text-link" to="/agent">
            <Bot />
            {t('个人问答', 'Personal chat')}
          </Link>
        )}
        <Link className="text-link" to="/automations">
          <Workflow />
          {t('个人自动化', 'Automations')}
        </Link>
      </div>
      {editing && <EditBudget connection={c} close={() => setEditing(false)} />}
    </section>
  )
}
