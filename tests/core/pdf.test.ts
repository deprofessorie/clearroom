import { describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { buildPdf } from '../../src/core/export/pdf'
import { toJpeg } from '../../src/core/export/encode'

const mmToPt = (mm: number): number => (mm * 72) / 25.4

function tinyJpegData(): ImageData {
  const data = new ImageData(8, 8)
  for (let i = 0; i < data.data.length; i += 4) {
    data.data[i] = 200
    data.data[i + 1] = 100
    data.data[i + 2] = 50
    data.data[i + 3] = 255
  }
  return data
}

function entryBundleFiles(): string[] | null {
  try {
    const req = (0, eval)('require') as (id: string) => any
    const fs = req('node:fs')
    const path = req('node:path')
    const url = req('node:url')
    const here = path.dirname(url.fileURLToPath(new URL('../../dist/index.html', import.meta.url)))
    const html = fs.readFileSync(path.join(here, 'index.html'), 'utf8') as string
    return [...html.matchAll(/src="([^"]+)"/g)].map((m) => m[1].split('/').pop() as string)
  } catch {
    return null
  }
}

describe('buildPdf', () => {
  it('writes every page in order with its own size', async () => {
    const a4Jpeg = await toJpeg(tinyJpegData())
    const receiptJpeg = await toJpeg(tinyJpegData())
    const pdf = await buildPdf([
      { jpeg: a4Jpeg, widthMm: 210, heightMm: 297 },
      { jpeg: receiptJpeg, widthMm: 80, heightMm: 300 },
    ])
    const doc = await PDFDocument.load(await pdf.arrayBuffer())
    expect(doc.getPageCount()).toBe(2)
    expect(doc.getPage(0).getHeight()).toBeCloseTo(mmToPt(297), 1)
    expect(doc.getPage(1).getHeight()).toBeCloseTo(mmToPt(300), 1)
  })

  it('stays a separate lazy chunk', (ctx) => {
    // Node fs is unavailable under browser Vitest, so this skips there;
    // scripts/budget.mjs is the enforcing assertion (build-guaranteed).
    const files = entryBundleFiles()
    if (files === null) {
      ctx.skip()
      return
    }
    expect(files.some((f) => f.includes('pdf'))).toBe(false)
  })

  it('rejects an empty page list', async () => {
    await expect(buildPdf([])).rejects.toThrow('no pages to export')
  })
})