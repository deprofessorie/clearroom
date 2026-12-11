import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  use: {
    baseURL: 'http://localhost:4173',
    trace: 'on-first-retry',
  },
  projects: [
    // Functional/a11y suite. The 12 MP wall-clock budget lives in perf.spec.ts and runs
    // through the separate `perf` project, because a timing assertion on a shared dev
    // machine measures machine load, not the app (the budget itself is never loosened).
    { name: 'app', testIgnore: /perf\.spec\.ts/, use: { ...devices['Desktop Chrome'] } },
    { name: 'perf', testMatch: /perf\.spec\.ts/, fullyParallel: false, use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    command: 'npm run dev -- --port 4173 --strictPort',
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
  },
})
