/**
 * Soft Sauvola clean-scan: local-threshold contrast lift on the luma plane.
 * Deterministic, no model, no randomness.
 *
 * Known limitation (accepted, do not "fix"): a solid monochrome mark larger
 * than the local window is inverted, because a flat dark region has std = 0 and
 * Sauvola reads it as background (pushed toward white). Distinguishing such a
 * mark from an illumination gradient at the same scale is not possible from
 * local statistics alone; a global threshold or a multi-scale guard breaks the
 * uneven-light case (paper luma 138 must stay white while ink 143 goes black).
 * `scan` defaults off and the strength slider is the mitigation. This is
 * intentional. Measured at the shipped radius (r=15, min(w,h)/20 on a 400x300
 * image): an 80x80 luma-120 block on 200-luma paper comes out 52.1% white
 * (3332/6400 pixels, luma > 200) at strength 1.
 */

import { lumaAt } from './stats'

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))
const clamp255 = (v: number): number => Math.max(0, Math.min(255, v))

function copyImage(src: ImageData): ImageData {
  return new ImageData(new Uint8ClampedArray(src.data), src.width, src.height)
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

export function cleanScan(src: ImageData, strength: number): ImageData {
  const t = clamp01(strength)
  if (!Number.isFinite(strength) || t <= 0) return copyImage(src)

  const w = src.width
  const h = src.height
  const d = src.data
  const out = new ImageData(new Uint8ClampedArray(d), w, h)
  const od = out.data

  // Physical window: preview (<=1600px long edge) and export (up to 12MP) must
  // see the same content-sized neighbourhood. Radius floors at 8 so bounds
  // clamping is still exercised on tiny images (e.g. 10x10).
  const radius = Math.min(160, Math.max(8, Math.round(Math.min(w, h) / 20)))
  const k = 0.2
  const R = 128
  // Width grows as strength falls: crisp near t=1, soft at lower strength.
  const width = 20 + 110 * (1 - t)

  const colSum = new Float64Array(w)
  const colSumSq = new Float64Array(w)

  // Initialise window for row 0: rows [0, min(h-1, radius)].
  const y1Init = Math.min(h - 1, radius)
  for (let yy = 0; yy <= y1Init; yy++) {
    const rowOff = yy * w
    for (let x = 0; x < w; x++) {
      const l = lumaAt(d, (rowOff + x) * 4)
      colSum[x] += l
      colSumSq[x] += l * l
    }
  }

  let y0 = 0
  let y1 = y1Init

  for (let y = 0; y < h; y++) {
    // Horizontal sliding window over column accumulators.
    let winSum = 0
    let winSumSq = 0
    const x1Init = Math.min(w - 1, radius)
    for (let x = 0; x <= x1Init; x++) {
      winSum += colSum[x]
      winSumSq += colSumSq[x]
    }
    let x0w = 0
    let x1 = x1Init

    for (let x = 0; x < w; x++) {
      const area = (y1 - y0 + 1) * (x1 - x0w + 1)
      const mean = winSum / area
      const variance = Math.max(0, winSumSq / area - mean * mean)
      const std = Math.sqrt(variance)
      const threshold = mean * (1 + k * (std / R - 1))

      const i = (y * w + x) * 4
      const r = d[i]
      const g = d[i + 1]
      const b = d[i + 2]
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b

      // Saturation weight: solid coloured marks (high sat, std~0) would be
      // classified as background by luma alone; weight the whole effect so
      // neutral paper/ink (sat 0 => wSat 1) is unchanged.
      const maxC = Math.max(r, g, b)
      const minC = Math.min(r, g, b)
      const sat = maxC === 0 ? 0 : (maxC - minC) / maxC
      const wSat = 1 - sat
      const lift = t * wSat
      const chromaKeep = 1 - t * 0.85 * wSat

      const edge = smoothstep(threshold - width, threshold + width, l)
      const target = edge * 255
      const newL = l + (target - l) * lift
      const delta = newL - l

      const nr = clamp255(r + delta)
      const ng = clamp255(g + delta)
      const nb = clamp255(b + delta)
      const gray = clamp255(l + delta)

      od[i] = clamp255(gray + (nr - gray) * chromaKeep)
      od[i + 1] = clamp255(gray + (ng - gray) * chromaKeep)
      od[i + 2] = clamp255(gray + (nb - gray) * chromaKeep)
      od[i + 3] = d[i + 3]

      // Slide horizontal window.
      const nextX1 = x + radius + 1
      if (nextX1 < w) {
        winSum += colSum[nextX1]
        winSumSq += colSumSq[nextX1]
        x1 = nextX1
      }
      const removeX = x - radius
      if (removeX >= 0) {
        winSum -= colSum[removeX]
        winSumSq -= colSumSq[removeX]
        x0w = removeX + 1
      }
    }

    // Slide vertical window down for next row.
    const removeY = y - radius
    if (removeY >= 0) {
      const rowOff = removeY * w
      for (let x = 0; x < w; x++) {
        const l = lumaAt(d, (rowOff + x) * 4)
        colSum[x] -= l
        colSumSq[x] -= l * l
      }
      y0 = removeY + 1
    }
    const addY = y + radius + 1
    if (addY < h) {
      const rowOff = addY * w
      for (let x = 0; x < w; x++) {
        const l = lumaAt(d, (rowOff + x) * 4)
        colSum[x] += l
        colSumSq[x] += l * l
      }
      y1 = addY
    }
  }

  return out
}
