import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  timeout: 120_000,
  use: {
    baseURL: process.env.FRONTEND_URL || 'http://127.0.0.1:4173',
    viewport: { width: 1600, height: 900 },
    screenshot: 'only-on-failure',
  },
  webServer: process.env.FRONTEND_URL
    ? undefined
    : {
        command: 'PORT=4173 node server.mjs',
        port: 4173,
        reuseExistingServer: true,
        timeout: 30_000,
      },
})
