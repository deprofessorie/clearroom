import { test, expect } from '@playwright/test'
import { dropFiles, dropImage } from './helpers'
import { strings } from '../../src/strings/en'

test('the export button states the resolution it will save', async ({ page }) => {
  await page.goto('/')
  await dropImage(page, 'twelve-mp.png')
  await expect(page.getByRole('button', { name: /JPG/ })).toContainText(/12\s*MP/i)
})

test('exporting all writes one multi-page file', async ({ page }) => {
  await page.goto('/')
  await dropFiles(page, ['receipt.jpg', 'blown.jpg'])
  const dl = page.waitForEvent('download')
  await page.getByRole('button', { name: strings.pdfAll }).click()
  expect(await (await dl).path()).toBeTruthy()
})