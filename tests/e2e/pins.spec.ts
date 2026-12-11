import { test, expect } from '@playwright/test'
import { dropGeneratedDoc, dropImage, dragPin, pinPos, warpKind } from './helpers'
import { strings } from '../../src/strings/en'

test('dragging a corner updates the document edges', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  const before = await pinPos(page, 'top-left')   // pins start on the image corners, not the origin
  const trBefore = await pinPos(page, 'top-right')
  await dragPin(page, 'top-left', 40, 30)
  expect(await warpKind(page)).toBe('corners')
  const after = await pinPos(page, 'top-left')
  const trAfter = await pinPos(page, 'top-right')
  expect(Math.abs(after[0] - before[0] - 40)).toBeLessThanOrEqual(1)
  expect(Math.abs(after[1] - before[1] - 30)).toBeLessThanOrEqual(1)
  expect(Math.abs(trAfter[0] - trBefore[0])).toBeLessThanOrEqual(1)
  expect(Math.abs(trAfter[1] - trBefore[1])).toBeLessThanOrEqual(1)
})

test('keyboard nudges a focused pin by 1 px, 10 with Shift', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  const start = await pinPos(page, 'top-left')
  await page.getByRole('slider', { name: strings.pinTopLeft }).focus()
  await page.keyboard.press('ArrowLeft')
  const clamped = await pinPos(page, 'top-left')
  expect(clamped[0] - start[0]).toBeCloseTo(0, 5)
  expect(clamped[1] - start[1]).toBeCloseTo(0, 5)
  await page.keyboard.press('ArrowRight')
  const nudged = await pinPos(page, 'top-left')
  expect(nudged[0] - start[0]).toBeCloseTo(1, 5)
  expect(nudged[1] - start[1]).toBeCloseTo(0, 5)
  await page.keyboard.press('Shift+ArrowDown')
  const nudged10 = await pinPos(page, 'top-left')
  expect(nudged10[1] - start[1]).toBeCloseTo(10, 5)
})

test('auto-detect warns when corners cannot be found', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  await page.getByRole('button', { name: strings.autoDetect }).click()
  await expect(page.getByRole('status').filter({ hasText: strings.warnLowConfidence })).toBeVisible()
})

test('auto-detect fills pins from a clear document', async ({ page }) => {
  await page.goto('/')
  await dropGeneratedDoc(page)
  const before = await pinPos(page, 'top-left')
  expect(before).toEqual([0, 0])
  await page.getByRole('button', { name: strings.autoDetect }).click()
  await expect.poll(async () => {
    const p = await pinPos(page, 'top-left')
    return Math.abs(p[0] - 80) <= 8 && Math.abs(p[1] - 100) <= 8
  }).toBe(true)
  await expect(page.locator('.pin-layer__status')).toHaveText('')
})

test('pin hit targets are at least 44 px while drawn at 12', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  const box = await page.getByRole('slider', { name: strings.pinTopLeft }).boundingBox()
  expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44)
})
