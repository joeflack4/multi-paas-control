import { defineConfig, devices } from '@playwright/test'

// The built pages, the real server with its content policy, and the made-up nodes. The test starts them itself.
export default defineConfig({
  testDir: 'e2e',
  testMatch: 'real*.spec.ts',
  globalSetup: './test/setup/database.ts',
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? 'line' : 'list',
  use: { ...devices['Desktop Chrome'], baseURL: 'http://localhost:4340', trace: 'retain-on-failure' },
})
