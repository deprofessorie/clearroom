/**
 * Luma-only separable bilateral denoise with 3x3 box chroma smoothing.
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

export function bilateralDenoise(src: ImageData, strength: number): ImageData {
  if (!Number.isFinite(strength) || strength <= 0) return copyImage(src)
  const s = clamp01(strength)

  const w = src.width
  const h = src.height
  const n = w * h
  const d = src.data

  const Y = new Float32Array(n)
  const Cb = new Float32Array(n)
  const Cr = new Float32Array(n)
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const r = d[i]
    const g = d[i + 1]
    const b = d[i + 2]
    const y = lumaOf(r, g, b)
    Y[p] = y
    Cb[p] = b - y
    Cr[p] = r - y
  }

  const sigmaR = 12 + 28 * s
  const twoSigmaR2 = 2 * sigmaR * sigmaR

  // Separable bilateral on luma: horizontal then vertical. 1-2-1 spatial weights.
  const spatial = [1, 2, 1]
  const tmp = new Float32Array(n)

  // horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      const center = Y[row + x]
      let sum = 0
      let wSum = 0
      for (let t = -1; t <= 1; t++) {
        const xx = Math.min(w - 1, Math.max(0, x + t))
        const v = Y[row + xx]
        const dL = v - center
        const rw = Math.exp(-(dL * dL) / twoSigmaR2)
        const wt = spatial[t + 1] * rw
        sum += v * wt
        wSum += wt
      }
      tmp[row + x] = wSum > 0 ? sum / wSum : center
    }
  }

  const Yout = new Float32Array(n)
  // vertical pass
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const center = tmp[y * w + x]
      let sum = 0
      let wSum = 0
      for (let t = -1; t <= 1; t++) {
        const yy = Math.min(h - 1, Math.max(0, y + t))
        const v = tmp[yy * w + x]
        const dL = v - center
        const rw = Math.exp(-(dL * dL) / twoSigmaR2)
        const wt = spatial[t + 1] * rw
        sum += v * wt
        wSum += wt
      }
      Yout[y * w + x] = wSum > 0 ? sum / wSum : center
    }
  }

  // 3x3 box on chroma planes, sampled directly during reconstruction (no CbOut/CrOut arrays).
  const out = new ImageData(w, h)
  const od = out.data
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const p = py * w + px
      let cbSum = 0
      let crSum = 0
      let count = 0
      for (let dy = -1; dy <= 1; dy++) {
        const yy = py + dy
        if (yy < 0 || yy >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          const xx = px + dx
          if (xx < 0 || xx >= w) continue
          const j = yy * w + xx
          cbSum += Cb[j]
          crSum += Cr[j]
          count++
        }
      }
      const y = Yout[p]
      const cb = count > 0 ? cbSum / count : Cb[p]
      const cr = count > 0 ? crSum / count : Cr[p]
      const r = y + cr
      const b = y + cb
      const g = (y - 0.2126 * r - 0.0722 * b) / 0.7152
      const i = p * 4
      od[i] = clamp255(r)
      od[i + 1] = clamp255(g)
      od[i + 2] = clamp255(b)
      od[i + 3] = 255
    }
  }
  return out
}

