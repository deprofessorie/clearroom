import { test, expect } from '@playwright/test'
import { dropImage, pressEnd, setSlider, sliderValue } from './helpers'
import { strings } from '../../src/strings/en'

test('the flatten slider is on for documents and off for photos', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  await page.locator('[data-testid="pin-top-left"]').waitFor()
  expect(await sliderValue(page, strings.flatten)).toBeGreaterThan(0)
  await page.getByRole('radio', { name: strings.modePhoto }).check()
  expect(await sliderValue(page, strings.flatten)).toBe(0)
})

test('reset restores every op to its default', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  await page.locator('[data-testid="pin-top-left"]').waitFor()
  await setSlider(page, strings.sharpen, 1)
  await page.getByRole('button', { name: strings.reset }).click()
  expect(await sliderValue(page, strings.sharpen)).toBe(0)
})

test('a slider never leaves the valid range', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  await page.locator('[data-testid="pin-top-left"]').waitFor()
  await pressEnd(page, strings.sharpen)
  expect(await sliderValue(page, strings.sharpen)).toBe(1)
})

test('undo returns to the previous op list', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  await page.locator('[data-testid="pin-top-left"]').waitFor()
  await setSlider(page, strings.sharpen, 0.8)
  await page.keyboard.press('Control+z')
  expect(await sliderValue(page, strings.sharpen)).toBe(0)
})