/**
 * Vibrance: saturation boost weighted by (1 - saturation), so already-saturated
 * colours gain less than washed-out ones. Deterministic, no model.
 */

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))
const clamp255 = (v: number): number => Math.max(0, Math.min(255, v))

function copyImage(src: ImageData): ImageData {
  return new ImageData(new Uint8ClampedArray(src.data), src.width, src.height)
}

function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  const s = max === 0 ? 0 : d / max
  let h = 0
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h /= 6
    if (h < 0) h += 1
  }
  return { h, s, v: max }
}

function hsvToRgb(h: number, s: number, v: number): { r: number; g: number; b: number } {
  const c = v * s
  const x = c * (1 - Math.abs(((h * 6) % 2) - 1))
  const m = v - c
  let r = 0, g = 0, b = 0
  const hh = h * 6
  if (hh < 1) { r = c; g = x; b = 0 }
  else if (hh < 2) { r = x; g = c; b = 0 }
  else if (hh < 3) { r = 0; g = c; b = x }
  else if (hh < 4) { r = 0; g = x; b = c }
  else if (hh < 5) { r = x; g = 0; b = c }
  else { r = c; g = 0; b = x }
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 }
}

export function applyVibrance(src: ImageData, amount: number): ImageData {
  const t = clamp01(amount)
  if (!Number.isFinite(amount) || t <= 0) return copyImage(src)

  const out = new ImageData(src.width, src.height)
  const d = src.data
  const od = out.data
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] / 255
    const g = d[i + 1] / 255
    const b = d[i + 2] / 255
    const { h, s, v } = rgbToHsv(r, g, b)
    // Weight by (1 - saturation): low-sat gets more boost. Pixels that are
    // essentially achromatic (s < 0.02) are left alone ? they have no reliable
    // hue to amplify and boosting them invents colour (e.g. neutral grey -> red).
    const boost = t * (1 - s)
    const newS = s < 0.02 ? s : Math.min(1, s + (1 - s) * boost)
    const rgb = hsvToRgb(h, newS, v)
    od[i] = clamp255(rgb.r)
    od[i + 1] = clamp255(rgb.g)
    od[i + 2] = clamp255(rgb.b)
    od[i + 3] = d[i + 3]
  }
  return out
}
