import { defineConfig, devices } from '@playwright/test'

// The built pages, with every /api call answered in the test. A port of its own, beside the dev ports.
const url = 'http://localhost:4330'

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.spec.ts',
  testIgnore: 'real*.spec.ts', // Have their own config
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? 'line' : 'list',
  use: { ...devices['Desktop Chrome'], baseURL: url, trace: 'retain-on-failure' },
  webServer: {
    command: 'vite build --outDir ../../dist/e2e && vite preview --outDir ../../dist/e2e --port 4330 --strictPort',
    url,
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
