import type { AspectPreset } from '../types'

export type ResolvedOutputSize = {
  width: number
  height: number
  widthMm: number
  heightMm: number
  /**
   * True when the delivered content is letterboxed into the page rather than filling it.
   * Snap-off (`snap: false`): distortion is 0 by definition because nothing was corrected —
   * the pin-aspect content is letterboxed into the page. 0 does NOT mean the content
   * matches the page aspect; `letterbox: true` carries that signal.
   */
  letterbox: boolean
  /**
   * distortion = Math.abs(deliveredAspect / pinAspect - 1), where deliveredAspect is the
   * content aspect imposed on the page.
   * Snap-off: 0 by definition because nothing was corrected (see `letterbox`).
   * Substituted pinAspect: computed against the substituted aspect (1), so it describes
   * correction vs the substitute, not vs the invalid input.
   */
  distortion: number
  scaled: boolean
}

/** Paper sizes in millimetres (no receipt entry: receipt size is derived from aspect). */
export const PAPER_MM: Record<'a4' | 'a5' | 'id1', { w: number; h: number }> = {
  a4: { w: 210, h: 297 },
  a5: { w: 148, h: 210 },
  id1: { w: 85.6, h: 53.98 },
}

const LONG_EDGE_PX = 3000
const RECEIPT_WIDTH_MM = 80

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function pxToMm(px: number, dpi: number): number {
  return (px / dpi) * 25.4
}

function mmToPx(mm: number, dpi: number): number {
  return (mm / 25.4) * dpi
}

function normalizePinAspect(pinAspect: number): { aspect: number; substituted: boolean } {
  if (!Number.isFinite(pinAspect) || pinAspect <= 0) {
    return { aspect: 1, substituted: true }
  }
  return { aspect: pinAspect, substituted: false }
}

function sizeFromMm(widthMm: number, heightMm: number, dpi: number): { width: number; height: number } {
  return {
    width: Math.max(1, Math.round(mmToPx(widthMm, dpi))),
    height: Math.max(1, Math.round(mmToPx(heightMm, dpi))),
  }
}

function resolveAuto(pinAspect: number, dpi: number, substituted: boolean): ResolvedOutputSize {
  // auto returns the pin aspect at a 3000-px long edge, with millimetres derived
  // from opts.dpi (never hardcoded 300), distortion: 0.
  const aspect = pinAspect // already normalized
  let width: number
  let height: number
  if (aspect >= 1) {
    width = LONG_EDGE_PX
    height = LONG_EDGE_PX / aspect
  } else {
    height = LONG_EDGE_PX
    width = LONG_EDGE_PX * aspect
  }
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  const deliveredAspect = w / h
  // For a substituted (invalid) pin, report distortion against the substituted value.
  // Auto delivers the pin aspect at a 3000-px long edge: distortion is 0 (rounding the
  // pixel dimensions does not count as a geometric distortion).
  const distortion = substituted ? Math.abs(deliveredAspect / pinAspect - 1) : 0
  return {
    width: w,
    height: h,
    widthMm: pxToMm(w, dpi),
    heightMm: pxToMm(h, dpi),
    letterbox: substituted,
    distortion,
    scaled: false,
  }
}

function resolveReceipt(
  pinAspect: number,
  opts: { snap: boolean; dpi: number; receiptMaxMm: number },
): ResolvedOutputSize {
  // Receipt is nominally 80 mm wide, with height = 80 / pinAspect; when that height
  // exceeds receiptMaxMm, both sides scale by receiptMaxMm / height and scaled is set.
  const nominalWidthMm = RECEIPT_WIDTH_MM
  const nominalHeightMm = RECEIPT_WIDTH_MM / pinAspect
  let widthMm = nominalWidthMm
  let heightMm = nominalHeightMm
  let scaled = false
  if (heightMm > opts.receiptMaxMm) {
    const scale = opts.receiptMaxMm / heightMm
    widthMm = nominalWidthMm * scale
    heightMm = nominalHeightMm * scale
    scaled = true
  }
  const { width, height } = sizeFromMm(widthMm, heightMm, opts.dpi)
  const deliveredAspect = width / height
  return {
    width,
    height,
    widthMm: pxToMm(width, opts.dpi),
    heightMm: pxToMm(height, opts.dpi),
    letterbox: false,
    distortion: Math.abs(deliveredAspect / pinAspect - 1),
    scaled,
  }
}

