import { useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Dialog } from './components'
import { useStore } from './store'

export function CopyButton({ text, label }: { text: string; label: string }) {
  const { t, notice } = useStore()
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const timeout = window.setTimeout(() => setDone(false), 2200)
    return () => window.clearTimeout(timeout)
  }, [done])
  return (
    <button
      type="button"
      className="chip"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setDone(true)
        } catch {
          notice(
            t(
              '无法访问剪贴板，请选中文字手动复制。',
              'Clipboard unavailable. Select the text and copy it manually.',
            ),
          )
        }
      }}
    >
      {done ? <Check /> : <Copy />}
      <span aria-live="polite">{done ? t('已复制', 'Copied') : label}</span>
    </button>
  )
}

const experienceScopes = ['experience:read', 'experience:write']
const allScopes = ['read', 'write', 'tasks', ...experienceScopes, 'attempt:read', 'attempt:write']

export function TokenForm({
  scopes,
  setScopes,
  plugin = false,
}: {
  scopes: string[]
  setScopes: (next: string[]) => void
  plugin?: boolean
}) {
  const { s, t, name, send } = useStore()
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [token, setToken] = useState('')
  const options = plugin ? experienceScopes : allScopes
  return (
    <>
      <form
        className="stack-sm"
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy || !scopes.length || !label.trim()) return
          setBusy(true)
          try {
            const result = await send<{ token: string }>('/tokens', { name: label.trim(), scopes })
            if (result) {
              setToken(result.token)
              setLabel('')
            }
          } finally {
            setBusy(false)
          }
        }}
      >
        <fieldset disabled={busy} className="stack-sm">
          <legend>{t('允许这个客户端', 'Allow this client to')}</legend>
          <div className="row wrap">
            {options.map((k) => (
              <label key={k} className="row">
                <input
                  type="checkbox"
                  checked={scopes.includes(k)}
                  onChange={(e) =>
                    setScopes(e.target.checked ? [...scopes, k] : scopes.filter((x) => x !== k))
                  }
                />
                {k === 'read'
                  ? t('读取社区内容', 'Read public content')
                  : k === 'write'
                    ? t('公开投稿与反馈', 'Publish and give feedback')
                    : name(k)}
              </label>
            ))}
          </div>
          {scopes.includes('write') && (
            <small className="caution">
              {t(
                '此权限可代表你公开发布内容，请在客户端开启写入确认。',
                'This client can publish as you. Require approval for writes in your client.',
              )}
            </small>
          )}
          {scopes.includes('experience:write') && s.experienceMode !== 'private' && (
            <small className="caution">
              {t('要保存经验，还需在', 'To save experiences, enable private auto-save in ')}
              <Link to="/settings#experience-mode" className="text-link">
                {t('经验保存方式', 'Experience privacy')}
              </Link>
              {t('中开启「自动私密保存」。', '.')}
            </small>
          )}
          <label>
            {t('令牌名称', 'Token name')}
            <input
              required
              maxLength={60}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={
                plugin
                  ? t('例如，工作电脑上的 Codex', 'e.g. Codex on my laptop')
                  : t('例如，工作电脑', 'e.g. Work laptop')
              }
            />
          </label>
        </fieldset>
        <div className="row wrap">
          <small>
            {t(
              '每个客户端单独创建，只授予必需的权限。',
              'Use one token per client. Grant only the permissions it needs.',
            )}
          </small>
          <button
            type="submit"
            className="btn push"
            disabled={busy || !label.trim() || !scopes.length}
          >
            {t('创建令牌', 'Create token')}
          </button>
        </div>
      </form>
      {token && (
        <Dialog
          title={t('令牌仅显示一次，请安全保存', 'Save this token. It is shown only once.')}
          onClose={() => setToken('')}
        >
          <div className="stack-sm">
            <label>
              SYMBIA_TOKEN
              <input
                readOnly
                autoComplete="off"
                spellCheck={false}
                value={token}
                onFocus={(e) => e.target.select()}
              />
            </label>
            <small>
              {t(
                '仅放入客户端的私密环境变量。请勿粘贴到聊天、共享配置或代码仓库。',
                'Use the client’s private environment variables. Keep it out of chats, shared configuration and repositories.',
              )}
            </small>
            <div className="row between wrap">
              <CopyButton text={token} label={t('复制令牌', 'Copy token')} />
              <button type="button" className="btn" onClick={() => setToken('')}>
                {t('已保存，继续', 'Saved, continue')}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}

export function TokenSettings() {
  const { s, t, name, send } = useStore()
  const [scopes, setScopes] = useState(['read'])
  return (
    <section id="mcp-tokens" className="panel stack">
      <div className="row between wrap">
        <h2>{t('MCP 访问令牌', 'MCP access tokens')}</h2>
        <Link to="/connect" className="text-link">
          {t('查看接入指南', 'Setup guide')}
        </Link>
      </div>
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
      <TokenForm scopes={scopes} setScopes={setScopes} />
    </section>
  )
}
