import { describe, expect, it } from 'vitest'
import { resolveOutputSize } from '../../src/core/geometry/aspect'

const a4ratio = () => 210 / 297
const mmOf = (px: number, dpi: number) => (px / dpi) * 25.4

describe('resolveOutputSize', () => {
  it('auto keeps the pins aspect exactly', () => {
    const r = resolveOutputSize('auto', 1.4142, { snap: true, dpi: 300, receiptMaxMm: 508 })
    expect(r.distortion).toBe(0)
    expect(r.letterbox).toBe(false)
  })

  it('auto derives millimetres from the requested dpi, not a hardcoded 300', () => {
    const r300 = resolveOutputSize('auto', 1.5, { snap: true, dpi: 300, receiptMaxMm: 508 })
    const r150 = resolveOutputSize('auto', 1.5, { snap: true, dpi: 150, receiptMaxMm: 508 })
    expect(r150.width).toBe(r300.width) // pixels do not depend on dpi
    expect(r150.height).toBe(r300.height)
    expect(r150.heightMm).toBeCloseTo(r300.heightMm * 2, 6) // but the page does
    expect(mmOf(r150.height, 150)).toBeCloseTo(r150.heightMm, 6)
  })

  it('survives a job with no pins', () => {
    for (const aspect of [0, -1, NaN, Infinity]) {
      const r = resolveOutputSize('auto', aspect, { snap: true, dpi: 300, receiptMaxMm: 508 })
      expect(Number.isFinite(r.width)).toBe(true)
      expect(Number.isFinite(r.height)).toBe(true)
      expect(r.width).toBeGreaterThanOrEqual(1)
      expect(r.height).toBeGreaterThanOrEqual(1)
      expect(Number.isFinite(r.distortion)).toBe(true)
      expect(r.letterbox).toBe(true)
    }
  })

  it('caps the correction at 5% and reports the distortion actually applied', () => {
    const r = resolveOutputSize('a4', a4ratio() * 1.20, { snap: true, dpi: 300, receiptMaxMm: 508 })
    expect(r.distortion).toBeCloseTo(0.05, 3) // not 0, not 0.20
  })

  it('snaps a 3% error to A4', () => {
    const r = resolveOutputSize('a4', a4ratio() * 1.03, { snap: true, dpi: 300, receiptMaxMm: 508 })
    expect(r.distortion).toBeLessThanOrEqual(0.05)
    expect(r.letterbox).toBe(false)
    expect(r.width / r.height).toBeCloseTo(a4ratio(), 3)
  })

  it('letterboxes rather than stretching a 20% error', () => {
    const r = resolveOutputSize('a4', a4ratio() * 1.20, { snap: true, dpi: 300, receiptMaxMm: 508 })
    expect(r.distortion).toBeLessThanOrEqual(0.05)
    expect(r.letterbox).toBe(true)
  })

  it('never snaps when the toggle is off', () => {
    const r = resolveOutputSize('a4', a4ratio() * 1.03, { snap: false, dpi: 300, receiptMaxMm: 508 })
    expect(r.letterbox).toBe(true)
    // With snapping off nothing is corrected, so the delivered aspect is the pin aspect.
    expect(r.distortion).toBe(0)
  })

  it('caps a long receipt at 508 mm and reports scaling', () => {
    const r = resolveOutputSize('receipt', 0.12, { snap: true, dpi: 300, receiptMaxMm: 508 })
    expect(mmOf(r.height, 300)).toBeLessThanOrEqual(508)
    expect(r.scaled).toBe(true)
    // Both sides scale by the same factor: an implementation that squashes one axis passes the height check.
    expect(r.widthMm / r.heightMm).toBeCloseTo(0.12, 6)
    expect(r.widthMm).toBeCloseTo(80 * (508 / (80 / 0.12)), 1)
  })
})
