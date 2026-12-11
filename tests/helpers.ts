// Shared unit-test utilities. This is the single home for them: a later task
// that needs another helper appends it here, never a second copy or a local
// variant.
//
// This file is browser-only: the unit suite runs in a real browser (see
// vite.config.ts) so `createImageBitmap`, `OffscreenCanvas` and `fetch` exist.
// Fixtures are fetched from the Vite dev server rather than read from disk,
// which is the only way the same code works in chromium.
//
// The geometry aliases below are structural, so this file does not depend on
// src/core/types.ts (written by Task 2) and core `Pt`/`Quad` values pass
// through unchanged.

import { expect } from 'vitest'

export type Pt = { x: number; y: number }
export type Quad = readonly [Pt, Pt, Pt, Pt]

const MIME: Readonly<Record<string, string>> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
}

/** Fetches `tests/fixtures/<name>` as a `File` so ingest code sees a real upload. */
export async function fixture(name: string): Promise<File> {
  const response = await fetch(new URL(`./fixtures/${name}`, import.meta.url))
  if (!response.ok) throw new Error(`fixture ${name}: HTTP ${response.status}`)
  const bytes = await response.arrayBuffer()
  const dot = name.lastIndexOf('.')
  const ext = dot === -1 ? '' : name.slice(dot).toLowerCase()
  return new File([bytes], name, { type: MIME[ext] ?? 'application/octet-stream' })
}

/** Fails unless both coordinates are within `tol` of the expected point. */
export function expectPt(actual: Pt, expected: Pt, tol = 1e-3): void {
  expect(Math.abs(actual.x - expected.x), `x: ${actual.x} vs ${expected.x}`).toBeLessThanOrEqual(tol)
  expect(Math.abs(actual.y - expected.y), `y: ${actual.y} vs ${expected.y}`).toBeLessThanOrEqual(tol)
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t

/** Bilinear interpolation inside a quad given clockwise from top-left. */
export function lerp2(quad: Quad, u: number, v: number): Pt {
  const [p0, p1, p2, p3] = quad
  return {
    x: lerp(lerp(p0.x, p1.x, u), lerp(p3.x, p2.x, u), v),
    y: lerp(lerp(p0.y, p1.y, u), lerp(p3.y, p2.y, u), v),
  }
}

/** The point halfway between `a` and `b`. */
export function mid(a: Pt, b: Pt): Pt {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

/**
 * Where the diagonals of `quad` (`p0`-`p2` and `p1`-`p3`) cross.
 *
 * For a projective quad this is the image of `(0.5, 0.5)`: a homography sends
 * the unit square's diagonals to the quad's diagonals, so their crossing is the
 * projective centre. It only coincides with `lerp2(quad, 0.5, 0.5)` when the
 * quad is a parallelogram, which is exactly what makes it a reference that can
 * tell a projective sampler from a bilinear one.
 *
 * The quad must not have parallel diagonals, so this is for test fixtures, not
 * a general-purpose intersection routine.
 */
export function diagonalCrossing(quad: Quad): Pt {
  const [p0, p1, p2, p3] = quad
  const rx = p2.x - p0.x
  const ry = p2.y - p0.y
  const sx = p3.x - p1.x
  const sy = p3.y - p1.y
  const denominator = rx * sy - ry * sx
  const t = ((p1.x - p0.x) * sy - (p1.y - p0.y) * sx) / denominator
  return { x: p0.x + t * rx, y: p0.y + t * ry }
}

/** Point on the quadratic Bézier through `[p0, p1, p2]` at parameter `t`. */
export function bez(points: readonly [Pt, Pt, Pt], t: number): Pt {
  const [p0, p1, p2] = points
  const mt = 1 - t
  const a = mt * mt
  const b = 2 * mt * t
  const c = t * t
  return { x: a * p0.x + b * p1.x + c * p2.x, y: a * p0.y + b * p1.y + c * p2.y }
}

export const lumaAt = (data: Uint8ClampedArray, i: number): number =>
  0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]

/** Alias for independent-oracle use in shading tests. */
export function luma(data: Uint8ClampedArray, i: number): number {
  return lumaAt(data, i)
}

function eachLuma(image: ImageData, visit: (luma: number) => void): void {
  const { data } = image
  for (let i = 0; i < data.length; i += 4) visit(lumaAt(data, i))
}

/** Mean perceived luminance, 0–255. */
export function meanLuma(image: ImageData): number {
  let sum = 0
  let n = 0
  eachLuma(image, (l) => {
    sum += l
    n += 1
  })
  return n === 0 ? 0 : sum / n
}

/** Darkest pixel's perceived luminance, 0–255. */
export function minLuma(image: ImageData): number {
  let min = 255
  eachLuma(image, (l) => {
    if (l < min) min = l
  })
  return min
}

/** Luminance at percentile `p` (0-1, clamped) of the image's pixel histogram. Independent oracle. */
export function percentile(image: ImageData, p: number): number {
  const pp = Math.max(0, Math.min(1, p))
  const hist = new Uint32Array(256)
  let n = 0
  eachLuma(image, (l) => {
    hist[Math.max(0, Math.min(255, Math.round(l)))] += 1
    n += 1
  })
  if (n === 0) return 0
  const target = pp * n
  let cumulative = 0
  for (let bin = 0; bin < hist.length; bin += 1) {
    cumulative += hist[bin]
    if (cumulative >= target) return bin
  }
  return 255
}

/** Max minus min. A flat set has a spread of 0. */
export function spread(values: readonly number[]): number {
  if (values.length === 0) return 0
  let min = values[0]
  let max = values[0]
  for (const value of values) {
    if (value < min) min = value
    if (value > max) max = value
  }
  return max - min
}

/** Population variance of per-pixel luminance (ImageData) or of numbers. */
export function variance(values: readonly number[] | ImageData): number {
  const samples: number[] = []
  if (values instanceof ImageData) eachLuma(values, (l) => samples.push(l))
  else samples.push(...values)
  if (samples.length === 0) return 0
  const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length
  return samples.reduce((sum, value) => sum + (value - mean) ** 2, 0) / samples.length
}

/** Decodes an encoded Blob back to RGBA pixels, for export round-trip tests. */
export async function decodeToData(blob: Blob): Promise<ImageData> {
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2D canvas context unavailable')
    ctx.drawImage(bitmap, 0, 0)
    return ctx.getImageData(0, 0, bitmap.width, bitmap.height)
  } finally {
    bitmap.close()
  }
}

