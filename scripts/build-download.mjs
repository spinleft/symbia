import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'
import { readPlugin } from '../apps/mcp/marketplace.ts'

const folder = 'apps/web/dist/downloads'
const filename = 'symbia-mcp.mjs'
const { outputFiles } = await build({
  entryPoints: ['apps/mcp/index.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  define: { SYMBIA_PLUGIN_FILES: JSON.stringify(readPlugin()) },
  write: false,
})
const bytes = outputFiles[0].contents
const digest = createHash('sha256').update(bytes).digest('hex')
mkdirSync(folder, { recursive: true })
writeFileSync(`${folder}/${filename}`, bytes)
writeFileSync(`${folder}/symbia-mcp.sha256`, `${digest}  ${filename}\n`)
