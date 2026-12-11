/**
 * Illumination flattening: estimate the paper's shading field and divide it out.
 * Deterministic, no model, no randomness.
 */

import { lumaAt } from '../stats'

const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
const clamp255 = (v: number) => Math.max(0, Math.min(255, v))

function copyImage(src: ImageData): ImageData {
  return new ImageData(new Uint8ClampedArray(src.data), src.width, src.height)
}

function lumaFieldAtLowRes(src: ImageData, lw: number, lh: number): Float32Array {
  // Downscale luma to a low-res field (box-ish bilinear via area sampling).
  const field = new Float32Array(lw * lh)
  const sw = src.width
  const sh = src.height
  const d = src.data
  for (let y = 0; y < lh; y++) {
    const sy0 = (y * sh) / lh
    const sy1 = ((y + 1) * sh) / lh
    const y0 = Math.max(0, Math.floor(sy0))
    const y1 = Math.min(sh, Math.ceil(sy1))
    for (let x = 0; x < lw; x++) {
      const sx0 = (x * sw) / lw
      const sx1 = ((x + 1) * sw) / lw
      const x0 = Math.max(0, Math.floor(sx0))
      const x1 = Math.min(sw, Math.ceil(sx1))
      let sum = 0
      let n = 0
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          sum += lumaAt(d, (yy * sw + xx) * 4)
          n++
        }
      }
      field[y * lw + x] = n > 0 ? sum / n : 0
    }
  }
  return field
}

function maxFilterSquare(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  // Separable square max filter (dilation) with radius r => (2r+1)x(2r+1) window.
  const r = Math.max(0, Math.floor(radius))
  if (r === 0) return src.slice()
  const tmp = new Float32Array(w * h)
  const out = new Float32Array(w * h)
  // horizontal
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = -Infinity
      const x0 = Math.max(0, x - r)
      const x1 = Math.min(w - 1, x + r)
      for (let xx = x0; xx <= x1; xx++) {
        const v = src[y * w + xx]
        if (v > m) m = v
      }
      tmp[y * w + x] = m
    }
  }
  // vertical
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = -Infinity
      const y0 = Math.max(0, y - r)
      const y1 = Math.min(h - 1, y + r)
      for (let yy = y0; yy <= y1; yy++) {
        const v = tmp[yy * w + x]
        if (v > m) m = v
      }
      out[y * w + x] = m
    }
  }
  return out
}

function gaussianBlur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma <= 0) return src.slice()
  // Build 1D kernel
  const radius = Math.max(1, Math.ceil(sigma * 3))
  const klen = radius * 2 + 1
  const kernel = new Float32Array(klen)
  let ksum = 0
  const s2 = 2 * sigma * sigma
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp(-(i * i) / s2)
    kernel[i + radius] = v
    ksum += v
  }
  for (let i = 0; i < klen; i++) kernel[i] /= ksum

  const tmp = new Float32Array(w * h)
  const out = new Float32Array(w * h)
  // horizontal
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0
      for (let k = -radius; k <= radius; k++) {
        const xx = Math.min(w - 1, Math.max(0, x + k))
        acc += src[y * w + xx] * kernel[k + radius]
      }
      tmp[y * w + x] = acc
    }
  }
  // vertical
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0
      for (let k = -radius; k <= radius; k++) {
        const yy = Math.min(h - 1, Math.max(0, y + k))
        acc += tmp[yy * w + x] * kernel[k + radius]
      }
      out[y * w + x] = acc
    }
  }
  return out
}

function sampleBilinear(field: Float32Array, w: number, h: number, x: number, y: number): number {
  // x,y in pixel coords of the field space [0,w-1]x[0,h-1]
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const x1 = Math.min(w - 1, x0 + 1)
  const y1 = Math.min(h - 1, y0 + 1)
  const tx = x - x0
  const ty = y - y0
  const v00 = field[y0 * w + x0]
  const v10 = field[y0 * w + x1]
  const v01 = field[y1 * w + x0]
  const v11 = field[y1 * w + x1]
  return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty
}

export function flattenIllumination(src: ImageData, strength: number): ImageData {
  const s = clamp01(strength)
  if (!Number.isFinite(s) || s <= 0) return copyImage(src)

  const sw = src.width
  const sh = src.height
  const long = Math.max(sw, sh)
  // Build field at 64-px long edge.
  const lowLong = 64
  const scale = long > 0 ? lowLong / long : 1
  const lw = Math.max(1, Math.round(sw * scale))
  const lh = Math.max(1, Math.round(sh * scale))

  const luma = lumaFieldAtLowRes(src, lw, lh)
  // 15x15 max filter => radius 7
  const maxed = maxFilterSquare(luma, lw, lh, 7)
  // blur at sigma ~ lowResLong/16 ~ 4 px
  const sigma = Math.max(1, lowLong / 16)
  const field = gaussianBlur(maxed, lw, lh, sigma)

  // target is mean of the estimated paper field B
  let sumB = 0
  for (let i = 0; i < field.length; i++) sumB += field[i]
  const target = field.length > 0 ? sumB / field.length : 0

  const out = new ImageData(sw, sh)
  const sd = src.data
  const od = out.data
  for (let y = 0; y < sh; y++) {
    // map y/x to field coords; guard on SOURCE dimension (a 1px source would make denom 0)
    const fy = sh > 1 ? (y * (lh - 1)) / (sh - 1) : 0
    for (let x = 0; x < sw; x++) {
      const fx = sw > 1 ? (x * (lw - 1)) / (sw - 1) : 0
      const B = Math.max(8, sampleBilinear(field, lw, lh, fx, fy))
      const gain = target / B
      const i = (y * sw + x) * 4
      const r = clamp255(sd[i] * gain)
      const g = clamp255(sd[i + 1] * gain)
      const b = clamp255(sd[i + 2] * gain)
      // blend by strength
      od[i] = clamp255(sd[i] + (r - sd[i]) * s)
      od[i + 1] = clamp255(sd[i + 1] + (g - sd[i + 1]) * s)
      od[i + 2] = clamp255(sd[i + 2] + (b - sd[i + 2]) * s)
      od[i + 3] = 255
    }
  }
  return out
}
