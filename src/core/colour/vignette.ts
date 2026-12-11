/**
 * Vignette correction: divides by a radial falloff fitted from border brightness.
 * Amount 0-1. Deterministic, no model.
 */

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))
const clamp255 = (v: number): number => Math.max(0, Math.min(255, v))

function copyImage(src: ImageData): ImageData {
  return new ImageData(new Uint8ClampedArray(src.data), src.width, src.height)
}

function lumaOf(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function fixVignette(src: ImageData, amount: number): ImageData {
  const t = clamp01(amount)
  if (!Number.isFinite(amount) || t <= 0) return copyImage(src)

  const w = src.width
  const h = src.height
  const d = src.data
  const cx = (w - 1) / 2
  const cy = (h - 1) / 2
  const maxR = Math.sqrt(cx * cx + cy * cy)
  if (maxR === 0) return copyImage(src)

  // Sample centre and border luma to fit a radial falloff model:
  // falloff(r) = 1 - k * r^2, where r is normalized distance from centre (0..1).
  let centerSum = 0
  let centerN = 0
  let borderSum = 0
  let borderN = 0
  const borderMargin = Math.max(2, Math.round(Math.min(w, h) * 0.08))
  const centerR = Math.min(w, h) * 0.2

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const lum = lumaOf(d[i], d[i + 1], d[i + 2])
      const dx = x - cx
      const dy = y - cy
      const dist = Math.sqrt(dx * dx + dy * dy)
      if (dist <= centerR) {
        centerSum += lum
        centerN++
      }
      const isBorder = x < borderMargin || x >= w - borderMargin || y < borderMargin || y >= h - borderMargin
      if (isBorder) {
        // weight by radius to capture corner darkening
        borderSum += lum
        borderN++
      }
    }
  }

  const centerMean = centerN > 0 ? centerSum / centerN : 0
  const borderMean = borderN > 0 ? borderSum / borderN : 0
  if (centerMean <= 1) return copyImage(src)

  // Estimate k from border/center ratio. Border samples span a range of radii;
  // use an effective radius factor (border average r^2 ~ 0.7 of corner r^2).
  const ratio = borderMean / centerMean
  // ratio ~= 1 - k * rEff^2  => k = (1 - ratio) / rEff^2
  const rEff2 = 0.65
  let k = (1 - ratio) / rEff2
  // Only correct darkening (positive k); clamp to avoid inversion/extreme boost.
  k = Math.max(0, Math.min(0.8, k))
  if (k < 0.001) return copyImage(src)

  const out = new ImageData(w, h)
  const od = out.data
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const dx = x - cx
      const dy = y - cy
      const rn = Math.sqrt(dx * dx + dy * dy) / maxR
      const falloff = Math.max(0.2, 1 - k * rn * rn)
      const correction = 1 / falloff
      // apply amount: lerp(1, correction, t)
      const gain = 1 + (correction - 1) * t
      od[i] = clamp255(d[i] * gain)
      od[i + 1] = clamp255(d[i + 1] * gain)
      od[i + 2] = clamp255(d[i + 2] * gain)
      od[i + 3] = d[i + 3]
    }
  }
  return out
}
