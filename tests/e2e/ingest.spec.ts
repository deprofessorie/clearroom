import { test, expect } from '@playwright/test'
import { strings } from '../../src/strings/en'

test('the choose-files button loads images without a drag gesture', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText(strings.emptyHint)).toBeVisible()

  await page.getByRole('button', { name: strings.chooseFiles }).click()
  await page.locator('[data-testid="file-input"]').setInputFiles([
    'tests/fixtures/receipt.jpg',
    'tests/fixtures/blown.jpg',
  ])

  await expect(page.locator('[data-testid="pin-top-left"]')).toBeVisible()
  await expect(page.getByText(strings.emptyHint)).toHaveCount(0)

  const thumbs = page.locator('#photo-strip [class*="strip__item"]')
  await expect(thumbs).toHaveCount(2)
})

test('choosing the same file twice loads it twice', async ({ page }) => {
  await page.goto('/')
  const input = page.locator('[data-testid="file-input"]')

  await input.setInputFiles('tests/fixtures/receipt.jpg')
  await expect(page.locator('#photo-strip [class*="strip__item"]')).toHaveCount(1)

  await input.setInputFiles('tests/fixtures/receipt.jpg')
  await expect(page.locator('#photo-strip [class*="strip__item"]')).toHaveCount(2)
})