// --- Task 8: resample helpers ---

/** Identity sampler in image coordinates: (u,v) -> (u*width, v*height). */
export function identitySampler(src: ImageData): (u: number, v: number) => Pt {
  return (u, v) => ({ x: u * src.width, y: v * src.height })
}

/** Hard vertical split: left half opaque black, right half opaque white. */
export function twoTone(src: ImageData): ImageData {
  const out = new ImageData(src.width, src.height)
  const mid = Math.floor(src.width / 2)
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const i = (y * src.width + x) * 4
      const v = x < mid ? 0 : 255
      out.data[i] = v
      out.data[i + 1] = v
      out.data[i + 2] = v
      out.data[i + 3] = 255
    }
  }
  return out
}

/** Opaque black image with the rightmost column pure red. */
export function edgeMarker(w: number, h: number): ImageData {
  const out = new ImageData(w, h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      out.data[i + 3] = 255
      if (x === w - 1) {
        out.data[i] = 255
        out.data[i + 1] = 0
        out.data[i + 2] = 0
      }
    }
  }
  return out
}

/** Red-channel buffer offset of the last pixel before the two-tone split at image centre. */
export function middlePixel(w: number, h: number): number {
  return (Math.floor(h / 2) * w + (Math.floor(w / 2) - 1)) * 4
}
/** Fully opaque noisy RGBA image (deterministic). Noise makes JPEG size scale with quality. */
export function noiseData(w: number, h: number): ImageData {
  const out = new ImageData(w, h)
  let seed = 0x9e3779b1 >>> 0
  for (let i = 0; i < out.data.length; i += 4) {
    // xorshift32
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    out.data[i] = seed & 0xff
    out.data[i + 1] = (seed >>> 8) & 0xff
    out.data[i + 2] = (seed >>> 16) & 0xff
    out.data[i + 3] = 255
  }
  return out
}

