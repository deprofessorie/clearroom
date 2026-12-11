import { test, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { strings } from '../../src/strings/en'
import { dropImage, keyboardOnlyFlow } from './helpers'

test('a blown highlight produces a visible, plain-language warning', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'blown.jpg')
  await expect(page.getByRole('status').filter({ hasText: strings.warnClipped })).toBeVisible()
})

test('no critical axe violations on the main screen', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  await page.locator('[data-testid="pin-top-left"]').waitFor()
  const r = await new AxeBuilder({ page }).analyze()
  expect(r.violations.filter((v) => v.impact === 'critical')).toEqual([])
})

test('the whole document flow runs from the keyboard alone', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'receipt.jpg')
  await page.locator('[data-testid="pin-top-left"]').waitFor()
  await keyboardOnlyFlow(page)
  await expect(page.getByRole('status').filter({ hasText: strings.error })).toHaveCount(0)
})
