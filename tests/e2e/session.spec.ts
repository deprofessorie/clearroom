import { test, expect } from '@playwright/test'
import { dropFiles, removeJob, selectJob, setSlider, sliderValue } from './helpers'
import { strings } from '../../src/strings/en'

test('several images load and each keeps its own adjustments', async ({ page }) => {
  await page.goto('/')
  await dropFiles(page, ['receipt.jpg', 'blown.jpg', 'twelve-mp.png'])
  await expect(page.getByRole('listitem')).toHaveCount(3)
  await setSlider(page, strings.sharpen, 0.9)
  await selectJob(page, 2)
  expect(await sliderValue(page, strings.sharpen)).toBe(0)
  await selectJob(page, 1)
  expect(await sliderValue(page, strings.sharpen)).toBe(0.9)
})

test('an edited, unexported image is marked', async ({ page }) => {
  await page.goto('/')
  await dropFiles(page, ['receipt.jpg'])
  await setSlider(page, strings.sharpen, 0.5)
  await expect(page.getByRole('listitem').first()).toHaveAttribute('data-dirty', 'true')
})

test('removing an image leaves the others intact', async ({ page }) => {
  await page.goto('/')
  await dropFiles(page, ['receipt.jpg', 'blown.jpg'])
  await removeJob(page, 1)
  await expect(page.getByRole('listitem')).toHaveCount(1)
})