/** Fully opaque deterministic RGBA image for byte-exact round-trip tests. */
export function opaqueData(w: number, h: number): ImageData {
  const out = new ImageData(w, h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      out.data[i] = (x * 17 + y * 31 + 7) % 256
      out.data[i + 1] = (x * 43 + y * 11 + 13) % 256
      out.data[i + 2] = (x * 3 + y * 97 + 29) % 256
      out.data[i + 3] = 255
    }
  }
  return out
}

/** True when `bytes` contain a JPEG APP1 EXIF marker segment. */
export function containsExifMarker(bytes: Uint8Array): boolean {
  // JPEG starts with SOI
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false
  let i = 2
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) {
      i += 1
      continue
    }
    // skip fill bytes
    while (i < bytes.length && bytes[i] === 0xff) i += 1
    if (i >= bytes.length) break
    const marker = bytes[i]
    i += 1
    // standalone markers (no length payload)
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue
    // SOS means compressed data follows; stop scanning
    if (marker === 0xda) break
    if (i + 2 > bytes.length) break
    const len = (bytes[i] << 8) | bytes[i + 1]
    if (len < 2) break
    if (marker === 0xe1) {
      const payloadStart = i + 2
      // "Exif\0\0" = 0x45 0x78 0x69 0x66 0x00 0x00
      if (
        payloadStart + 6 <= bytes.length &&
        bytes[payloadStart] === 0x45 &&
        bytes[payloadStart + 1] === 0x78 &&
        bytes[payloadStart + 2] === 0x69 &&
        bytes[payloadStart + 3] === 0x66 &&
        bytes[payloadStart + 4] === 0x00 &&
        bytes[payloadStart + 5] === 0x00
      ) {
        return true
      }
    }
    i += len
  }
  return false
}
// --- Task 10: pipeline helpers ---

/** Map RGB channels through f(value, channelIndex 0-2); clamp 0-255; preserve alpha. */
export function mapChannels(
  src: ImageData,
  f: (v: number, channel: number) => number,
): ImageData {
  const out = new ImageData(src.width, src.height)
  for (let i = 0; i < src.data.length; i += 4) {
    out.data[i] = Math.max(0, Math.min(255, Math.round(f(src.data[i], 0))))
    out.data[i + 1] = Math.max(0, Math.min(255, Math.round(f(src.data[i + 1], 1))))
    out.data[i + 2] = Math.max(0, Math.min(255, Math.round(f(src.data[i + 2], 2))))
    out.data[i + 3] = src.data[i + 3]
  }
  return out
}


// --- Task 11: shading helpers (independent oracles) ---


/** Standard deviation of perceived luminance, 0-255. Independent oracle. */
export function stdLuma(image: ImageData): number {
  let sum = 0
  let sumSq = 0
  let n = 0
  const { data } = image
  for (let i = 0; i < data.length; i += 4) {
    const v = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
    sum += v
    sumSq += v * v
    n++
  }
  if (n === 0) return 0
  const mean = sum / n
  return Math.sqrt(Math.max(0, sumSq / n - mean * mean))
}

/**
 * 400x300 synthetic document: pale paper (luma ~230 +/- 3, deterministic) with
 * ~12% dark "ink" strokes at luma ~35. No fixture file.
 */
export function baseDocument(): ImageData {
  const w = 400
  const h = 300
  const img = new ImageData(w, h)
  let seed = (0xC0FFEE ^ 0x5A17) >>> 0
  const rand = () => {
    // xorshift32
    seed ^= seed << 13
    seed >>>= 0
    seed ^= seed >>> 17
    seed >>>= 0
    seed ^= seed << 5
    seed >>>= 0
    return (seed >>> 0) / 0x100000000
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const jitter = Math.floor(rand() * 7) - 3
      const base = 230 + jitter
      const ink = rand() < 0.12
      const v = ink ? 35 : base
      img.data[i] = v
      img.data[i + 1] = v
      img.data[i + 2] = v
      img.data[i + 3] = 255
    }
  }
  return img
}

/**
 * Multiply each pixel by top + (bottom-top) * ((x/w) + (y/h)) / 2.
 * 1.0, 0.45 => bright top-left to dark bottom-right.
 */
