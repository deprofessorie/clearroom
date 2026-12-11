import { describe, expect, it } from 'vitest'
import { renderAsync, getRenderCount, resetRenderCount } from '../../src/ui/useRenderer'
import { opDefaults } from '../../src/core/types'
import type { Quad, WarpModel } from '../../src/core/types'
import { fixture, meanLuma } from '../helpers'

function exposureAt(v: number) {
  return { ...opDefaults.tone, exposure: v }
}

async function cornersFor(file: File): Promise<WarpModel> {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const w = bmp.width
  const h = bmp.height
  bmp.close()
  const mx = w * 0.05
  const my = h * 0.05
  const quad: Quad = [
    { x: mx, y: my },
    { x: w - mx, y: my },
    { x: w - mx, y: h - my },
    { x: mx, y: h - my },
  ]
  return { kind: 'corners', quad }
}

async function patternedLargeFile(): Promise<File> {
  const canvas = new OffscreenCanvas(2000, 1200)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2d context unavailable')
  ctx.fillStyle = '#000000'
  ctx.fillRect(0, 0, 2000, 1200)
  // solid red marker square x 1750..1849, y 950..1049
  ctx.fillStyle = '#ff0000'
  ctx.fillRect(1750, 950, 100, 100)
  const blob = await canvas.convertToBlob({ type: 'image/png' })
  return new File([blob], 'pattern-2000x1200.png', { type: 'image/png' })
}

describe('worker renderAsync', () => {
  it('preview never exceeds 1600 px on the long edge', async () => {
    const r = await renderAsync({ mode: 'preview', file: await fixture('twelve-mp.png'), warp: null, ops: [] })
    expect(Math.max(r.width, r.height)).toBeLessThanOrEqual(1600) // source is 4000 px, so only downscaling passes
  })

  it('export re-decodes the original at full resolution', async () => {
    const r = await renderAsync({ mode: 'export', file: await fixture('twelve-mp.png'), warp: null, ops: [] })
    expect(r.width * r.height).toBe(12_000_000) // under the 16 MP guard, so nothing is shrunk
  })

  it('applies EXIF orientation once, not twice', async () => {
    const file = await fixture('exif6.jpg')
    const r = await renderAsync({ mode: 'export', file, warp: await cornersFor(file), ops: [] })
    expect(r.width).toBeLessThan(r.height)
  })

  it('reports guardedResolution when the original cannot be held', async () => {
    const r = await renderAsync({ mode: 'export', file: await fixture('twelve-mp.png'), warp: null, ops: [], maxPixels: 2_000_000 })
    expect(r.width * r.height).toBeLessThanOrEqual(2_000_000)
    expect(r.warnings.map((w) => w.code)).toContain('guardedResolution')
  })

  it('the inline fallback produces the same pixels as the worker path', async () => {
    const file = await fixture('receipt.jpg')
    const viaWorker = await renderAsync({ mode: 'preview', file, warp: null, ops: [] })
    const inline = await renderAsync({ mode: 'preview', file, warp: null, ops: [], inline: true })
    expect(inline.width).toBe(viaWorker.width)
    expect(inline.height).toBe(viaWorker.height)
    expect(inline.data.data).toEqual(viaWorker.data.data)
  })

  it('resolves every overlapping call, and each result is a valid preview', async () => {
    resetRenderCount()
    const bigDoc = await fixture('twelve-mp.png')
    // Coalescing is the point: requests in the same tick collapse into ONE
    // render, so results[0] and results[2] are the same result. Asserting
    // ordering here would be asserting against the documented behaviour.
    const results = await Promise.all([0.2, 0.6, 1.0].map((v) =>
      renderAsync({ mode: 'preview', file: bigDoc, warp: null, ops: [exposureAt(v)] })))
    expect(results).toHaveLength(3)
    for (const r of results) expect(Math.max(r.width, r.height)).toBeLessThanOrEqual(1600)
    // Collapsing is the documented behaviour, so assert it, not just that three
    // promises resolved: the newest request wins and all callers get that result.
    expect(results[0].data.data).toEqual(results[2].data.data)
    expect(results[1].data.data).toEqual(results[2].data.data)
    expect(getRenderCount()).toBe(1) // coalesced into one render
  })

  it('the last request wins across sequential calls', async () => {
    const bigDoc = await fixture('twelve-mp.png')
    const dim = await renderAsync({ mode: 'preview', file: bigDoc, warp: null, ops: [exposureAt(-1)] })
    const bright = await renderAsync({ mode: 'preview', file: bigDoc, warp: null, ops: [exposureAt(1)] })
    expect(meanLuma(bright.data)).toBeGreaterThan(meanLuma(dim.data)) // tone exposure, not vibrance
  })

  it('preview scales warp/ops coords for downscaled preview and matches inline', async () => {
    const file = await patternedLargeFile()
    const warp: WarpModel = {
      kind: 'corners',
      quad: [
        { x: 0, y: 0 },
        { x: 2000, y: 0 },
        { x: 2000, y: 1200 },
        { x: 0, y: 1200 },
      ],
    }
    const viaWorker = await renderAsync({ mode: 'preview', file, warp, ops: [] })
    const inline = await renderAsync({ mode: 'preview', file, warp, ops: [], inline: true })
    expect(viaWorker.width).toBe(1600)
    expect(viaWorker.height).toBe(960)
    expect(inline.width).toBe(1600)
    expect(inline.height).toBe(960)
    expect(inline.data.data).toEqual(viaWorker.data.data)

    // marker centre at output (1440,800) should be red-dominant
    const idx = (800 * viaWorker.width + 1440) * 4
    const r = viaWorker.data.data[idx]
    const g = viaWorker.data.data[idx + 1]
    const b = viaWorker.data.data[idx + 2]
    expect(r).toBeGreaterThan(150)
    expect(g).toBeLessThan(100)
    expect(b).toBeLessThan(100)
  })

  it('in-flight same-lane callers get newest result and different lanes do not interfere', async () => {
    resetRenderCount()
    const bigDoc = await fixture('twelve-mp.png')

    const p1Promise = renderAsync({ mode: 'preview', file: bigDoc, warp: null, ops: [exposureAt(-1)] })

    // poll (setTimeout 0 loop, bounded) until dispatch started
    const start = Date.now()
    while (getRenderCount() < 1) {
      if (Date.now() - start > 5000) throw new Error('timed out waiting for render dispatch')
      await new Promise((r) => setTimeout(r, 0))
    }
    const countAfterStart = getRenderCount()

    const p2Promise = renderAsync({ mode: 'preview', file: bigDoc, warp: null, ops: [exposureAt(1)] })
    const exportPromise = renderAsync({ mode: 'export', file: bigDoc, warp: null, ops: [] })

    const [p1, p2, ex] = await Promise.all([p1Promise, p2Promise, exportPromise])

    expect(ex.width * ex.height).toBe(12_000_000)
    expect(Math.max(p1.width, p1.height)).toBeLessThanOrEqual(1600)
    expect(Math.max(p2.width, p2.height)).toBeLessThanOrEqual(1600)
    // superseded active waiters get newest same-lane result
    expect(p1.data.data).toEqual(p2.data.data)

    const delta = getRenderCount()
    // 1 (active superseded preview) + 1 (queued newest preview) + 1 (export lane) = 3
    expect(delta).toBe(3)
    expect(countAfterStart).toBe(1)
  })
})