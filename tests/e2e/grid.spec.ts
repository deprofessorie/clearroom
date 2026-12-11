import { test, expect } from '@playwright/test'
import { dropImage, dragNode, nodeImagePos, nodeOffsetAt } from './helpers'
import { strings } from '../../src/strings/en'

test('interior nodes are hidden until the grid mode is chosen', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  await expect(page.getByRole('slider', { name: /node/ })).toHaveCount(0)
  await page.getByRole('radio', { name: strings.warpGrid }).check()
  await expect(page.getByRole('slider', { name: /node/ }).first()).toBeVisible()
})

test('changing density keeps existing deformation', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  await page.getByRole('radio', { name: strings.warpGrid }).check()
  await dragNode(page, 1, 1, 30, 20) // grid index, at the default density
  const before = await nodeOffsetAt(page, 0.5, 0.5) // surface parameter (u,v) — a different space
  await page.getByRole('button', { name: strings.gridDensity6 }).click() // density 6, not 4 — see R79 tolerance correction below
  const after = await nodeOffsetAt(page, 0.5, 0.5)
  // "preserved" means the surface is still displaced where it was, within a
  // node spacing — not merely "not exactly zero", which rounding noise satisfies
  expect(Math.abs(after[0] - before[0])).toBeLessThanOrEqual(2)
  expect(Math.abs(after[1] - before[1])).toBeLessThanOrEqual(2)
})

test('a node cannot be dragged outside the frame', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  await page.getByRole('radio', { name: strings.warpGrid }).check()
  await dragNode(page, 0, 0, -500, -500)
  const p = await nodeImagePos(page, 0, 0)
  expect(p[0]).toBeGreaterThanOrEqual(0)
  expect(p[1]).toBeGreaterThanOrEqual(0)
})