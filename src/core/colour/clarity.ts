/**
 * Clarity: large-radius unsharp on the luma plane (local contrast).
 * Radius is physical: scales with image size so preview and export match.
 * Deterministic, no model.
 */

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))
const clamp255 = (v: number): number => Math.max(0, Math.min(255, v))

function copyImage(src: ImageData): ImageData {
  return new ImageData(new Uint8ClampedArray(src.data), src.width, src.height)
}

function lumaOf(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function blurH(src: Float32Array, w: number, h: number, radius: number, dst: Float32Array): void {
  const diam = radius * 2 + 1
  for (let y = 0; y < h; y++) {
    const row = y * w
    let sum = 0
    // initial window centered at x=0
    for (let k = -radius; k <= radius; k++) {
      const xx = Math.min(w - 1, Math.max(0, k))
      sum += src[row + xx]
    }
    for (let x = 0; x < w; x++) {
      dst[row + x] = sum / diam
      // slide: remove x-radius, add x+radius+1
      const removeX = Math.min(w - 1, Math.max(0, x - radius))
      const addX = Math.min(w - 1, Math.max(0, x + radius + 1))
      sum += src[row + addX] - src[row + removeX]
    }
  }
}

function blurV(src: Float32Array, w: number, h: number, radius: number, dst: Float32Array): void {
  const diam = radius * 2 + 1
  for (let x = 0; x < w; x++) {
    let sum = 0
    for (let k = -radius; k <= radius; k++) {
      const yy = Math.min(h - 1, Math.max(0, k))
      sum += src[yy * w + x]
    }
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum / diam
      const removeY = Math.min(h - 1, Math.max(0, y - radius))
      const addY = Math.min(h - 1, Math.max(0, y + radius + 1))
      sum += src[addY * w + x] - src[removeY * w + x]
    }
  }
}

export function applyClarity(src: ImageData, amount: number): ImageData {
  const t = clamp01(amount)
  if (!Number.isFinite(amount) || t <= 0) return copyImage(src)

  const w = src.width
  const h = src.height
  const d = src.data
  const n = w * h

  // Physical radius: scales with image so preview/export match.
  const radius = Math.min(64, Math.max(4, Math.round(Math.min(w, h) / 40)))

  const Y = new Float32Array(n)
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    Y[p] = lumaOf(d[i], d[i + 1], d[i + 2])
  }

  const tmp = new Float32Array(n)
  const blurred = new Float32Array(n)
  blurH(Y, w, h, radius, tmp)
  blurV(tmp, w, h, radius, blurred)

  const out = new ImageData(w, h)
  const od = out.data
  // Gain: amount 1 gives a strong but controlled local-contrast lift.
  const gain = 1.5 * t
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const r = d[i]
    const g = d[i + 1]
    const b = d[i + 2]
    const y = Y[p]
    const hi = y - blurred[p]
    const delta = hi * gain
    od[i] = clamp255(r + delta)
    od[i + 1] = clamp255(g + delta)
    od[i + 2] = clamp255(b + delta)
    od[i + 3] = d[i + 3]
  }
  return out
}
