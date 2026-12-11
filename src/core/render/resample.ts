import type { Pt } from '../types'

/**
 * Warp `src` into a new `outW x outH` image by sampling through `sample`.
 *
 * The sampler returns continuous source-image coordinates where pixel `i` spans
 * `[i, i+1)` and its centre sits at `i + 0.5`. We subtract 0.5 before flooring
 * so an identity sampler reproduces the source pixel-for-pixel.
 *
 * Non-finite sample coordinates resolve to source pixel (0,0) deliberately.
 * Output alpha is always 255 (warped document is opaque).
 */
export function warpImage(
  src: ImageData,
  outW: number,
  outH: number,
  sample: (u: number, v: number) => Pt,
): ImageData {
  if (outW <= 0 || outH <= 0) throw new RangeError('warpImage: outW and outH must be > 0')
  const out = new ImageData(outW, outH)
  const srcData = src.data
  const outData = out.data
  const sw = src.width
  const sh = src.height
  const maxX = sw - 1
  const maxY = sh - 1

  for (let y = 0; y < outH; y++) {
    const v = (y + 0.5) / outH
    for (let x = 0; x < outW; x++) {
      const u = (x + 0.5) / outW
      const p = sample(u, v)

      let sx = p.x - 0.5
      let sy = p.y - 0.5
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) {
        // Non-finite resolves to pixel (0,0) unconditionally.
        sx = 0
        sy = 0
      }

      const x0 = Math.floor(sx)
      const y0 = Math.floor(sy)
      const fx = sx - x0
      const fy = sy - y0

      let ix0 = x0
      let iy0 = y0
      let ix1 = x0 + 1
      let iy1 = y0 + 1

      if (ix0 < 0) ix0 = 0
      else if (ix0 > maxX) ix0 = maxX
      if (iy0 < 0) iy0 = 0
      else if (iy0 > maxY) iy0 = maxY
      if (ix1 < 0) ix1 = 0
      else if (ix1 > maxX) ix1 = maxX
      if (iy1 < 0) iy1 = 0
      else if (iy1 > maxY) iy1 = maxY

      const w00 = (1 - fx) * (1 - fy)
      const w10 = fx * (1 - fy)
      const w01 = (1 - fx) * fy
      const w11 = fx * fy

      const i00 = (iy0 * sw + ix0) * 4
      const i10 = (iy0 * sw + ix1) * 4
      const i01 = (iy1 * sw + ix0) * 4
      const i11 = (iy1 * sw + ix1) * 4

      const o = (y * outW + x) * 4
      outData[o] = srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11
      outData[o + 1] = srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11
      outData[o + 2] = srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11
      outData[o + 3] = 255
    }
  }

  return out
}
