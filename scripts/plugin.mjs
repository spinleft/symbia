import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Build a machine-local marketplace. Only paths and variable names go into
// configuration. The host supplies credentials to the stdio process at runtime.
const root = resolve('dist/symbia-marketplace')
const plugin = resolve(root, 'plugins/symbia')
const index = resolve(root, '.agents/plugins')
mkdirSync(index, { recursive: true })
cpSync('plugins/symbia', plugin, { recursive: true })
function json(path, data) {
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n')
}
json(resolve(index, 'marketplace.json'), {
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
json(resolve(plugin, '.mcp.json'), {
  mcpServers: {
    symbia: {
      command: process.execPath,
      args: [resolve('apps/mcp/dist/index.js'), '--experiences-only'],
      env_vars: ['SYMBIA_URL', 'SYMBIA_TOKEN', 'SYMBIA_NO_RETENTION'],
    },
  },
})
console.log(root)
