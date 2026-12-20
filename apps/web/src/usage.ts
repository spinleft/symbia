import type { Translate } from '../../../packages/i18n/index.ts'

export type BudgetUnit = 'tokens' | 'usd'
export const count = new Intl.NumberFormat('en-US').format
export const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 8,
}).format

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

export function billingLabel(status: string | null, unit: BudgetUnit | undefined, t: Translate) {
  if (status === 'charged') return unit === 'tokens' ? t('已用', 'Used') : t('已结算', 'Settled')
  if (status === 'uncertain')
    return unit === 'tokens'
      ? t('待核对 · 已预留', 'Unconfirmed · Reserved')
      : t('待核对', 'Unconfirmed')
  return t('已预留', 'Reserved')
}