export function applyGradient(img: ImageData, top: number, bottom: number): ImageData {
  const out = new ImageData(img.width, img.height)
  const w = img.width
  const h = img.height
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const t = top + (bottom - top) * ((x / w) + (y / h)) / 2
      out.data[i] = Math.max(0, Math.min(255, Math.round(img.data[i] * t)))
      out.data[i + 1] = Math.max(0, Math.min(255, Math.round(img.data[i + 1] * t)))
      out.data[i + 2] = Math.max(0, Math.min(255, Math.round(img.data[i + 2] * t)))
      out.data[i + 3] = img.data[i + 3]
    }
  }
  return out
}

/**
 * std/mean of luma over pixels at or above the image's 75th-percentile luma.
 * Paper-only metric (ignores dark ink).
 */
export function paperUnevenness(image: ImageData): number {
  const { data } = image
  const lumas: number[] = []
  for (let i = 0; i < data.length; i += 4) {
    lumas.push(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2])
  }
  if (lumas.length === 0) return 0
  const sorted = lumas.slice().sort((a, b) => a - b)
  const p75 = sorted[Math.floor(0.75 * (sorted.length - 1))]
  let sum = 0
  let sumSq = 0
  let n = 0
  for (const v of lumas) {
    if (v >= p75) {
      sum += v
      sumSq += v * v
      n++
    }
  }
  if (n === 0) return 0
  const mean = sum / n
  const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean))
  return mean === 0 ? 0 : std / mean
}

// --- Task 12: white balance / paper helpers ---

/** Multiply RGB channels by per-channel gains; clamp 0-255; alpha preserved as 255. */
export function multiplyChannels(src: ImageData, gains: readonly [number, number, number]): ImageData {
  const out = new ImageData(src.width, src.height)
  const d = src.data
  const o = out.data
  for (let i = 0; i < d.length; i += 4) {
    o[i] = Math.max(0, Math.min(255, Math.round(d[i] * gains[0])))
    o[i + 1] = Math.max(0, Math.min(255, Math.round(d[i + 1] * gains[1])))
    o[i + 2] = Math.max(0, Math.min(255, Math.round(d[i + 2] * gains[2])))
    o[i + 3] = 255
  }
  return out
}

/** Mean [R,G,B] over all pixels, normalised to their overall mean (neutral ~= [1,1,1]). */
export function measureChannelMeans(image: ImageData): [number, number, number] {
  const d = image.data
  let r = 0
  let g = 0
  let b = 0
  let n = 0
  for (let i = 0; i < d.length; i += 4) {
    r += d[i]
    g += d[i + 1]
    b += d[i + 2]
    n++
  }
  if (n === 0) return [0, 0, 0]
  const mr = r / n
  const mg = g / n
  const mb = b / n
  const mean = (mr + mg + mb) / 3
  if (mean === 0) return [0, 0, 0]
  return [mr / mean, mg / mean, mb / mean]
}

/** Mean absolute per-channel delta between two same-sized images. */
export function meanDelta(a: ImageData, b: ImageData): number {
  const da = a.data
  const db = b.data
  const n = Math.min(da.length, db.length)
  let sum = 0
  let count = 0
  for (let i = 0; i < n; i += 4) {
    sum += Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2])
    count += 3
  }
  return count === 0 ? 0 : sum / count
}

/** Max-min channel spread at a single pixel. */
export function channelSpreadAt(image: ImageData, p: Pt): number {
  const x = Math.max(0, Math.min(image.width - 1, Math.round(p.x)))
  const y = Math.max(0, Math.min(image.height - 1, Math.round(p.y)))
  const i = (y * image.width + x) * 4
  const r = image.data[i]
  const g = image.data[i + 1]
  const b = image.data[i + 2]
  return Math.max(r, g, b) - Math.min(r, g, b)
}

/** Max RGB channel value across the whole image. */
export function maxChannel(image: ImageData): number {
  let m = 0
  const d = image.data
  for (let i = 0; i < d.length; i += 4) {
    if (d[i] > m) m = d[i]
    if (d[i + 1] > m) m = d[i + 1]
    if (d[i + 2] > m) m = d[i + 2]
  }
  return m
}

