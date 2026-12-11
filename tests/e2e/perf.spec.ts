import { test, expect } from '@playwright/test'
import { timeExport } from './helpers'

// Performance gate, separate from the functional suite (`npm run e2e:perf`).
// A wall-clock budget measured alongside parallel browsers reflects machine load,
// so this runs in its own low-parallelism project. The 6000ms threshold is the
// spec budget (12 MP export, warmed worker lane) and is never loosened here.
test('a 12 MP export completes inside the budget', async ({ page }) => {
  // Warmup + min-of-2 keeps cold-start/worker noise out of the reading. Each attempt
  // reloads first so every export is measured in a single 12 MP session, and the
  // test timeout covers three exports plus three 12 MP decodes.
  test.setTimeout(150_000)
  async function measure(): Promise<number> {
    await page.goto('/')
    return timeExport(page, 'twelve-mp.png')
  }
  const warmup = await measure()
  console.log('[perf] warmup ms', warmup)
  const run1 = await measure()
  console.log('[perf] run1 ms', run1)
  const run2 = await measure()
  console.log('[perf] run2 ms', run2)
  const min = Math.min(run1, run2)
  console.log('[perf] min ms', min)
  expect(min).toBeLessThan(6000)
})
