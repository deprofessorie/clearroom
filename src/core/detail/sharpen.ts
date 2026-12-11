/**
 * Luminance unsharp mask with a flat-area gate.
 * Deterministic, no model, no randomness.
 */

const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
const clamp255 = (v: number) => Math.max(0, Math.min(255, Math.round(v)))

function copyImage(src: ImageData): ImageData {
  return new ImageData(new Uint8ClampedArray(src.data), src.width, src.height)
}

function lumaOf(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function unsharpSharpen(src: ImageData, amount: number): ImageData {
  if (!Number.isFinite(amount) || amount <= 0) return copyImage(src)
  const a = clamp01(amount)

  const w = src.width
  const h = src.height
  const n = w * h
  const d = src.data

  const Y = new Float32Array(n)
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    Y[p] = lumaOf(d[i], d[i + 1], d[i + 2])
  }

  // Low-pass: 3x3 box blur of luma
  const blur = new Float32Array(n)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0
      let count = 0
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy
        if (yy < 0 || yy >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx
          if (xx < 0 || xx >= w) continue
          sum += Y[yy * w + xx]
          count++
        }
      }
      blur[y * w + x] = count > 0 ? sum / count : Y[y * w + x]
    }
  }

  const gate = 8 + 20 * (1 - a)
  const out = new ImageData(w, h)
  const od = out.data
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const high = Y[p] - blur[p]
    const delta = Math.abs(high) < gate ? 0 : high * a
    od[i] = clamp255(d[i] + delta)
    od[i + 1] = clamp255(d[i + 1] + delta)
    od[i + 2] = clamp255(d[i + 2] + delta)
    od[i + 3] = 255
  }
  return out
}
