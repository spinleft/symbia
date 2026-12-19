import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

// Exercise the generated marketplace, including its executable and flags.
// Listing tools should never need credentials or a running instance.
const root = resolve('dist/symbia-marketplace')
const json = (path) => JSON.parse(readFileSync(path, 'utf8'))
const marketplace = json(resolve(root, '.agents/plugins/marketplace.json'))
const plugin = resolve(root, marketplace.plugins.find((p) => p.name === 'symbia').source.path)
const manifest = json(resolve(plugin, '.codex-plugin/plugin.json'))
const config = json(resolve(plugin, manifest.mcpServers)).mcpServers.symbia
assert.equal(config.command, process.execPath)
assert.deepEqual(config.args, [resolve('apps/mcp/dist/index.js'), '--experiences-only'])
const host = {
  SYMBIA_URL: 'http://localhost:3000',
  SYMBIA_TOKEN: 'plugin-smoke-fixture',
  SYMBIA_NO_RETENTION: '1',
}
assert.deepEqual(config.env_vars.toSorted(), Object.keys(host).sort())
assert.equal(config.env, undefined)
const client = new Client({ name: 'plugin-smoke', version: '1' })
try {
  await client.connect(
    new StdioClientTransport({
      command: config.command,
      args: config.args,
      env: Object.fromEntries(config.env_vars.map((key) => [key, host[key]])),
    }),
  )
  const result = await client.listTools()
  assert.deepEqual(result.tools.map((tool) => tool.name).sort(), [
    'experience_policy',
    'save_experience',
    'search_experiences',
  ])
  const policy = await client.callTool({ name: 'experience_policy', arguments: {} })
  assert.equal(policy.structuredContent?.mode, 'off')
  assert.equal(policy.structuredContent?.canWrite, false)
} finally {
  await client.close()
}