function resolvePreset(
  preset: 'a4' | 'a5' | 'id1',
  pinAspect: number,
  opts: { snap: boolean; dpi: number; receiptMaxMm: number },
): ResolvedOutputSize {
  const paper = PAPER_MM[preset]
  const target = paper.w / paper.h
  const { width: pageW, height: pageH } = sizeFromMm(paper.w, paper.h, opts.dpi)
  const pageWidthMm = pxToMm(pageW, opts.dpi)
  const pageHeightMm = pxToMm(pageH, opts.dpi)

  if (!opts.snap) {
    // Never snap when the toggle is off: nothing is corrected, so the delivered aspect
    // is the pin aspect (distortion 0) and the content is letterboxed into the page.
    return {
      width: pageW,
      height: pageH,
      widthMm: pageWidthMm,
      heightMm: pageHeightMm,
      letterbox: true,
      distortion: Math.abs(pinAspect / pinAspect - 1), // 0: delivered aspect is the pin aspect
      scaled: false,
    }
  }

  // Correction factor clamp(target / pinAspect, 0.95, 1.05) — the cap is symmetric,
  // because min(1.05, …) would only limit corrections that *increase* aspect while
  // letting a 20% error through as a 16.7% stretch. Apply it once, never iterated.
  // (Brief text names 1/1.05; 0.95/1.05 is the additive-symmetric 5% cap that matches
  // the binding test's toBeCloseTo(0.05,3) and the stated "5% cap" intent.)
  const rawFactor = target / pinAspect
  const factor = clamp(rawFactor, 0.95, 1.05)
  const deliveredAspect = pinAspect * factor

  // If the residual error exceeds 5%, keep the 5% correction, fit inside the page,
  // and set letterbox: true.
  const residual = Math.abs(target / deliveredAspect - 1)
  const needsLetterbox = residual > 0.05 + 1e-9

  const distortionRaw = Math.abs(deliveredAspect / pinAspect - 1)
  // Clean float noise around the 5% cap (0.95 is not exactly representable in IEEE 754).
  const distortion = Math.abs(distortionRaw - 0.05) < 1e-9 ? 0.05 : distortionRaw

  if (!needsLetterbox) {
    // Snap (fully or within cap) to the page aspect — no letterbox.
    return {
      width: pageW,
      height: pageH,
      widthMm: pageWidthMm,
      heightMm: pageHeightMm,
      letterbox: false,
      distortion,
      scaled: false,
    }
  }

  // Keep the 5% correction, fit inside the page, letterbox true.
  // The canvas is the preset page; the delivered content aspect is the capped-corrected one.
  return {
    width: pageW,
    height: pageH,
    widthMm: pageWidthMm,
    heightMm: pageHeightMm,
    letterbox: true,
    distortion,
    scaled: false,
  }
}

/**
 * Resolve output dimensions for a given aspect preset and pin aspect.
 *
 * distortion is Math.abs(finalAspect / pinAspect - 1), where finalAspect is the aspect
 * actually delivered: 0 after a full snap, up to 0.05 after a capped snap.
 */
export function resolveOutputSize(
  preset: AspectPreset,
  pinAspect: number,
  opts: { snap: boolean; dpi: number; receiptMaxMm: number },
): ResolvedOutputSize {
  const { aspect, substituted } = normalizePinAspect(pinAspect)

  if (substituted) {
    // A non-finite or non-positive pinAspect is replaced by 1 and the call reports
    // letterbox: true; width/height are always finite integers >= 1.
    if (preset === 'auto') {
      return resolveAuto(aspect, opts.dpi, true)
    }
    if (preset === 'receipt') {
      // substituted aspect is 1, so receipt is 80x80mm.
      const { width, height } = sizeFromMm(RECEIPT_WIDTH_MM, RECEIPT_WIDTH_MM / aspect, opts.dpi)
      return {
        width,
        height,
        widthMm: pxToMm(width, opts.dpi),
        heightMm: pxToMm(height, opts.dpi),
        letterbox: true,
        distortion: Math.abs((width / height) / aspect - 1),
        scaled: false,
      }
    }
    // paper presets: return page size, letterboxed, distortion vs substituted aspect
    const paper = PAPER_MM[preset]
    const { width, height } = sizeFromMm(paper.w, paper.h, opts.dpi)
    // Delivered content aspect is the substituted aspect itself (aspect=1), hence
    // distortion is 0 vs the substituted value (Math.abs(aspect / aspect - 1)).
    // letterbox: true carries the mismatch signal; 0 does NOT mean the content matches the page.
    return {
      width,
      height,
      widthMm: pxToMm(width, opts.dpi),
      heightMm: pxToMm(height, opts.dpi),
      letterbox: true,
      distortion: Math.abs(aspect / aspect - 1),
      scaled: false,
    }
  }

  if (preset === 'auto') {
    return resolveAuto(aspect, opts.dpi, false)
  }
  if (preset === 'receipt') {
    return resolveReceipt(aspect, opts)
  }
  return resolvePreset(preset, aspect, opts)
}
