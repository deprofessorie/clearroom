import { test, expect } from '@playwright/test'
import { strings } from '../../src/strings/en'
import { dropImage, setSlider } from './helpers'

async function canvasMean(page: import('@playwright/test').Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.querySelector('canvas') as HTMLCanvasElement | null
    if (!c) throw new Error('no canvas')
    const ctx = c.getContext('2d')
    if (!ctx) throw new Error('no ctx')
    const w = c.width
    const h = c.height
    const s = 40
    const x = Math.max(0, Math.floor(w / 2 - s / 2))
    const y = Math.max(0, Math.floor(h / 2 - s / 2))
    const d = ctx.getImageData(x, y, s, s).data
    let sum = 0
    let n = 0
    for (let i = 0; i < d.length; i += 4) {
      sum += (d[i] + d[i + 1] + d[i + 2]) / 3
      n++
    }
    return n === 0 ? 0 : sum / n
  })
}

test('preview reflects adjustments', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  await page.locator('[data-testid="pin-top-left"]').waitFor()
  // Wait for initial preview render to settle.
  await expect.poll(async () => canvasMean(page), { timeout: 8000 }).toBeGreaterThan(0)
  const before = await canvasMean(page)
  await setSlider(page, strings.exposure, 4)
  await expect
    .poll(async () => Math.abs((await canvasMean(page)) - before), { timeout: 8000 })
    .toBeGreaterThan(5)
  await expect(page.getByRole('status').filter({ hasText: strings.error })).toHaveCount(0)
})

test('preset applies aspect and snap', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  await page.locator('[data-testid="pin-top-left"]').waitFor()
  await page.getByRole('button', { name: strings.presetReceipt, exact: true }).click()
  await expect(page.getByRole('combobox', { name: strings.aspectLabel })).toHaveValue('receipt')
  await expect(page.getByLabel(strings.snapToPaper)).toBeChecked()
  await expect(page.getByRole('status').filter({ hasText: strings.error })).toHaveCount(0)
})
