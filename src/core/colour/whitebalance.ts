import type { LightSource, Pt } from '../types'
import { lumaAt, percentile } from '../stats'

const clamp255 = (v: number) => Math.max(0, Math.min(255, v))

export const WB_PRESET_GAINS: Record<LightSource, readonly [number, number, number]> = {
  daylight: [1.0, 1.0, 1.0],
  fluorescent: [0.92, 1.0, 1.12],
  mixed: [1.0, 1.0, 1.02],
  warm: [1.1, 1.0, 0.88],
}

function copyImage(src: ImageData): ImageData {
  return new ImageData(new Uint8ClampedArray(src.data), src.width, src.height)
}


function applyGains(src: ImageData, gains: readonly [number, number, number]): ImageData {
  const out = new ImageData(src.width, src.height)
  const d = src.data
  const o = out.data
  const gr = gains[0]
  const gg = gains[1]
  const gb = gains[2]
  for (let i = 0; i < d.length; i += 4) {
    o[i] = clamp255(d[i] * gr)
    o[i + 1] = clamp255(d[i + 1] * gg)
    o[i + 2] = clamp255(d[i + 2] * gb)
    o[i + 3] = 255
  }
  return out
}

function normalizeAndClipGuard(
  src: ImageData,
  gains: readonly [number, number, number],
): readonly [number, number, number] {
  // normalize to green
  const g = gains[1]
  let gr = g === 0 ? 1 : gains[0] / g
  let gg = 1
  let gb = g === 0 ? 1 : gains[2] / g
  // clip guard: scale all gains so no post-gain channel exceeds 255
  const d = src.data
  let maxOut = 0
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] * gr
    const gv = d[i + 1] * gg
    const b = d[i + 2] * gb
    if (r > maxOut) maxOut = r
    if (gv > maxOut) maxOut = gv
    if (b > maxOut) maxOut = b
  }
  if (maxOut > 255) {
    const s = 255 / maxOut
    gr *= s
    gg *= s
    gb *= s
  }
  return [gr, gg, gb]
}

function channelPercentile(src: ImageData, channel: 0 | 1 | 2, p: number): number {
  // per-channel percentile (0-1) using a 256-bin histogram.
  const pp = Math.max(0, Math.min(1, p))
  const hist = new Uint32Array(256)
  let n = 0
  const d = src.data
  for (let i = 0; i < d.length; i += 4) {
    const v = Math.max(0, Math.min(255, Math.round(d[i + channel])))
    hist[v]++
    n++
  }
  if (n === 0) return 0
  const target = pp * n
  let cumulative = 0
  for (let bin = 0; bin < 256; bin++) {
    cumulative += hist[bin]
    if (cumulative >= target) return bin
  }
  return 255
}

export function autoWhiteBalance(src: ImageData): ImageData {
  // Shades of grey, Minkowski p=6 over pixels with luma between 10th and 90th percentile.
  const lo = percentile(src, 0.1)
  const hi = percentile(src, 0.9)
  const d = src.data
  let sumR = 0
  let sumG = 0
  let sumB = 0
  let n = 0
  for (let i = 0; i < d.length; i += 4) {
    const y = lumaAt(d, i)
    if (y < lo || y > hi) continue
    const r = d[i]
    const g = d[i + 1]
    const b = d[i + 2]
    // accumulate v^6 (numbers are safe in float64 for 0-255^6 * count)
    sumR += r * r * r * r * r * r
    sumG += g * g * g * g * g * g
    sumB += b * b * b * b * b * b
    n++
  }
  if (n === 0) return copyImage(src)
  const mr = Math.pow(sumR / n, 1 / 6)
  const mg = Math.pow(sumG / n, 1 / 6)
  const mb = Math.pow(sumB / n, 1 / 6)
  // gain = 1 / mean (normalized later); guard zeros
  const gr = mr === 0 ? 1 : 1 / mr
  const gg = mg === 0 ? 1 : 1 / mg
  const gb = mb === 0 ? 1 : 1 / mb
  const gains = normalizeAndClipGuard(src, [gr, gg, gb])
  return applyGains(src, gains)
}

export function whiteBalanceFromPoint(src: ImageData, p: Pt): ImageData {
  // Average 11x11 patch clamped to bounds. Channel mean 0 => gain 1.
  const cx = Math.max(0, Math.min(src.width - 1, Math.round(p.x)))
  const cy = Math.max(0, Math.min(src.height - 1, Math.round(p.y)))
  const half = 5
  const x0 = Math.max(0, cx - half)
  const x1 = Math.min(src.width - 1, cx + half)
  const y0 = Math.max(0, cy - half)
  const y1 = Math.min(src.height - 1, cy + half)
  let sumR = 0
  let sumG = 0
  let sumB = 0
  let n = 0
  const d = src.data
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * src.width + x) * 4
      sumR += d[i]
      sumG += d[i + 1]
      sumB += d[i + 2]
      n++
    }
  }
  if (n === 0) return copyImage(src)
  const mr = sumR / n
  const mg = sumG / n
  const mb = sumB / n
  const gr = mr === 0 ? 1 : 1 / mr
  const gg = mg === 0 ? 1 : 1 / mg
  const gb = mb === 0 ? 1 : 1 / mb
  const gains = normalizeAndClipGuard(src, [gr, gg, gb])
  return applyGains(src, gains)
}

export function whiteBalancePreset(src: ImageData, preset: LightSource): ImageData {
  const gains = normalizeAndClipGuard(src, WB_PRESET_GAINS[preset])
  return applyGains(src, gains)
}

export function neutralisePaper(src: ImageData, strength: number): ImageData {
  const s = Math.max(0, Math.min(1, strength))
  if (!Number.isFinite(s) || s <= 0) return copyImage(src)

  // 90th percentile per channel as paper white. Normalise to the green paper percentile
  // (a mean target cancels once gains are green-normalised; paper lands at green p90).
  const pr = channelPercentile(src, 0, 0.9)
  const pg = channelPercentile(src, 1, 0.9)
  const pb = channelPercentile(src, 2, 0.9)
  // No green signal: paper white cannot be measured, so neutralisation is a no-op (not a black frame).
  if (pg === 0) return copyImage(src)
  const gr = pr === 0 ? 1 : pg / pr
  const gg = 1
  const gb = pb === 0 ? 1 : pg / pb
  const gains = normalizeAndClipGuard(src, [gr, gg, gb])

  const out = new ImageData(src.width, src.height)
  const d = src.data
  const o = out.data
  for (let i = 0; i < d.length; i += 4) {
    const nr = clamp255(d[i] * gains[0])
    const ng = clamp255(d[i + 1] * gains[1])
    const nb = clamp255(d[i + 2] * gains[2])
    o[i] = clamp255(d[i] + (nr - d[i]) * s)
    o[i + 1] = clamp255(d[i + 1] + (ng - d[i + 1]) * s)
    o[i + 2] = clamp255(d[i + 2] + (nb - d[i + 2]) * s)
    o[i + 3] = 255
  }
  return out
}


