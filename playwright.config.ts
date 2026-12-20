import { defineConfig } from '@playwright/test'
import { randomUUID } from 'node:crypto'
const port = process.env.SYMBIA_TEST_PORT || '3199'
const baseURL = 'http://127.0.0.1:' + port
export default defineConfig({
  testDir: './tests',
  testMatch: [
    'browser.spec.ts',
    'night.spec.ts',
    'automation.spec.ts',
    'personal-tokens.spec.ts',
    'connect.spec.ts',
  ],
  workers: 1,
  timeout: 45000,
  use: {
    baseURL,
    channel: process.platform === 'win32' ? 'msedge' : undefined,
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node apps/server/dist/index.js --demo',
    url: baseURL + '/healthz',
    timeout: 60000,
    env: {
      PORT: port,
      PERSONAL_AUTOMATION: 'wake',
      PUBLIC_BUDGET_UNIT: 'usd',
      PUBLIC_BUDGET_USD: '2',
      PUBLIC_ANSWER_BUDGET_USD: '1',
      SYMBIA_DEMO_DIR: '.data/test-' + randomUUID(),
    },
  },
})
