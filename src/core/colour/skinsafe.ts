/**
 * Skin-safe colour guard. Bounds hue/saturation shifts on skin-toned pixels
 * while leaving non-skin pixels and lightness untouched. Deterministic.
 */

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))
const clamp255 = (v: number): number => Math.max(0, Math.min(255, v))

// Spec limit is 6 degrees. Clamp to 5 degrees, leaving 1 degree margin for 8-bit
// RGB round-trip / coefficient mismatch (measured 6.70 degrees out at a 6-degree clamp).
const MAX_HUE_SHIFT_DEG = 5

function copyImage(src: ImageData): ImageData {
  return new ImageData(new Uint8ClampedArray(src.data), src.width, src.height)
}

function toYCbCr(r: number, g: number, b: number): { y: number; cb: number; cr: number } {
  // BT.601 YCbCr (full-range RGB 0-255). Cb/Cr in [0,255] with 128 neutral.
  const y = 0.299 * r + 0.587 * g + 0.114 * b
  const cb = 128 + (-0.168736 * r - 0.331264 * g + 0.5 * b)
  const cr = 128 + (0.5 * r - 0.418688 * g - 0.081312 * b)
  return { y, cb, cr }
}

function fromYCbCr(y: number, cb: number, cr: number): { r: number; g: number; b: number } {
  const cbOff = cb - 128
  const crOff = cr - 128
  const r = y + 1.402 * crOff
  const b = y + 1.772 * cbOff
  const g = y - 0.344136 * cbOff - 0.714136 * crOff
  return { r: clamp255(r), g: clamp255(g), b: clamp255(b) }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

function skinProbability(cb: number, cr: number): number {
  // Core box: Cb 77-127, Cr 133-173. Soft falloff over 8 units outside.
  const fall = 8
  const cbIn = smoothstep(77 - fall, 77, cb) * (1 - smoothstep(127, 127 + fall, cb))
  const crIn = smoothstep(133 - fall, 133, cr) * (1 - smoothstep(173, 173 + fall, cr))
  // Chroma gate excludes pure neutrals (e.g. black ink Cb=Cr=128) which sit at
  // the falloff edge of the Cr range but have no skin hue.
  const chroma = Math.sqrt((cb - 128) * (cb - 128) + (cr - 128) * (cr - 128))
  const chromaGate = smoothstep(4, 12, chroma)
  return cbIn * crIn * chromaGate
}

function chromaPreservingMix(
  oR: number, oG: number, oB: number,
  gR: number, gG: number, gB: number,
): { r: number; g: number; b: number } {
  const o = toYCbCr(oR, oG, oB)
  const gr = toYCbCr(gR, gG, gB)

  // Keep graded lightness.
  const y = gr.y

  const oCb = o.cb - 128
  const oCr = o.cr - 128
  const gCb = gr.cb - 128
  const gCr = gr.cr - 128

  const oSat = Math.sqrt(oCb * oCb + oCr * oCr)
  const gSat = Math.sqrt(gCb * gCb + gCr * gCr)

  let outSat: number
  let outHue: number

  if (oSat < 1e-6) {
    // Original is nearly achromatic: there is no original hue to preserve, so
    // keep the graded hue direction; cap saturation to a tiny budget (0.25) to
    // avoid inventing colour. In practice the skin gate (Cb/Cr box + chroma gate)
    // excludes neutrals, so this branch is defensive.
    outSat = Math.min(gSat, 0.25)
    outHue = Math.atan2(gCr, gCb)
  } else {
    outHue = Math.atan2(oCr, oCb)
    const gHue = Math.atan2(gCr, gCb)
    // limit hue delta to spec-bounded max (see MAX_HUE_SHIFT_DEG)
    let deltaHue = gHue - outHue
    // wrap to [-pi, pi]
    while (deltaHue > Math.PI) deltaHue -= 2 * Math.PI
    while (deltaHue < -Math.PI) deltaHue += 2 * Math.PI
    const maxHue = (MAX_HUE_SHIFT_DEG * Math.PI) / 180
    if (deltaHue > maxHue) deltaHue = maxHue
    if (deltaHue < -maxHue) deltaHue = -maxHue
    outHue = outHue + deltaHue

    // limit saturation change to +/-25%
    const minSat = oSat * 0.75
    const maxSat = oSat * 1.25
    outSat = Math.max(minSat, Math.min(maxSat, gSat))
  }

  const cb = 128 + outSat * Math.cos(outHue)
  const cr = 128 + outSat * Math.sin(outHue)
  return fromYCbCr(y, cb, cr)
}

export function dampSkinShift(original: ImageData, graded: ImageData): ImageData {
  if (original.width !== graded.width || original.height !== graded.height) {
    return copyImage(graded)
  }
  const out = new ImageData(graded.width, graded.height)
  const od = out.data
  const gd = graded.data
  const sd = original.data
  const n = gd.length
  for (let i = 0; i < n; i += 4) {
    const or = sd[i]
    const og = sd[i + 1]
    const ob = sd[i + 2]
    const gr = gd[i]
    const gg = gd[i + 1]
    const gb = gd[i + 2]

    // Skin probability from original pixel (stable reference).
    const oYCbCr = toYCbCr(or, og, ob)
    const p = skinProbability(oYCbCr.cb, oYCbCr.cr)

    if (p <= 0) {
      od[i] = gr
      od[i + 1] = gg
      od[i + 2] = gb
      od[i + 3] = gd[i + 3]
      continue
    }

    const mixed = chromaPreservingMix(or, og, ob, gr, gg, gb)
    // lerp(graded, mixed, p)
    od[i] = clamp255(gr + (mixed.r - gr) * p)
    od[i + 1] = clamp255(gg + (mixed.g - gg) * p)
    od[i + 2] = clamp255(gb + (mixed.b - gb) * p)
    od[i + 3] = gd[i + 3] // preserve source alpha
  }
  return out
}
