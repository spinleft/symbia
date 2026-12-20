import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

// Explicit build inputs keep local config (especially .mcp.json) out of downloads.
export function readPlugin() {
  const paths = [
    '.codex-plugin/plugin.json',
    'hooks/hooks.json',
    'hooks/start.cjs',
    'skills/symbia-experience/SKILL.md',
  ]
  return Object.fromEntries(
    paths.map((path) => [path, readFileSync(resolve('plugins/symbia', path), 'utf8')]),
  )
}

export function writeMarketplace(
  root: string,
  bridge: string,
  files: Record<string, string>,
  overwrite = false,
) {
  // A downloaded bridge always claims a new directory before writing anything.
  mkdirSync(root, { recursive: overwrite })
  function write(path: string, text: string) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text, { flag: overwrite ? 'w' : 'wx' })
  }
  function json(path: string, data: unknown) {
    write(path, JSON.stringify(data, null, 2) + '\n')
  }
  const plugin = resolve(root, 'plugins/symbia')
  for (const [path, text] of Object.entries(files)) write(resolve(plugin, path), text)
  json(resolve(plugin, '.mcp.json'), {
    mcpServers: {
      symbia: {
        command: process.execPath,
        args: [bridge, '--experiences-only'],
        env_vars: ['SYMBIA_URL', 'SYMBIA_TOKEN', 'SYMBIA_NO_RETENTION'],
      },
    },
  })
  json(resolve(root, '.agents/plugins/marketplace.json'), {
    name: 'symbia-local',
    plugins: [
      {
        name: 'symbia',
        source: { source: 'local', path: './plugins/symbia' },
        policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
        category: 'Productivity',
      },
    ],
  })
}
