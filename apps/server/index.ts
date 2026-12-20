import { resolve } from 'node:path'
import { existsSync, mkdirSync } from 'node:fs'
import { openStore } from '../../packages/database/index.ts'
import { buildApp } from './server.ts'
import { publicInference } from './public-inference.ts'
import { personalDeepSeek } from './personal-deepseek.ts'
import { publicBudget } from './budget.ts'
if (existsSync('.env')) process.loadEnvFile()
const env = process.env
const demo = process.argv.includes('--demo')
if (demo && (env.NODE_ENV === 'production' || env.RENDER)) throw Error('Demo is local only')
if (!demo && !env.DATABASE_URL)
  throw Error('DATABASE_URL required, use npm run demo for a local sandbox')
const port = Number(env.PORT || 3000)
const origin = new URL(
  (!demo && (env.SITE_URL || env.RENDER_EXTERNAL_URL)) || 'http://localhost:' + port,
).origin
if (demo) mkdirSync('.data', { recursive: true })
const inference = publicInference(env, demo)
const personal = personalDeepSeek(env, demo)
const limits = publicBudget(env)
const automation = env.PERSONAL_AUTOMATION?.trim() || (demo ? 'wake' : 'off')
if (automation !== 'off' && automation !== 'wake' && automation !== 'resident')
  throw Error('PERSONAL_AUTOMATION must be off, wake or resident')
const db = await openStore(
  demo ? { dir: env.SYMBIA_DEMO_DIR || '.data/demo' } : { url: env.DATABASE_URL },
)
const { app } = await buildApp(db, {
  origin,
  demo,
  githubId: env.GITHUB_CLIENT_ID || '',
  githubSecret: env.GITHUB_CLIENT_SECRET || '',
  adminGithubId: env.ADMIN_GITHUB_ID || '',
  encryptionKey: demo ? '' : env.ENCRYPTION_KEY || '',
  ...inference,
  personalDeepSeek: personal,
  ...limits,
  automation,
  modelProviders: !demo && env.MODEL_PROVIDERS_JSON ? JSON.parse(env.MODEL_PROVIDERS_JSON) : [],
  web: resolve('apps/web/dist'),
})
await app.listen({ host: demo ? '127.0.0.1' : '0.0.0.0', port })
console.log('Symbia ' + (demo ? '· local demo ' : '') + '→ ' + origin)
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void app.close())
