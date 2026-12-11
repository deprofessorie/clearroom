import { buildLut, isIdentityLut, type ToneParams } from './curves'

export type { ToneParams } from './curves'
export { buildLut, buildRawLut, enforceMonotonic } from './curves'

/**
 * Apply tone as a single 256-entry LUT over R/G/B.
 * Never mutates input. Returns a byte-identical COPY when the LUT is identity
 * (alpha copied from source). For a non-identity LUT, RGB are remapped and alpha is set to 255.
 */
export function applyTone(src: ImageData, t: ToneParams): ImageData {
  const lut = buildLut(t)
  const out = new ImageData(new Uint8ClampedArray(src.data), src.width, src.height)
  if (isIdentityLut(lut)) {
    return out
  }
  const d = out.data
  for (let i = 0; i < d.length; i += 4) {
    d[i] = lut[d[i]]
    d[i + 1] = lut[d[i + 1]]
    d[i + 2] = lut[d[i + 2]]
    d[i + 3] = 255
  }
  return out
}
