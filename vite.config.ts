import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  test: {
    // Unit tests only. Playwright specs live under tests/e2e as *.spec.ts and
    // are run by `npm run e2e`, never by Vitest.
    include: ['tests/**/*.test.ts'],
    // Real browsers, not stubs: the core decodes with createImageBitmap and
    // reads pixels through OffscreenCanvas, neither of which exists in Node.
    browser: {
      enabled: true,
      provider: playwright(),
      instances: [{ browser: 'chromium' }],
    },
  },
})
