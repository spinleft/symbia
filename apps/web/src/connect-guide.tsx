import { useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  ArrowRight,
  Bot,
  ChevronRight,
  CheckCircle2,
  Download,
  FileCheck2,
  Plug,
  Puzzle,
  Terminal,
} from 'lucide-react'
import { Dialog, Login, Title } from './components'
import { useStore, loginPath } from './store'
import { CopyButton, TokenForm } from './access-token'
import './connect-guide.css'

const file = 'symbia-mcp.mjs'
const origin = window.location.origin
const pluginCommands = [
  'node symbia-mcp.mjs --prepare-plugin',
  'codex plugin marketplace add ./symbia-marketplace',
  'codex plugin add symbia@symbia-local',
].join('\n')

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <section className="guide-step">
      <span className="guide-number" aria-hidden>
        {number}
      </span>
      <div className="stack-sm">
        <h2>{title}</h2>
        {children}
      </div>
    </section>
  )
}

function Snippet({ text, label }: { text: string; label: string }) {
  return (
    <div className="guide-code">
      <pre tabIndex={0}>
        <code>{text}</code>
      </pre>
      <CopyButton key={text} text={text} label={label} />
    </div>
  )
}

type Setup = { plugin: boolean; scoped: boolean; attempts: boolean }

function AgentInstall({ plugin, scoped, attempts }: Setup) {
  const { t } = useStore()
  const [show, setShow] = useState(false)
  // Construct from the public site and selected features only. Never include
  // paths, account details, token values or user-provided input in a prompt.
  const prompt = [
    plugin
      ? t(
          '请帮我安装共栖的 Codex 个人经验库插件。',
          'Help me install the Symbia private library plugin for Codex.',
        )
      : t(
          '请为当前客户端添加名为 symbia 的本地 stdio MCP 服务。',
          'Add a local stdio MCP server named symbia to this client.',
        ),
    t(
      '请先检查 Node.js 24+ 和同名配置。保留已有配置，遇到冲突先问我。',
      'Check for Node.js 24+ and existing entries first. Preserve existing settings and ask about conflicts.',
    ),
    t(
      '从以下地址下载脚本和校验文件，放在固定目录。确认 SHA-256 一致后再运行。',
      'Save the script and checksum below in a permanent folder. Verify SHA-256 before running.',
    ),
    origin + '/downloads/' + file,
    origin + '/downloads/symbia-mcp.sha256',
    'SYMBIA_URL=' + origin,
    plugin
      ? t(
          '在该目录逐条运行，出错就停下。',
          'Run these from that directory in order. Stop on error.',
        ) +
        '\n' +
        pluginCommands
      : t(
          '用 node 启动 symbia-mcp.mjs 的绝对路径，向子进程传入以上站点地址。',
          'Run node with the absolute path to symbia-mcp.mjs and pass the site URL above to it.',
        ),
    attempts
      ? t('为个人尝试工具添加 --attempts 参数。', 'Add --attempts for personal trials.')
      : '',
    scoped
      ? t(
          '请说明如何私下设置并传递 SYMBIA_TOKEN。不要读取、输出或索取令牌。仅验证工具列表，不读写个人数据。',
          'Explain how I can set and forward SYMBIA_TOKEN privately. Never read, print or request the token. Verify the tool list only, without accessing personal records.',
        )
      : t(
          '只做公开检索，无需令牌。请用 search_knowledge 搜索「夜景摄影」验证，不提交任何内容。',
          'Use public search without a token. Test search_knowledge with “night photography”. Do not submit content.',
        ),
  ]
    .filter(Boolean)
    .join('\n')
  return (
    <>
      <button type="button" className="btn outline" onClick={() => setShow(true)}>
        <Bot />
        {t('让 Agent 帮我安装', 'Ask my agent to install')}
      </button>
      {show && (
        <Dialog
          title={t('把安装说明发给本机 Agent', 'Send instructions to your local agent')}
          onClose={() => setShow(false)}
        >
          <div className="stack-sm">
            <p>
              {t(
                '复制后发给能操作这台电脑的 Agent。完成安装后，回到本页继续授权或验证。',
                'Copy this into an agent that can configure this computer. Return here to authorize or test it.',
              )}
            </p>
            <Snippet text={prompt} label={t('复制安装说明', 'Copy instructions')} />
          </div>
        </Dialog>
      )}
    </>
  )
}

