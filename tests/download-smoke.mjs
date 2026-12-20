import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from '@modelcontextprotocol/sdk/client/stdio.js'
import { buildApp } from '../apps/server/server.ts'
import { openStore } from '../packages/database/index.ts'

const { app } = await buildApp(await openStore(), {
  web: resolve('apps/web/dist'),
  demo: true,
  origin: 'http://localhost:3000',
  publicKey: '',
  budget: 0,
  encryptionKey: '',
  githubId: '',
  githubSecret: '',
  adminGithubId: '',
})

async function download(filename, type) {
  const response = await app.inject('/downloads/' + filename)
  assert.equal(response.statusCode, 200)
  assert.equal(response.headers['content-type'], type)
  assert.equal(response.headers['content-disposition'], `attachment; filename="${filename}"`)
  assert.equal(response.headers['cache-control'], 'no-store')
  assert.equal(response.headers['x-content-type-options'], 'nosniff')
  return response.rawPayload
}

// Run the actual HTTP payload outside the repo, with a separate working directory.
const dir = mkdtempSync(resolve(tmpdir(), 'symbia download-'))
const file = resolve(dir, 'symbia-mcp.mjs')
const cwd = resolve(dir, 'working directory')
const token = 'download-smoke-secret'
function run(...args) {
  const result = spawnSync(process.execPath, [file, ...args], {
    cwd,
    env: { ...getDefaultEnvironment(), SYMBIA_TOKEN: token },
    encoding: 'utf8',
    timeout: 10000,
  })
  assert.ifError(result.error)
  assert.ok(!result.stdout.includes(token) && !result.stderr.includes(token))
  return result
}

async function tools(command, args) {
  const client = new Client({ name: 'download-smoke', version: '1' })
  try {
    await client.connect(
      new StdioClientTransport({
        command,
        args,
        cwd,
        env: {
          SYMBIA_URL: 'https://example.invalid',
          SYMBIA_TOKEN: token,
          SYMBIA_NO_RETENTION: '1',
        },
      }),
    )
    const policy = await client.callTool({ name: 'experience_policy', arguments: {} })
    assert.equal(policy.structuredContent?.mode, 'off')
    return (await client.listTools()).tools.map((tool) => tool.name).sort()
  } finally {
    await client.close()
  }
}

try {
  const bytes = await download('symbia-mcp.mjs', 'application/octet-stream')
  const hash = await download('symbia-mcp.sha256', 'text/plain; charset=utf-8')
  const expected = createHash('sha256').update(bytes).digest('hex')
  assert.equal(hash.toString(), `${expected}  symbia-mcp.mjs\n`)
  for (const path of ['/downloads', '/downloads/unknown', '/downloads/other.mjs']) {
    assert.equal((await app.inject(path)).statusCode, 404)
  }
  writeFileSync(file, bytes)
  mkdirSync(cwd)
  for (const args of [[], ['--attempts'], ['--experiences-only']]) {
    const missing = run(...args)
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /SYMBIA_URL/)
    assert.equal(missing.stdout, '')
  }
  const normal = await tools(process.execPath, [file])
  assert.ok(normal.includes('search_knowledge') && !normal.includes('start_attempt'))
  assert.deepEqual(
    await tools(process.execPath, [file, '--attempts']),
    [...normal, 'start_attempt', 'find_attempts', 'record_attempt'].sort(),
  )

  const prepared = run('--prepare-plugin')
  assert.equal(prepared.status, 0, prepared.stderr)
  const root = resolve(cwd, 'symbia-marketplace')
  assert.equal(prepared.stdout.trim(), root)
  const json = (path) => {
    const text = readFileSync(path, 'utf8')
    assert.ok(!text.includes(token))
    return JSON.parse(text)
  }
  const marketplace = json(resolve(root, '.agents/plugins/marketplace.json'))
  const plugin = resolve(root, marketplace.plugins[0].source.path)
  for (const path of [
    '.codex-plugin/plugin.json',
    'hooks/hooks.json',
    'hooks/start.cjs',
    'skills/symbia-experience/SKILL.md',
  ]) {
    assert.deepEqual(
      readFileSync(resolve(plugin, path)),
      readFileSync(resolve('plugins/symbia', path)),
    )
  }
  const configPath = resolve(plugin, '.mcp.json')
  const config = json(configPath).mcpServers.symbia
  assert.deepEqual(config, {
    command: process.execPath,
    args: [file, '--experiences-only'],
    env_vars: ['SYMBIA_URL', 'SYMBIA_TOKEN', 'SYMBIA_NO_RETENTION'],
  })
  assert.deepEqual(await tools(config.command, config.args), [
    'experience_policy',
    'save_experience',
    'search_experiences',
  ])
  writeFileSync(configPath, 'local edits')
  assert.equal(run('--prepare-plugin').status, 1)
  assert.equal(readFileSync(configPath, 'utf8'), 'local edits')
} finally {
  rmSync(dir, { recursive: true, force: true })
  await app.close()
}
