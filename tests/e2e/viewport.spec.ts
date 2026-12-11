import { test, expect } from '@playwright/test'
import { dropImage, pan, readScale, readTransform, roundTripPixel } from './helpers'

test('fits on load, zooms with wheel, and pans', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  await expect.poll(async () => readScale(page)).not.toBe(1)

  const before = await readScale(page)
  const box = await page.locator('[data-testid="viewport"]').boundingBox()
  if (!box) throw new Error('viewport not found')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, -240)
  await expect.poll(async () => readScale(page)).toBeGreaterThan(before)

  const transform = await readTransform(page)
  await pan(page, 80, 40)
  expect(await readTransform(page)).not.toEqual(transform)
})

test('round-trips a screen point back to the same image point', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  await expect.poll(async () => readScale(page)).not.toBe(1)

  // within half a pixel: the transform travels through string attributes, so
  // exact float equality across that boundary is a coin flip that teaches nothing
  const back = await roundTripPixel(page, 300, 200)
  expect(Math.abs(back[0] - 300)).toBeLessThanOrEqual(0.5)
  expect(Math.abs(back[1] - 200)).toBeLessThanOrEqual(0.5)
})