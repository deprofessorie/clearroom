import { describe, expect, it } from 'vitest'
import { hasClippedHighlights } from '../../src/core/stats'

function makeImage(w: number, h: number, fill: (x: number, y: number) => [number, number, number]): ImageData {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fill(x, y)
      const i = (y * w + x) * 4
      data[i] = r
      data[i + 1] = g
      data[i + 2] = b
      data[i + 3] = 255
    }
  }
  return new ImageData(data, w, h)
}

describe('hasClippedHighlights', () => {
  it('returns false for all-235 grey (ordinary white paper)', () => {
    expect(hasClippedHighlights(makeImage(20, 20, () => [235, 235, 235]))).toBe(false)
  })

  it('returns true for a solid 255 white patch', () => {
    expect(hasClippedHighlights(makeImage(20, 20, () => [255, 255, 255]))).toBe(true)
  })

  it('returns true for a 1% white patch on 200 grey (100x100, 10x10 patch)', () => {
    const img = makeImage(100, 100, (x, y) => (x < 10 && y < 10 ? [255, 255, 255] : [200, 200, 200]))
    expect(hasClippedHighlights(img)).toBe(true)
  })

  it('returns false for a tiny 0.1% white patch (10px of 10000)', () => {
    const img = makeImage(100, 100, (x, y) => (y === 0 && x < 10 ? [255, 255, 255] : [200, 200, 200]))
    expect(hasClippedHighlights(img)).toBe(false)
  })

  it('counts 254 as clipped but not 253 (boundary)', () => {
    const half254 = makeImage(10, 10, (x) => (x < 5 ? [254, 254, 254] : [200, 200, 200]))
    expect(hasClippedHighlights(half254)).toBe(true)
    const half253 = makeImage(10, 10, (x) => (x < 5 ? [253, 253, 253] : [200, 200, 200]))
    expect(hasClippedHighlights(half253)).toBe(false)
  })

  it('returns true for a 1x1 white pixel', () => {
    expect(hasClippedHighlights(makeImage(1, 1, () => [255, 255, 255]))).toBe(true)
  })
})
