import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  use: {
    baseURL: process.env.WAFERVISION_URL || 'http://127.0.0.1:5173',
    headless: true,
    viewport: { width: 1440, height: 900 },
  },
})
