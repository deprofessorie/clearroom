import { describe, expect, it } from 'vitest'
import { warpImage } from '../../src/core/render/resample'
import { edgeMarker, identitySampler, middlePixel, twoTone } from '../helpers'

function opaqueSrc(w: number, h: number): ImageData {
  // Fully opaque, every pixel distinct so a half-pixel shift is detectable.
  // Pixel (0,0) is (10,20,30,255) as the brief specifies.
  const img = new ImageData(w, h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      if (x === 0 && y === 0) {
        img.data[i] = 10
        img.data[i + 1] = 20
        img.data[i + 2] = 30
      } else {
        img.data[i] = (x * 17 + y * 31 + 7) % 256
        img.data[i + 1] = (x * 43 + y * 11 + 13) % 256
        img.data[i + 2] = (x * 3 + y * 97 + 29) % 256
      }
      img.data[i + 3] = 255
    }
  }
  return img
}

describe('warpImage (bilinear resample)', () => {
  const src = opaqueSrc(64, 64)

  it('is a pixel-exact copy when the sampler is the identity', () => {
    const out = warpImage(src, src.width, src.height, identitySampler(src))
    expect(out.data).toEqual(src.data)
  })

  it('clamps instead of reading out of bounds at the frame edge', () => {
    // u is never 0 (it is (x+0.5)/w), so x = u*10_000 puts EVERY sample past the
    // right edge; a clamped sampler must therefore return the last column for
    // every output pixel. `every(Number.isFinite)` cannot test this: a
    // Uint8ClampedArray clamps and zeroes NaN on write, so the predicate is true
    // by construction of the array type, not by the resampler.
    const marked = edgeMarker(64, 64) // black, rightmost column pure red
    const out = warpImage(marked, 64, 64, (u, v) => ({ x: u * 10_000, y: v * 10_000 }))
    // Full sweep: every output pixel must resolve to the clamped rightmost column (pure red).
    for (let i = 0; i < out.width * out.height; i++) {
      expect([out.data[i * 4], out.data[i * 4 + 1], out.data[i * 4 + 2], out.data[i * 4 + 3]], `pixel ${i}`).toEqual([255, 0, 0, 255])
    }
  })

  it('turns a non-finite sample into a real pixel, not a NaN', () => {
    // Math.min(Math.max(NaN, 0), w-1) is NaN, so the obvious clamp IS the bug
    const out = warpImage(src, 8, 8, () => ({ x: NaN, y: 0 }))
    expect([out.data[0], out.data[1], out.data[2], out.data[3]]).toEqual([10, 20, 30, 255])
  })

  it('clamps negative sample coordinates at the top-left edge (no black stripe)', () => {
    // Fractional shift toward top-left: output (0,0) samples at source (0,0) so
    // sx = -0.5 (floor -1). That negative index must clamp to row/col 0. Without
    // clamping, negative typed-array indices yield undefined -> NaN -> 0 on write
    // (a black stripe at the top/left edge).
    const out = warpImage(src, src.width, src.height, (u, v) => ({
      x: u * src.width - 0.5,
      y: v * src.height - 0.5,
    }))
    // (0,0): negative-floor path clamps to source (0,0).
    expect([out.data[0], out.data[1], out.data[2], out.data[3]]).toEqual([10, 20, 30, 255])
    // (1,1): interior blend of source (0,0),(1,0),(0,1),(1,1) — not black.
    const i11 = (1 * src.width + 1) * 4
    expect(out.data[i11 + 3]).toBe(255)
    expect(out.data[i11] + out.data[i11 + 1] + out.data[i11 + 2]).toBeGreaterThan(0)
    // Top row and left column must not read black (OOB -> NaN -> 0).
    for (let x = 0; x < src.width; x++) {
      const i = x * 4
      expect(out.data[i + 3], `alpha at (${x},0)`).toBe(255)
      expect(out.data[i] + out.data[i + 1] + out.data[i + 2], `rgb at (${x},0)`).toBeGreaterThan(0)
    }
    for (let y = 0; y < src.height; y++) {
      const i = y * src.width * 4
      expect(out.data[i + 3], `alpha at (0,${y})`).toBe(255)
      expect(out.data[i] + out.data[i + 1] + out.data[i + 2], `rgb at (0,${y})`).toBeGreaterThan(0)
    }
  })

  it('blends neighbours, so a half-pixel shift is not a hard edge', () => {
    const out = warpImage(twoTone(src), src.width, src.height, (u, v) => ({ x: u * src.width + 0.5, y: v * src.height }))
    const mp = middlePixel(src.width, src.height)
    expect(out.data[mp]).toBeGreaterThan(0)
    expect(out.data[mp]).toBeLessThan(255)
  })
})