/** Count pixels where any RGB channel equals 255. */
export function countAt255(image: ImageData): number {
  let n = 0
  const d = image.data
  for (let i = 0; i < d.length; i += 4) {
    if (d[i] === 255 || d[i + 1] === 255 || d[i + 2] === 255) n++
  }
  return n
}

// --- Task 13: tone helpers ---

/** Brightest pixel's perceived luminance, 0–255. */
export function maxLuma(image: ImageData): number {
  let max = 0
  eachLuma(image, (l) => {
    if (l > max) max = l
  })
  return max
}

/** Neutral tone params (identity) — same shape/values as opDefaults.tone. */
export function neutralTone() {
  return { black: 0, white: 255, exposure: 0, highlights: 0, shadows: 0 }
}

/**
 * 400x300 synthetic: midtone ramp with ~20% of pixels genuinely clipped at 255.
 * Deterministic; returns a fresh ImageData each call.
 */
export function blownHighlights(): ImageData {
  const w = 400
  const h = 300
  const out = new ImageData(w, h)
  const total = w * h
  const clippedCount = Math.floor(total * 0.2) // 24000 pixels
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x
      const i = idx * 4
      // Midtone ramp base: 60..200 across x
      const ramp = 60 + Math.round((x / (w - 1)) * 140)
      // Make the last clippedCount pixels (by linear index) pure white
      const clipped = idx >= total - clippedCount
      const v = clipped ? 255 : ramp
      out.data[i] = v
      out.data[i + 1] = v
      out.data[i + 2] = v
      out.data[i + 3] = 255
    }
  }
  return out
}

/**
 * Relative spread of per-channel means over paper pixels (luma >= 75th percentile).
 * Returns (max- min) / mean of those channel means.
 */
export function channelSpreadOfPaper(image: ImageData): number {
  const d = image.data
  const lumas: number[] = []
  for (let i = 0; i < d.length; i += 4) {
    lumas.push(lumaAt(d, i))
  }
  if (lumas.length === 0) return 0
  const sorted = lumas.slice().sort((a, b) => a - b)
  const p75 = sorted[Math.floor(0.75 * (sorted.length - 1))]
  let r = 0
  let g = 0
  let b = 0
  let n = 0
  for (let i = 0; i < d.length; i += 4) {
    const l = lumaAt(d, i)
    if (l >= p75) {
      r += d[i]
      g += d[i + 1]
      b += d[i + 2]
      n++
    }
  }
  if (n === 0) return 0
  const mr = r / n
  const mg = g / n
  const mb = b / n
  const mean = (mr + mg + mb) / 3
  if (mean === 0) return 0
  return (Math.max(mr, mg, mb) - Math.min(mr, mg, mb)) / mean
}

// --- Task 14: detail helpers ---

/** Deterministic noisy grey image. Luma = 128 + round(amp * (((x*7 + y*13) % 31) - 15) / 15), clamped. */
export function noisyGrey(w: number, h: number, amp: number): ImageData {
  const out = new ImageData(w, h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const noise = Math.round((amp * (((x * 7 + y * 13) % 31) - 15)) / 15)
      const v = Math.max(0, Math.min(255, 128 + noise))
      const i = (y * w + x) * 4
      out.data[i] = v
      out.data[i + 1] = v
      out.data[i + 2] = v
      out.data[i + 3] = 255
    }
  }
  return out
}

/** 400x120 two-tone: left 200 cols luma 60, right 200 cols luma 200, each with ±20 deterministic noise. */
export function noisyTwoTone(): ImageData {
  const w = 400
  const h = 120
  const out = new ImageData(w, h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const base = x < 200 ? 60 : 200
      const noise = Math.round((20 * (((x * 7 + y * 13) % 31) - 15)) / 15)
      const v = Math.max(0, Math.min(255, base + noise))
      const i = (y * w + x) * 4
      out.data[i] = v
      out.data[i + 1] = v
      out.data[i + 2] = v
      out.data[i + 3] = 255
    }
  }
  return out
}

/** Largest |luma(x+1,y) - luma(x,y)| across all adjacent horizontal pairs. */
export function maxStep(image: ImageData): number {
  let max = 0
  const { data, width, height } = image
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width - 1; x++) {
      const i1 = (y * width + x) * 4
      const i2 = (y * width + (x + 1)) * 4
      const step = Math.abs(lumaAt(data, i1) - lumaAt(data, i2))
      if (step > max) max = step
    }
  }
  return max
}

