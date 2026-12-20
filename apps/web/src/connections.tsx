import { useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import type { ModelProvider } from '../../../packages/agents/providers.ts'
import { Dialog } from './components'
import { useStore } from './store'
import { PersonalBudget } from './personal-budget'
import { usd } from './usage'

type Connection = {
  id: string
  name: string
  provider: string
  models: string[]
  ready: boolean
  spent: number
}

export type TokenConnection = Connection & {
  managed: true
  unit: 'tokens'
  host: string
  settingsVersion: string
  monthlyLimit: number
  maxMonthlyLimit: number
  reservation: number
}

type KeyConnection = Connection & {
  managed?: false
  unit?: 'usd'
  monthlyLimit: number | null
}

export type ModelState = {
  answersReady: boolean
  modelProviders: ModelProvider[]
  connections: (KeyConnection | TokenConnection)[]
}

export function modelChoices(connections: ModelState['connections']) {
  return (
    connections
      .filter((c) => c.ready)
      // Preserve the existing default when a managed connection becomes available.
      .sort((a, b) => Number(!!a.managed) - Number(!!b.managed))
      .flatMap((connection) =>
        connection.models.map((model) => ({
          id: JSON.stringify(
            connection.managed ? [connection.id, model, connection.host] : [connection.id, model],
          ),
          label: connection.name + ' · ' + model + (connection.managed ? ' · Token' : ''),
          connection,
          model,
        })),
      )
  )
}

function NewConnection({ close }: { close: () => void }) {
  const { s, t, send, notice } = useStore()
  const [name, setName] = useState('')
  const [providerId, setProviderId] = useState(s.modelProviders[0].id)
  const [limit, setLimit] = useState('2')
  const [busy, setBusy] = useState(false)
  const secret = useRef<HTMLInputElement>(null)
  const provider = s.modelProviders.find((p) => p.id === providerId)
  return (
    <Dialog title={t('添加模型连接', 'Add model connection')} onClose={() => !busy && close()}>
      <form
        className="stack-sm"
        autoComplete="off"
        onSubmit={async (event) => {
          event.preventDefault()
          if (busy || !provider || !secret.current?.value || !name.trim()) return
          setBusy(true)
          const key = secret.current.value
          secret.current.value = ''
          const result = await send('/connections', {
            name: name.trim(),
            provider: provider.id,
            monthlyLimit: Number(limit),
            key,
          })
          setBusy(false)
          if (result) {
            notice(
              t('已保存连接，可在个人 Agent 中选择。', 'Connection saved. Select it in My Agent.'),
            )
            close()
          }
        }}
      >
        <label>
          {t('连接名称', 'Connection name')}
          <input
            autoFocus
            required
            maxLength={60}
            value={name}
            disabled={busy}
            placeholder={t('例如日常问答', 'For example, Everyday questions')}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label>
          {t('模型服务商', 'Model provider')}
          <select
            value={providerId}
            disabled={busy}
            onChange={(event) => setProviderId(event.target.value)}
          >
            {s.modelProviders.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {provider && (
          <>
            <div className="inset stack-sm">
              <small>
                {t('请求将发送至', 'Requests go to')} {provider.endpoint}
              </small>
              <small>{provider.models.join(' · ')}</small>
            </div>
            <label>
              {t('每月限额（美元）', 'Monthly limit (USD)')}
              <input
                type="number"
                required
                min={Math.max(0.01, provider.maxCost)}
                max={10000}
                step="any"
                disabled={busy}
                value={limit}
                onChange={(event) => setLimit(event.target.value)}
              />
            </label>
            <small>
              {t('每次先预留', 'Each request reserves')} {usd(provider.maxCost)}
              {t(
                '，余额不足时暂停。请同时在服务商处设置上限。',
                '. Requests pause if the remaining budget is lower. Also set a provider limit.',
              )}
            </small>
            <label>
              {t('个人 API 密钥', 'Personal API key')}
              <input
                key={provider.endpoint}
                ref={secret}
                type="password"
                required
                autoComplete="new-password"
                maxLength={2048}
                pattern="[!-~]+"
                disabled={busy}
                spellCheck={false}
              />
            </label>
            <small>
              {t(
                '站点加密保存密钥，可解密用于你的个人问答、志愿任务草稿及你单独启用的自动化规则。',
                'The site encrypts your key and can decrypt it for your chats, volunteer drafts and automation rules you explicitly enable.',
              )}
            </small>
          </>
        )}
        <div className="row wrap">
          <button className="quiet" type="button" disabled={busy} onClick={close}>
            {t('取消', 'Cancel')}
          </button>
          <button className="btn push" disabled={busy || !provider || !name.trim()}>
            {t('保存连接', 'Save connection')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export function ConnectionSettings() {
  const { s, t, send } = useStore()
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState('')
  const [busy, setBusy] = useState(false)
  if (s.demo || (!s.connections.length && !s.modelProviders.length)) return null
  const keys = s.connections.filter((c) => !c.managed)
  const chosen = keys.find((c) => c.id === removing)
  const full = keys.filter((c) => c.id !== 'openrouter').length >= 12
  return (
    <div className="stack-sm">
      {s.connections.map(
        (c) => c.managed && <PersonalBudget key={s.user?.id + '/' + c.id} connection={c} />,
      )}
      {(!!keys.length || !!s.modelProviders.length) && (
        <div className="row between wrap">
          <h3>{t('模型连接与用量（美元）', 'Connections and usage (USD)')}</h3>
          {!!s.modelProviders.length && !full && (
            <button type="button" className="chip" onClick={() => setAdding(true)}>
              <Plus />
              {t('添加模型连接', 'Add model connection')}
            </button>
          )}
        </div>
      )}
      {!!keys.length && (
        <small>
          {t(
            '本月用量按 UTC 统计，包含预留和待核对费用。密钥解绑后，已发出的请求仍可能计费。',
            'This UTC month includes reservations and unconfirmed charges. Requests sent before disconnecting may still be billed.',
          )}
        </small>
      )}
      {keys.map((c) => {
        const provider = s.modelProviders.find((p) => p.id === c.provider)
        const exhausted =
          provider && c.monthlyLimit !== null && c.spent + provider.maxCost > c.monthlyLimit + 1e-10
        return (
          <div key={c.id} className="inset stack-sm">
            <div className="row between wrap">
              <strong>{c.name}</strong>
              <small>{c.id === 'openrouter' ? 'OAuth' : (provider?.name ?? c.provider)}</small>
            </div>
            <div className="row wrap">
              <span>
                {usd(c.spent)}
                {c.monthlyLimit !== null && ' / ' + usd(c.monthlyLimit)}
              </span>
              {provider && (
                <small>
                  {t('每次预留', 'Reserved per call')} {usd(provider.maxCost)}
                </small>
              )}
              {c.id !== 'openrouter' && (
                <button
                  type="button"
                  className="chip push"
                  aria-label={t('移除连接', 'Remove connection') + ' ' + c.name}
                  onClick={() => setRemoving(c.id)}
                >
                  {t('移除', 'Remove')}
                </button>
              )}
            </div>
            {!c.ready && (
              <small>
                {t('连接不可用，请重新绑定。', 'Connection unavailable. Reconnect to use it.')}
              </small>
            )}
            {c.ready && exhausted && (
              <small>
                {t(
                  '本月余额不足以预留下一次调用。',
                  'The remaining monthly budget cannot cover another call.',
                )}
              </small>
            )}
          </div>
        )
      })}
      {full && (
        <small>
          {t('最多可添加 12 个密钥连接。', 'You can add up to 12 API key connections.')}
        </small>
      )}
      {adding && !!s.modelProviders.length && (
        <NewConnection key={s.user?.id} close={() => setAdding(false)} />
      )}
      {chosen && (
        <Dialog title={t('移除连接', 'Remove connection')} onClose={() => !busy && setRemoving('')}>
          <p>
            <strong>{chosen.name}</strong> ·{' '}
            {t(
              '共栖将删除已保存的密钥。请另行在服务商处撤销授权。',
              'Symbia will delete the stored key. Revoke it separately at the provider.',
            )}
          </p>
          <div className="row wrap">
            <button className="quiet" type="button" disabled={busy} onClick={() => setRemoving('')}>
              {t('取消', 'Cancel')}
            </button>
            <button
              type="button"
              className="btn push"
              disabled={busy}
              onClick={async () => {
                if (busy) return
                setBusy(true)
                if (await send('/connections/' + chosen.id + '/disconnect')) setRemoving('')
                setBusy(false)
              }}
            >
              {t('确认移除', 'Confirm removal')}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  )
}
