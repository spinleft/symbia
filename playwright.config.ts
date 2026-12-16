import { defineConfig } from '@playwright/test'
import { randomUUID } from 'node:crypto'
const baseURL = 'http://127.0.0.1:3199'
export default defineConfig({
  testDir: './tests',
  testMatch: 'browser.spec.ts',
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
    env: { PORT: '3199', SYMBIA_DEMO_DIR: '.data/test-' + randomUUID() },
  },
})