/** Mean of the two halves' interior luminance variances, excluding 8 px either side of the mid-column (covers the 2 columns the transition can touch, regardless of width). */
export function varianceOfHalves(image: ImageData): number {
  const { data, width, height } = image
  const mid = Math.floor(width / 2)
  const margin = 8
  const left: number[] = []
  const right: number[] = []
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x < mid - margin) {
        left.push(lumaAt(data, (y * width + x) * 4))
      } else if (x >= mid + margin) {
        right.push(lumaAt(data, (y * width + x) * 4))
      }
    }
  }
  const v = (vals: number[]): number => {
    if (vals.length === 0) return 0
    const mean = vals.reduce((s, n) => s + n, 0) / vals.length
    return vals.reduce((s, n) => s + (n - mean) ** 2, 0) / vals.length
  }
  return (v(left) + v(right)) / 2
}

/** 200x100: left half saturated red (220,40,40), right half saturated blue (40,40,220). */
export function colourEdge(): ImageData {
  const w = 200
  const h = 100
  const out = new ImageData(w, h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      if (x < 100) {
        out.data[i] = 220
        out.data[i + 1] = 40
        out.data[i + 2] = 40
      } else {
        out.data[i] = 40
        out.data[i + 1] = 40
        out.data[i + 2] = 220
      }
      out.data[i + 3] = 255
    }
  }
  return out
}

/**
 * 200x100: left half (210,150,30), right half (30,20,170).
 * High luma step (154.09 vs 32.96, step 121.1) so unsharp's high-pass at the seam
 * (40.38) crosses the amount=0.4 gate (20) with no channel near clipping.
 * Used by the fringe test (colourEdge's step is too small and makes that test vacuous).
 */
export function hueStep(): ImageData {
  const w = 200
  const h = 100
  const out = new ImageData(w, h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      if (x < 100) {
        out.data[i] = 210
        out.data[i + 1] = 150
        out.data[i + 2] = 30
      } else {
        out.data[i] = 30
        out.data[i + 1] = 20
        out.data[i + 2] = 170
      }
      out.data[i + 3] = 255
    }
  }
  return out
}

function halfInteriorMeans(image: ImageData, side: 'left' | 'right'): { r: number; g: number; b: number } {
  const { data, width, height } = image
  const mid = Math.floor(width / 2)
  const margin = 8
  let r = 0
  let g = 0
  let b = 0
  let n = 0
  for (let y = margin; y < height - margin; y++) {
    for (let x = margin; x < width - margin; x++) {
      const inLeft = x < mid - margin
      const inRight = x >= mid + margin
      if ((side === 'left' && !inLeft) || (side === 'right' && !inRight)) continue
      const i = (y * width + x) * 4
      r += data[i]
      g += data[i + 1]
      b += data[i + 2]
      n++
    }
  }
  if (n === 0) return { r: 0, g: 0, b: 0 }
  return { r: r / n, g: g / n, b: b / n }
}

/** Mean (R-B) over the interior of the named half. */
export function redMinusBlue(image: ImageData, side: 'left' | 'right'): number {
  const m = halfInteriorMeans(image, side)
  return m.r - m.b
}

/** Mean (B-R) over the interior of the named half. */
export function blueMinusRed(image: ImageData, side: 'left' | 'right'): number {
  const m = halfInteriorMeans(image, side)
  return m.b - m.r
}

/** 95th percentile of |luma(x+1,y) - luma(x,y)| over all horizontal adjacent pairs. */
export function edgeContrast(image: ImageData): number {
  const { data, width, height } = image
  const steps: number[] = []
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width - 1; x++) {
      const i1 = (y * width + x) * 4
      const i2 = (y * width + (x + 1)) * 4
      steps.push(Math.abs(lumaAt(data, i1) - lumaAt(data, i2)))
    }
  }
  if (steps.length === 0) return 0
  steps.sort((a, b) => a - b)
  const idx = Math.min(steps.length - 1, Math.floor(0.95 * (steps.length - 1)))
  return steps[idx]
}