function DownloadStep(props: Setup) {
  const { t } = useStore()
  return (
    <Step number={1} title={t('下载共栖工具', 'Download the bridge')}>
      <p>
        {t('在运行 Agent 的电脑上安装 ', 'On the computer running your agent, install ')}
        <a
          className="text-link"
          href="https://nodejs.org/en/download"
          target="_blank"
          rel="noreferrer"
        >
          Node.js 24+
        </a>
        {t(
          '，将文件放进一个固定的文件夹。无需克隆仓库或安装其他依赖。',
          '. Keep the file in a permanent folder. No repository or npm install needed.',
        )}
      </p>
      <div className="row wrap">
        <a className="btn" href={'/downloads/' + file} download={file}>
          <Download />
          {t('下载 ', 'Download ')}
          {file}
        </a>
        <AgentInstall {...props} />
        <a className="text-link" href="/downloads/symbia-mcp.sha256" download="symbia-mcp.sha256">
          <FileCheck2 />
          {t('校验文件', 'Checksum')} · SHA-256
        </a>
      </div>
    </Step>
  )
}

function Access({
  plugin,
  scopes,
  setScopes,
}: {
  plugin: boolean
  scopes: string[]
  setScopes: (v: string[]) => void
}) {
  const { s, t } = useStore()
  return (
    <div className="guide-access stack-sm">
      {s.user ? (
        <>
          <TokenForm plugin={plugin} scopes={scopes} setScopes={setScopes} />
          <Link to="/settings#mcp-tokens" className="text-link">
            {t('管理或撤销已有令牌', 'Manage or revoke existing tokens')}
            <ArrowRight />
          </Link>
        </>
      ) : (
        <>
          <p>
            {t(
              '登录后可在这里创建令牌。登录完成后回到本页。',
              'Sign in to create a token here. Return to this tab when signed in.',
            )}
          </p>
          <div>
            {s.demo || !s.githubReady ? (
              <Login />
            ) : (
              <a className="btn" href={loginPath} target="_blank" rel="noreferrer">
                {t('在新标签页登录 GitHub', 'Sign in with GitHub in a new tab')}
              </a>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function PrivateEnvironment({ plugin }: { plugin: boolean }) {
  const { t } = useStore()
  const [windows, setWindows] = useState(navigator.userAgent.includes('Windows'))
  const launch = windows
    ? [
        '& {',
        ...(plugin ? ["  $env:SYMBIA_URL = '" + origin + "'"] : []),
        "  $secret = Read-Host 'SYMBIA_TOKEN' -AsSecureString",
        "  $env:SYMBIA_TOKEN = [Net.NetworkCredential]::new('', $secret).Password",
        '  try { codex } finally { $env:SYMBIA_TOKEN = $null }',
        '}',
      ]
    : [
        '(',
        ...(plugin ? ["  export SYMBIA_URL='" + origin + "'"] : []),
        "  printf 'SYMBIA_TOKEN '",
        '  read -rs SYMBIA_TOKEN',
        '  echo',
        '  export SYMBIA_TOKEN',
        '  codex',
        ')',
      ]
  return (
    <>
      <p>
        {t(
          '在客户端的私密环境变量中设置以下内容，再彻底退出并重新启动客户端。',
          'Set these in the client’s private environment, then fully quit and reopen the client.',
        )}
      </p>
      <dl className="guide-env">
        {plugin && (
          <>
            <dt>SYMBIA_URL</dt>
            <dd>{origin}</dd>
          </>
        )}
        <dt>SYMBIA_TOKEN</dt>
        <dd>{t('刚创建的共栖访问令牌', 'The Symbia access token you created')}</dd>
      </dl>
      <details>
        <summary className="row">
          <ChevronRight size={16} />
          {t('用 Codex CLI 临时连接一次', 'Connect for one Codex CLI session')}
        </summary>
        <div className="stack-sm">
          <p>
            {t(
              '在新的终端里运行，等提示出现后粘贴令牌并回车。输入时不会显示字符。',
              'Run in a new terminal. Paste the token at the hidden prompt and press Enter.',
            )}
          </p>
          <div className="row wrap">
            {['PowerShell', 'Bash / Zsh'].map((shell, i) => (
              <button
                type="button"
                key={shell}
                aria-pressed={windows === (i === 0)}
                className={'chip' + (windows === (i === 0) ? ' on' : '')}
                onClick={() => setWindows(i === 0)}
              >
                {shell}
              </button>
            ))}
          </div>
          <Snippet text={launch.join('\n')} label={t('复制启动命令', 'Copy launch command')} />
        </div>
      </details>
    </>
  )
}

function ClientConfig({ scoped, attempts }: { scoped: boolean; attempts: boolean }) {
  const { t } = useStore()
  const [choice, setChoice] = useState('cli')
  const format = scoped && choice === 'cli' ? 'toml' : choice
  const [path, setPath] = useState('')
  const example = navigator.userAgent.includes('Windows')
    ? 'C:/Tools/Symbia/' + file
    : '/Users/alex/Symbia/' + file
  const absolute = path
    .trim()
    .replace(/^"(.+)"$/, '$1')
    .replaceAll('\\', '/')
  const valid = /^(?:[a-z]:)?\/(?:[^\n\r]*\/)?symbia-mcp\.mjs$/i.test(absolute)
  const args = [absolute, ...(attempts ? ['--attempts'] : [])]
  const env = { SYMBIA_URL: origin }
  const config =
    format === 'toml'
      ? [
          '[mcp_servers.symbia]',
          'command = "node"',
          'args = ' + JSON.stringify(args),
          ...(scoped ? ['env_vars = ["SYMBIA_TOKEN"]'] : []),
          'env = { SYMBIA_URL = ' + JSON.stringify(origin) + ' }',
        ].join('\n')
      : JSON.stringify({ mcpServers: { symbia: { command: 'node', args, env } } }, null, 2)
  return (
    <>
      <label>
        {t('配置方式', 'Setup method')}
        <select value={format} onChange={(e) => setChoice(e.target.value)}>
          {!scoped && (
            <option value="cli">{t('Codex CLI · 一条命令', 'Codex CLI · one command')}</option>
          )}
          <option value="toml">Codex · config.toml</option>
          <option value="json">{t('其他 MCP 客户端 · JSON', 'Other MCP clients · JSON')}</option>
        </select>
      </label>
      {format === 'cli' ? (
        <>
          <p>
            {t(
              '在存放文件的目录打开 PowerShell、Bash 或 Zsh，运行下面的命令。',
              'Open PowerShell, Bash or Zsh in the folder containing the file. Run this command.',
            )}
          </p>
          <Snippet
            text={
              'codex mcp add symbia --env "SYMBIA_URL=' + origin + '" -- node "$PWD/' + file + '"'
            }
            label={t('复制命令', 'Copy command')}
          />
        </>
      ) : (
        <>
          <label>
            {t('文件的完整路径', 'Absolute file path')}
            <input
              type="text"
              value={path}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setPath(e.target.value)}
              placeholder={example}
            />
          </label>
          {absolute && !valid ? (
            <small role="alert" className="caution">
              {t(
                '请填写以 symbia-mcp.mjs 结尾的绝对路径。',
                'Enter an absolute path ending in symbia-mcp.mjs.',
              )}
            </small>
          ) : null}
          {!valid ? (
            <small>
              {t(
                '可在文件所在目录运行以下命令，将输出粘贴到上方。路径只在本页使用。',
                'Run this in the file’s folder and paste its output above. The path stays in this page.',
              )}
            </small>
          ) : null}
          {valid ? (
            <>
              <p>
                {format === 'toml'
                  ? t(
                      '把以下内容合并到 ~/.codex/config.toml，保留其他服务。',
                      'Merge into ~/.codex/config.toml. Keep your other servers.',
                    )
                  : t(
                      '把 symbia 合并到客户端的 mcpServers 中，保留其他服务。只适用于支持该 JSON 格式的客户端。',
                      'Merge symbia into mcpServers in clients supporting this JSON format. Keep your other servers.',
                    )}
              </p>
              <Snippet text={config} label={t('复制配置', 'Copy config')} />
            </>
          ) : (
            <Snippet
              text={"node -p \"require('node:path').resolve('symbia-mcp.mjs')\""}
              label={t('复制路径命令', 'Copy path command')}
            />
          )}
          {scoped && format === 'json' && (
            <small>
              {t(
                '请通过客户端的机密管理功能把 SYMBIA_TOKEN 传给 Node 子进程。不同客户端的设置方式可能不同。',
                'Use the client’s secret manager to pass SYMBIA_TOKEN to the Node subprocess. The exact setting varies by client.',
              )}
            </small>
          )}
        </>
      )}
    </>
  )
}

function Verify({ plugin, scopes, step }: { plugin: boolean; scopes: string[]; step: number }) {
  const { t } = useStore()
  const policy = plugin || scopes.some((k) => k.startsWith('experience:'))
  const search = !scopes.length || scopes.includes('read')
  const prompt = policy
    ? t(
        '请调用共栖的 experience_policy，告诉我能否读取、保存私密经验。不要读取或写入任何记录。',
        'Call Symbia experience_policy and report read and save access. Do not read or write any records.',
      )
    : search
      ? t(
          '请用共栖的 search_knowledge 搜索「夜景摄影」，列出相关帖子和来源。',
          'Use Symbia search_knowledge to search for “night photography”. List related posts and sources.',
        )
      : t(
          '请列出共栖提供的 MCP 工具，先不要读取或提交任何内容。',
          'List the Symbia MCP tools without reading or submitting any content.',
        )
  return (
    <Step number={step} title={t('在新对话里验证', 'Test in a new chat')}>
      <p>
        {t(
          '重新启动客户端，新建对话并发送下面这句话。',
          'Restart the client and send this in a new chat.',
        )}
      </p>
      <Snippet text={prompt} label={t('复制提问', 'Copy prompt')} />
      <div className="guide-success">
        <CheckCircle2 size={17} />
        <span>
          {policy
            ? t(
                'canRead 为 true 表示可读取。保存需要 canWrite 为 true，且已开启「自动私密保存」。',
                'canRead must be true to read. Saving requires canWrite to be true and private auto-save enabled.',
              )
            : search
              ? t(
                  '看到工具返回搜索结果或空列表，就已连通。',
                  'A tool response with results or an empty list confirms the connection.',
                )
              : t(
                  '看到共栖工具说明客户端已加载配置。具体权限由令牌决定。',
                  'Seeing the tools confirms the configuration loaded. Your token controls access.',
                )}
        </span>
      </div>
    </Step>
  )
}

function Instructions({ plugin }: { plugin: boolean }) {
  const { t } = useStore()
  const [scoped, setScoped] = useState(plugin)
  const [scopes, setScopes] = useState([plugin ? 'experience:read' : 'read'])
  const attempts = scopes.some((k) => k.startsWith('attempt:'))
  return (
    <div className="panel guide-steps">
      <DownloadStep plugin={plugin} scoped={scoped} attempts={scoped && attempts} />
      {plugin ? (
        <Step number={2} title={t('安装 Codex 插件', 'Install the Codex plugin')}>
          <p>
            {t(
              '在文件所在目录打开终端。用支持插件的 Codex CLI 逐行执行，每行成功后再运行下一行。',
              'Open a terminal in the file’s folder. With a plugin-enabled Codex CLI, run each line after the previous one succeeds.',
            )}
          </p>
          <Snippet text={pluginCommands} label={t('复制安装命令', 'Copy commands')} />
          <small>
            {t(
              '保留脚本和生成的 symbia-marketplace 目录。请勿同时添加同名 MCP 服务。',
              'Keep the file and generated symbia-marketplace folder in place. Avoid a second MCP server named symbia.',
            )}
          </small>
        </Step>
      ) : (
        <Step number={2} title={t('在客户端添加 MCP', 'Add the MCP server')}>
          <label className="row">
            <input type="checkbox" checked={scoped} onChange={(e) => setScoped(e.target.checked)} />
            {t(
              '使用访问令牌，授权投稿、私密经验或个人尝试',
              'Use a token for contributions, private experiences or attempts',
            )}
          </label>
          {!scoped ? (
            <small>
              {t(
                '只搜索公开内容可跳过授权，无需登录。',
                'Public search works without a token or sign-in.',
              )}
            </small>
          ) : (
            <>
              <Access plugin={false} scopes={scopes} setScopes={setScopes} />
              {attempts && (
                <small>
                  {t(
                    '已为尝试工具加入 --attempts 参数。',
                    'The --attempts option is included for private trials.',
                  )}
                </small>
              )}
            </>
          )}
          <ClientConfig scoped={scoped} attempts={scoped && attempts} />
        </Step>
      )}
      {scoped && (
        <Step
          number={3}
          title={
            plugin
              ? t('授权个人经验库', 'Authorize your library')
              : t('将令牌交给客户端', 'Pass the token to the client')
          }
        >
          {plugin && <Access plugin scopes={scopes} setScopes={setScopes} />}
          <PrivateEnvironment plugin={plugin} />
        </Step>
      )}
      <Verify plugin={plugin} step={scoped ? 4 : 3} scopes={scoped ? scopes : []} />
    </div>
  )
}

export default function ConnectGuide() {
  const { t } = useStore()
  const [params, setParams] = useSearchParams()
  const plugin = params.get('mode') === 'plugin'
  if (
    !/^https:\/\/[a-zA-Z0-9._-]+(?::\d+)?$/.test(origin) &&
    !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(origin)
  )
    return (
      <p>
        {t(
          '请使用 HTTPS 站点或本机 localhost 打开接入指南。',
          'Open this guide on an HTTPS site or localhost.',
        )}
      </p>
    )
  const options = [
    {
      title: t('MCP 服务', 'MCP server'),
      icon: Terminal,
      hint: t(
        '搜索社区、查找案例，也可按需授权投稿和私密工具。',
        'Search the community and optionally authorize posting or private tools.',
      ),
    },
    {
      title: t('Codex 插件', 'Codex plugin'),
      icon: Puzzle,
      hint: t(
        '只连接个人经验库，用技能找回经验或保存实践摘要。',
        'Use a skill to recall or save private experiences only.',
      ),
    },
  ]
  return (
    <div className="guide">
      <Title icon={Plug}>{t('接入 MCP 与插件', 'Connect MCP and plugins')}</Title>
      <p>
        {t(
          '选择一种方式，让你常用的 Agent 访问共栖。推理由客户端负责，无需填写模型密钥。',
          'Choose one way to connect your agent to Symbia. Your client provides the model. No model key is needed here.',
        )}
      </p>
      <div className="guide-choices">
        {options.map(({ title, hint, icon: Icon }, i) => (
          <button
            type="button"
            key={i}
            aria-pressed={plugin === (i === 1)}
            onClick={() => setParams(i ? { mode: 'plugin' } : {}, { replace: true })}
          >
            <Icon />
            <span>
              <strong>{title}</strong>
              <small>{hint}</small>
            </span>
            <span className="guide-dot" />
          </button>
        ))}
      </div>
      <Instructions key={String(plugin)} plugin={plugin} />
      <details className="guide-help panel">
        <summary className="row">
          <ChevronRight size={16} />
          {t('没有看到工具，或提示权限不足？', 'Missing tools or a permission error?')}
        </summary>
        <ul className="stack-sm">
          <li>
            {t(
              '用 node --version 确认版本至少为 24。检查脚本路径、文件名和客户端能否运行 node。',
              'Check node --version for version 24 or later. Verify the file path, filename and access to node.',
            )}
          </li>
          <li>
            {t(
              '共栖使用本地 stdio。SYMBIA_URL 填站点根地址，不能把它当成远程 MCP 地址。',
              'Symbia runs over local stdio. SYMBIA_URL is the site origin. It cannot be used as a remote MCP endpoint.',
            )}{' '}
            <code>{origin}</code>
          </li>
          <li>
            {t(
              '出现 401 或 403 时，核对令牌权限和客户端传入的环境变量。切换配置后请重启客户端。',
              'For 401 or 403, check the scopes and the variables passed to the process. Restart after changes.',
            )}
          </li>
          <li>
            {t(
              '指定 SYMBIA_NO_RETENTION=1 会阻止写入，并让保存策略检查在本地返回关闭状态。',
              'SYMBIA_NO_RETENTION=1 blocks writes and returns an offline disabled policy.',
            )}
          </li>
        </ul>
      </details>
      <div className="row wrap">
        <a
          className="text-link"
          href={
            'https://github.com/spinleft/symbia/blob/main/docs/protocol/' +
            (plugin ? 'experiences.md' : 'README.md')
          }
          rel="noreferrer"
          target="_blank"
        >
          {t('完整工具说明', 'Tool reference')} ↗
        </a>
        <a
          className="text-link"
          href="https://developers.openai.com/codex/mcp/"
          rel="noreferrer"
          target="_blank"
        >
          {t('Codex 官方配置指南', 'Codex MCP guide')} ↗
        </a>
        <Link className="text-link" to="/privacy">
          {t('数据和隐私', 'Privacy')}
        </Link>
      </div>
    </div>
  )
}
