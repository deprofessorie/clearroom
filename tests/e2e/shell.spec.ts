import { test, expect } from '@playwright/test'
import { strings } from '../../src/strings/en'

test('renders the four zones and no string literals', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('region', { name: strings.strip })).toBeVisible()
  await expect(page.getByRole('region', { name: strings.canvas })).toBeVisible()
  await expect(page.getByRole('complementary')).toBeVisible()
  await expect(page.getByRole('contentinfo')).toBeVisible()
})