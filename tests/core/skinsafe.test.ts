import { describe, expect, it } from 'vitest'
import { runPipeline } from '../../src/core/pipeline'
import { opDefaults } from '../../src/core/types'
import type { OpList, PipelineInput } from '../../src/core/types'
import { applyVibrance } from '../../src/core/colour/vibrance'
import { applyClarity } from '../../src/core/colour/clarity'
import { fixVignette } from '../../src/core/colour/vignette'
import { dampSkinShift } from '../../src/core/colour/skinsafe'
import { maxStep, multiplyChannels } from '../helpers'

type Pt = { x: number; y: number }

// --- color helpers (BT.601 for Cb/Cr, Rec.709 for luma to match production) ---
function lumaAtPoint(img: ImageData, p: Pt): number {
  const i = (p.y * img.width + p.x) * 4
  return 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2]
}

function cbcrAt(img: ImageData, p: Pt): { cb: number; cr: number } {
  const i = (p.y * img.width + p.x) * 4
  const r = img.data[i]
  const g = img.data[i + 1]
  const b = img.data[i + 2]
  const cb = 128 + (-0.168736 * r - 0.331264 * g + 0.5 * b)
  const cr = 128 + (0.5 * r - 0.418688 * g - 0.081312 * b)
  return { cb, cr }
}

function chromaHue(img: ImageData, p: Pt): number {
  const { cb, cr } = cbcrAt(img, p)
  return (Math.atan2(cr - 128, cb - 128) * 180) / Math.PI
}

function hueShift(src: ImageData, mask: Set<string>, deg: number): ImageData {
  const out = new ImageData(new Uint8ClampedArray(src.data), src.width, src.height)
  const rad = (deg * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const d = out.data
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      if (!mask.has(`${x},${y}`)) continue
      const i = (y * out.width + x) * 4
      const r = d[i]
      const g = d[i + 1]
      const b = d[i + 2]
      const yv = 0.299 * r + 0.587 * g + 0.114 * b
      const cb = (b - yv) * 0.564
      const cr = (r - yv) * 0.713
      const cb2 = cb * cos - cr * sin
      const cr2 = cb * sin + cr * cos
      d[i] = Math.max(0, Math.min(255, Math.round(yv + 1.402 * cr2)))
      d[i + 1] = Math.max(0, Math.min(255, Math.round(yv - 0.344136 * cb2 - 0.714136 * cr2)))
      d[i + 2] = Math.max(0, Math.min(255, Math.round(yv + 1.772 * cb2)))
    }
  }
  return out
}

function maxHueShift(a: ImageData, b: ImageData, mask: Set<string>): number {
  let max = 0
  for (const key of mask) {
    const [xs, ys] = key.split(',')
    const p = { x: Number(xs), y: Number(ys) }
    const ha = chromaHue(a, p)
    const hb = chromaHue(b, p)
    let diff = Math.abs(ha - hb)
    if (diff > 180) diff = 360 - diff
    if (diff > max) max = diff
  }
  return max
}

function pixelAt(img: ImageData, p: Pt): [number, number, number, number] {
  const i = (p.y * img.width + p.x) * 4
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]]
}

function alphaChannelsIdentical(a: ImageData, b: ImageData): boolean {
  if (a.data.length !== b.data.length) return false
  for (let i = 3; i < a.data.length; i += 4) {
    if (a.data[i] !== b.data[i]) return false
  }
  return true
}

function saturationAt(img: ImageData, p: Pt): number {
  const i = (p.y * img.width + p.x) * 4
  const r = img.data[i] / 255
  const g = img.data[i + 1] / 255
  const b = img.data[i + 2] / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  if (max === 0) return 0
  return (max - min) / max
}

// --- fixtures ---

function skinPortrait(): ImageData {
  // 200x200, skin-tone ellipse (Cb ~105, Cr ~150, luma ~150) on neutral background; alpha 255.
  const w = 200
  const h = 200
  const img = new ImageData(w, h)
  const cx = 100
  const cy = 100
  const rx = 55
  const ry = 70
  // Skin RGB derived from Y=150,Cb=105,Cr=150 (BT.601): (181,142,109)
  const skinR = 181
  const skinG = 142
  const skinB = 109
  const bg = 128
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const nx = (x - cx) / rx
      const ny = (y - cy) / ry
      const inEllipse = nx * nx + ny * ny <= 1
      img.data[i] = inEllipse ? skinR : bg
      img.data[i + 1] = inEllipse ? skinG : bg
      img.data[i + 2] = inEllipse ? skinB : bg
      img.data[i + 3] = 255
    }
  }
  return img
}

function skinMask(img: ImageData): Set<string> {
  // geometric mask (fixed coordinates), not a colour classification of the output.
  const w = img.width
  const h = img.height
  const cx = 100
  const cy = 100
  const rx = 55
  const ry = 70
  const set = new Set<string>()
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / rx
      const ny = (y - cy) / ry
      if (nx * nx + ny * ny <= 1) set.add(`${x},${y}`)
    }
  }
  return set
}

function skinCentre(): Pt {
  return { x: 100, y: 100 }
}
function bgX(): number { return 10 }
function bgY(): number { return 10 }
function bgPoint(): Pt { return { x: bgX(), y: bgY() } }

function pushEverythingHard(src: ImageData): ImageData {
  // vibrance 1, then hueShift(skinMask,30), then hard chroma multiply (x1.6 on Cb/Cr).
  const vibranced = applyVibrance(src, 1)
  const shifted = hueShift(vibranced, skinMask(vibranced), 30)
  // hard chroma multiply x1.6 on Cb/Cr around neutral
  const out = new ImageData(new Uint8ClampedArray(shifted.data), shifted.width, shifted.height)
  const d = out.data
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i]
    const g = d[i + 1]
    const b = d[i + 2]
    const yv = 0.299 * r + 0.587 * g + 0.114 * b
    const cb = (b - yv) * 0.564 * 1.6
    const cr = (r - yv) * 0.713 * 1.6
    d[i] = Math.max(0, Math.min(255, Math.round(yv + 1.402 * cr)))
    d[i + 1] = Math.max(0, Math.min(255, Math.round(yv - 0.344136 * cb - 0.714136 * cr)))
    d[i + 2] = Math.max(0, Math.min(255, Math.round(yv + 1.772 * cb)))
  }
  return out
}

const PAPER_POINT: Pt = { x: 20, y: 20 }
const INK_POINT: Pt = { x: 60, y: 65 }

function yellowedDocument(): ImageData {
  // 400x300, warm paper (240,232,210) with +/-3 jitter and dark neutral ink (35,35,35)
  const w = 400
  const h = 300
  const img = new ImageData(w, h)
  let seed = 0xC0FFEE ^ 0x1234
  const rand = () => {
    seed ^= seed << 13
    seed >>>= 0
    seed ^= seed >>> 17
    seed >>>= 0
    seed ^= seed << 5
    seed >>>= 0
    return (seed >>> 0) / 0x100000000
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const ink = (y >= 60 && y < 75 && x >= 50 && x < 350) || (y >= 160 && y < 175 && x >= 50 && x < 350)
      if (ink) {
        img.data[i] = 35
        img.data[i + 1] = 35
        img.data[i + 2] = 35
      } else {
        const j = Math.floor(rand() * 7) - 3
        img.data[i] = 240 + j
        img.data[i + 1] = 232 + j
        img.data[i + 2] = 210 + j
      }
      img.data[i + 3] = 255
    }
  }
  return img
}

const CENTRE: Pt = { x: 32, y: 32 }

function lumaMatchedPatches(): { lowSat: ImageData; highSat: ImageData } {
  // two 64x64 images at same luma, one at saturation ~0.1 and one at ~0.8
  // Use a fixed luma ~150. Build by mixing grey with a hue.
  const make = (sat: number): ImageData => {
    const img = new ImageData(64, 64)
    // choose a red-ish hue; construct by lerp between grey(150) and a saturated color with same luma
    // saturated color at luma ~150: use (220, 120, 120) ish? compute luma
    // easier: pick base grey 150 and push chroma in CbCr plane.
    const yv = 150
    // target chroma direction: Cr positive (reddish)
    const cr = 60 * sat
    const cb = -20 * sat
    const r = Math.max(0, Math.min(255, Math.round(yv + 1.402 * cr)))
    const g = Math.max(0, Math.min(255, Math.round(yv - 0.344136 * cb - 0.714136 * cr)))
    const b = Math.max(0, Math.min(255, Math.round(yv + 1.772 * cb)))
    for (let i = 0; i < img.data.length; i += 4) {
      img.data[i] = r
      img.data[i + 1] = g
      img.data[i + 2] = b
      img.data[i + 3] = 255
    }
    return img
  }
  return { lowSat: make(0.15), highSat: make(0.9) }
}

const CORNER: Pt = { x: 5, y: 5 }
const CENTRE_200: Pt = { x: 100, y: 100 }

function vignettedGrey(): ImageData {
  // 200x200 flat grey multiplied by a radial falloff reaching 0.6x at CORNER.
  const w = 200
  const h = 200
  const img = new ImageData(w, h)
  const cx = 100
  const cy = 100
  const maxR = Math.sqrt(cx * cx + cy * cy)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - cx
      const dy = y - cy
      const r = Math.sqrt(dx * dx + dy * dy) / maxR
      const falloff = 1 - 0.4 * Math.min(1, r * r)
      const v = Math.round(180 * falloff)
      const i = (y * w + x) * 4
      img.data[i] = v
      img.data[i + 1] = v
      img.data[i + 2] = v
      img.data[i + 3] = 255
    }
  }
  return img
}

function lowContrastBoard(): ImageData {
  // 400x200 checkerboard alternating luma 120 / 136
  const w = 400
  const h = 200
  const img = new ImageData(w, h)
  const block = 20
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = ((Math.floor(x / block) + Math.floor(y / block)) % 2 === 0) ? 120 : 136
      const i = (y * w + x) * 4
      img.data[i] = v
      img.data[i + 1] = v
      img.data[i + 2] = v
      img.data[i + 3] = 255
    }
  }
  return img
}

function uniformGrey(v: number): ImageData {
  const img = new ImageData(100, 100)
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i] = v
    img.data[i + 1] = v
    img.data[i + 2] = v
    img.data[i + 3] = 255
  }
  return img
}

function scale2x(img: ImageData): ImageData {
  const out = new ImageData(img.width * 2, img.height * 2)
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      const si = (Math.floor(y / 2) * img.width + Math.floor(x / 2)) * 4
      const di = (y * out.width + x) * 4
      out.data[di] = img.data[si]
      out.data[di + 1] = img.data[si + 1]
      out.data[di + 2] = img.data[si + 2]
      out.data[di + 3] = img.data[si + 3]
    }
  }
  return out
}

function downsample2x(img: ImageData): ImageData {
  const out = new ImageData(Math.floor(img.width / 2), Math.floor(img.height / 2))
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      const si = (y * 2 * img.width + x * 2) * 4
      const di = (y * out.width + x) * 4
      out.data[di] = img.data[si]
      out.data[di + 1] = img.data[si + 1]
      out.data[di + 2] = img.data[si + 2]
      out.data[di + 3] = img.data[si + 3]
    }
  }
  return out
}

describe('colour/skinsafe + vibrance/clarity/vignette', () => {
  it('keeps skin hue inside 6 degrees at maximum grading', () => {
    const portrait = skinPortrait();
    const graded = pushEverythingHard(portrait);   // vibrance 1 + a 30° hostile rotation + hard chroma multiply
    // Anti-vacuity: scaling Cb and Cr by the same factor preserves the hue angle,
    // so the grading must genuinely rotate hue or the bound below asserts nothing.
    expect(maxHueShift(graded, portrait, skinMask(portrait))).toBeGreaterThan(20);
    const out = dampSkinShift(portrait, graded);
    expect(maxHueShift(out, portrait, skinMask(portrait))).toBeLessThan(6.5);  // limit is 6°; leave float room
  });

  it('clamps a 30-degree hue shift to at most 6.05 degrees, directly', () => {
    // The pipeline assertion above cannot distinguish a 6.4° implementation.
    // Feed the pass a pair whose hue differs by 30° and measure the output.
    const original = skinPortrait();
    const shifted = hueShift(original, skinMask(original), 30);
    const out = dampSkinShift(original, shifted);
    expect(maxHueShift(out, original, skinMask(original))).toBeLessThanOrEqual(6.05);
  });

  it('never moves a skin pixel spatially', () => {
    const portrait = skinPortrait();
    const out = dampSkinShift(portrait, pushEverythingHard(portrait));
    expect(out.width).toBe(portrait.width);
    expect(out.height).toBe(portrait.height);
    expect(out.data.length).toBe(portrait.data.length);
    expect(alphaChannelsIdentical(out, portrait)).toBe(true);
  });

  it('leaves non-skin pixels untouched', () => {
    const portrait = skinPortrait();
    const graded = pushEverythingHard(portrait);
    const out = dampSkinShift(portrait, graded);
    expect(pixelAt(out, bgPoint())).toEqual(pixelAt(graded, bgPoint()));
  });

  it('does not desaturate a genuinely more saturated skin tone to zero', () => {
    const portrait = skinPortrait();
    const out = dampSkinShift(portrait, pushEverythingHard(portrait));
    expect(saturationAt(out, skinCentre())).toBeGreaterThan(0.15);
  });

  it('keeps the graded lightness on skin', () => {
    const portrait = skinPortrait();
    // Choose the ellipse tone dark enough that a x1.3 lift does NOT clip: with
    // the pinned Cb 105 / Cr 150 and a mid luma (~150) no channel reaches 255,
    // so the bound below tests the pass and not the clamp.
    const brighter = multiplyChannels(portrait, [1.3, 1.3, 1.3]);  // exposure only, hue untouched
    // Anti-vacuity: the graded image must actually be brighter.
    expect(lumaAtPoint(brighter, skinCentre())).toBeGreaterThan(lumaAtPoint(portrait, skinCentre()) * 1.25);
    const out = dampSkinShift(portrait, brighter);
    // The pass bounds hue and saturation. It does NOT revert lightness: an
    // implementation of `lerp(graded, original, p)` passes every hue test and
    // silently discards the user's exposure correction, so pin lightness here.
    expect(lumaAtPoint(out, skinCentre())).toBeGreaterThan(lumaAtPoint(portrait, skinCentre()) * 1.15);
  });

  it('is inert on a yellowed document, which is inside the skin range', () => {
    // Warm paper (240,232,210) gives Cb ~ 105.9 and Cr ~ 135.9: squarely inside
    // the Cb 77-127 / Cr 133-173 box, with the same Cb as skinPortrait(). The
    // "documents have no skin pixels" premise is FALSE for aged paper, so this
    // test must use a warm doc, not the neutral baseDocument().
    const doc = yellowedDocument();
    const gradedDoc = applyVibrance(doc, 1);
    // The pass must leave the neutral ink alone (probability 0) ...
    expect(pixelAt(dampSkinShift(doc, gradedDoc), INK_POINT)).toEqual(pixelAt(gradedDoc, INK_POINT));
    // ... and must not push warm paper further than the documented skin budget.
    const before = Math.abs(chromaHue(doc, PAPER_POINT));
    const after = Math.abs(chromaHue(dampSkinShift(doc, gradedDoc), PAPER_POINT));
    expect(after).toBeLessThanOrEqual(before + 6.05);
  });

  it('separates vibrance from a plain saturation multiply', () => {
    // Vibrance is defined by weighting by (1 - saturation): an already-saturated
    // patch must gain less than an equally bright washed-out patch. A plain
    // saturation multiply passes every other test in this file.
    const { lowSat, highSat } = lumaMatchedPatches();
    const lowGain = saturationAt(applyVibrance(lowSat, 1), CENTRE) - saturationAt(lowSat, CENTRE);
    const highGain = saturationAt(applyVibrance(highSat, 1), CENTRE) - saturationAt(highSat, CENTRE);
    expect(lowGain).toBeGreaterThan(0.05);
    expect(lowGain).toBeGreaterThan(highGain * 1.5);
  });

  it('flattens a vignette without touching the centre', () => {
    const v = vignettedGrey();                        // corner ~0.6x centre luma
    const ratio = (img: ImageData) => lumaAtPoint(img, CORNER) / lumaAtPoint(img, CENTRE_200);
    // Anti-vacuity: the fixture must really be vignetted.
    expect(ratio(v)).toBeLessThan(0.7);
    const out = fixVignette(v, 1);
    expect(ratio(out)).toBeGreaterThan(ratio(v) + 0.15);
    expect(Math.abs(lumaAtPoint(out, CENTRE_200) - lumaAtPoint(v, CENTRE_200))).toBeLessThan(lumaAtPoint(v, CENTRE_200) * 0.05);
  });

  it('raises local contrast but leaves a flat field flat', () => {
    const board = lowContrastBoard();                 // 400x200, 120 | 136, luma step 16
    const flat = uniformGrey(160);
    expect(maxStep(applyClarity(board, 1))).toBeGreaterThan(maxStep(board) * 1.1);
    // Clarity is a local-contrast operator, not a contrast stretch: a constant
    // field has no detail to enhance and must pass through unchanged.
    const flatOut = applyClarity(flat, 1);
    for (let i = 0; i < flatOut.data.length; i += 4) expect(Math.abs(flatOut.data[i] - 160)).toBeLessThanOrEqual(1);
  });

  it('clarity is resolution independent', () => {
    // radius = clamp(round(min(w,h)/40), 4, 64): at 400x200 that is 5, at 800x400 it is 10.
    const small = lowContrastBoard();
    const ref = applyClarity(small, 1);
    const down = downsample2x(applyClarity(scale2x(small), 1));
    let differing = 0;
    let maxDiff = 0;
    for (let i = 0; i < ref.data.length; i++) {
      const d = Math.abs(down.data[i] - ref.data[i]);
      if (d !== 0) { differing++; maxDiff = Math.max(maxDiff, d); }
    }
    const frac = differing / ref.data.length;
    console.log(`[scale] clarity physical maxDiff=${maxDiff} differing=${differing}/${ref.data.length} frac=${frac.toFixed(6)}`);

    // Pinned-radius falsifier (bug): radius fixed at 5 px at both scales.
    // This simulates a pixel-constant window (the bug the physical radius prevents).
    const blurFixed = (src: ImageData, amount: number, radius: number): ImageData => {
      const t = Math.max(0, Math.min(1, amount));
      const w = src.width, h = src.height, d = src.data, n = w * h;
      const Y = new Float32Array(n);
      for (let i = 0, p = 0; i < d.length; i += 4, p++) Y[p] = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      const tmp = new Float32Array(n); const blurred = new Float32Array(n);
      const diam = radius * 2 + 1;
      for (let y = 0; y < h; y++) { const row = y * w; let sum = 0; for (let k = -radius; k <= radius; k++) { const xx = Math.min(w - 1, Math.max(0, k)); sum += Y[row + xx]; } for (let x = 0; x < w; x++) { tmp[row + x] = sum / diam; const removeX = Math.min(w - 1, Math.max(0, x - radius)); const addX = Math.min(w - 1, Math.max(0, x + radius + 1)); sum += Y[row + addX] - Y[row + removeX]; } }
      for (let x = 0; x < w; x++) { let sum = 0; for (let k = -radius; k <= radius; k++) { const yy = Math.min(h - 1, Math.max(0, k)); sum += tmp[yy * w + x]; } for (let y = 0; y < h; y++) { blurred[y * w + x] = sum / diam; const removeY = Math.min(h - 1, Math.max(0, y - radius)); const addY = Math.min(h - 1, Math.max(0, y + radius + 1)); sum += tmp[addY * w + x] - tmp[removeY * w + x]; } }
      const out = new ImageData(w, h); const od = out.data; const gain = 1.5 * t;
      for (let i = 0, p = 0; i < d.length; i += 4, p++) { const r = d[i], g = d[i + 1], b = d[i + 2]; const delta = (Y[p] - blurred[p]) * gain; od[i] = Math.max(0, Math.min(255, Math.round(r + delta))); od[i + 1] = Math.max(0, Math.min(255, Math.round(g + delta))); od[i + 2] = Math.max(0, Math.min(255, Math.round(b + delta))); od[i + 3] = d[i + 3]; }
      return out;
    };
    const refBug = blurFixed(small, 1, 5);
    const downBug = downsample2x(blurFixed(scale2x(small), 1, 5));
    let differingBug = 0; let maxDiffBug = 0;
    for (let i = 0; i < refBug.data.length; i++) { const d = Math.abs(downBug.data[i] - refBug.data[i]); if (d !== 0) { differingBug++; maxDiffBug = Math.max(maxDiffBug, d); } }
    const fracBug = differingBug / refBug.data.length;
    console.log(`[scale] clarity PINNED(r=5 both) maxDiff=${maxDiffBug} differing=${differingBug}/${refBug.data.length} frac=${fracBug.toFixed(6)}`);

    // R73: an odd-sized window is NOT closed under 2x replication, so a scale test
    // may not demand bit-identity. A (2r+1)-sample window at 2x holds 4r+1 samples,
    // i.e. 2r+0.5 original ones, so the local statistics move by a rounding step
    // and the two bounds above must be justified by a measurement, not assumed.
    // Measured (this fixture, deterministic): physical (r=5@400x200, r=10@800x400)
    // maxDiff=2, differing frac=0.3024; pinned-bug (r=5 both scales) maxDiff=10,
    // frac=0.4753. Bound set between correct and broken measurements with ~0.028
    // headroom above the measured physical frac (never relaxed to pass).
    expect(maxDiff).toBeLessThanOrEqual(2);
    expect(frac).toBeLessThan(0.33);       // physical 0.3024; pinned-bug 0.4753
    expect(maxDiff).toBeLessThan(maxDiffBug);
    expect(frac).toBeLessThan(fracBug);
  });

  it('does not clamp the hue white balance just corrected', () => {
    // The snapshot must be taken before `clarity`, not before `whiteBalance`:
    // otherwise the skin pass undoes a warm-indoor correction and the portrait
    // comes back orange — the exact opposite of the app's job.
    const portrait = skinPortrait();
    const cast = multiplyChannels(portrait, [1.2, 1.0, 0.8]);   // warm cast
    const input = (ops: OpList): PipelineInput => ({
      data: cast, warp: null, outW: cast.width, outH: cast.height, ops,
    });
    const wbOnly = runPipeline(input([{ ...opDefaults.whiteBalance, on: true, mode: 'auto' }])).data;
    const full = runPipeline(input([
      { ...opDefaults.whiteBalance, on: true, mode: 'auto' },
      { ...opDefaults.vibrance, amount: 1 },
    ])).data;
    const hCast = chromaHue(cast, skinCentre());
    const hWb = chromaHue(wbOnly, skinCentre());
    const hOut = chromaHue(full, skinCentre());
    // Anti-vacuity: white balance must actually move the hue, or there is nothing to preserve.
    // (An absolute bound like `|after| < |before|/2` is not calibrated for this fixture:
    //  skin is warm by nature, so the residual after a correct WB is not near zero.)
    expect(Math.abs(hWb - hCast)).toBeGreaterThan(6);
    // Measure against the WB-only reference, not against the cast. With the snapshot in
    // the right place the creative stages may move skin hue only inside the 6° budget;
    // with the snapshot before WB they would pull the output back toward the cast.
    expect(Math.abs(hOut - hWb)).toBeLessThan(Math.abs(hCast - hWb) * 0.25);
    expect(Math.abs(hOut - hWb)).toBeLessThanOrEqual(6.05);
  });

  it('runPipeline changes a pixel for each of the three new ops', () => {
    // vibrance needs colour (not neutral grey); clarity/vignette work on luminance.
    const coloured = yellowedDocument();
    const grey = vignettedGrey();
    const input = (data: ImageData, ops: OpList): PipelineInput => ({ data, warp: null, outW: data.width, outH: data.height, ops });
    const vib = runPipeline(input(coloured, [{ ...opDefaults.vibrance, amount: 1 }])).data;
    const cla = runPipeline(input(grey, [{ ...opDefaults.clarity, amount: 1 }])).data;
    const vig = runPipeline(input(grey, [{ ...opDefaults.vignetteFix, amount: 1 }])).data;
    expect(vib.data).not.toEqual(coloured.data);
    expect(cla.data).not.toEqual(grey.data);
    expect(vig.data).not.toEqual(grey.data);
  });

  it('partitions at clarity without reordering (flatten, vibrance, detail)', async () => {
    // A job with flatten, vibrance and detail all non-neutral equals the documented
    // order applied by hand. If partitioning lands after whiteBalance this still
    // passes the white-balance test but would break this ordering contract.
    const src = yellowedDocument();
    const ops: OpList = [
      { ...opDefaults.detail, sharpen: 0.5 },
      { ...opDefaults.vibrance, amount: 0.8 },
      { ...opDefaults.flatten, on: true, strength: 0.6 },
    ];
    const piped = runPipeline({ data: src, warp: null, outW: src.width, outH: src.height, ops }).data;
    // hand-apply in documented order: flatten -> ... -> clarity(none) -> vibrance -> ... -> detail
    // (clarity is identity here). Skin pass snapshot is taken before clarity; since clarity
    // is not in ops (default) snapshot == after scan/tone/wb/paper/flatten stage. vibrance and
    // detail are creative/post-clarity relative to snapshot? clarity is the split point.
    // Order: flatten (pre-clarity) then vibrance (post-clarity) then detail (post-clarity).
    // So manual: out1 = flatten(src); snapshot=out1 (no clarity op but split happens at clarity boundary);
    // out2 = vibrance(out1); out3 = detail(out2); final = dampSkinShift(snapshot,out3).
    // But we must follow pipeline's actual contract: snapshot taken immediately before clarity.
    // With no clarity op present, applying ops before clarity yields flatten result; snapshot is that.
    // Then apply clarity/vibrance/vignetteFix/detail in order => vibrance then detail.
    const { flattenIllumination } = await import('../../src/core/tone/shading');
    const { unsharpSharpen } = await import('../../src/core/detail/sharpen');
    const { bilateralDenoise } = await import('../../src/core/detail/denoise');
    const flat = flattenIllumination(src, 0.6);
    const snapshot = flat; // before clarity stage
    const vibranced = applyVibrance(flat, 0.8);
    const detailed = unsharpSharpen(bilateralDenoise(vibranced, 0), 0.5);
    const expected = dampSkinShift(snapshot, detailed);
    expect(piped.data).toEqual(expected.data);
  });

  it('clarity stays within export budget on 12 MP (perf smoke)', () => {
    // 4000x3000 image; deterministic. Budget: < 4500 ms.
    const big = new ImageData(4000, 3000);
    for (let i = 0; i < big.data.length; i += 4) {
      // mild gradient so it's not totally trivial
      const v = 100 + ((i / 4) % 200);
      big.data[i] = v % 256;
      big.data[i + 1] = (v * 7) % 256;
      big.data[i + 2] = (v * 13) % 256;
      big.data[i + 3] = 255;
    }
    const t0 = performance.now();
    const out = applyClarity(big, 1);
    const ms = performance.now() - t0;
    expect(out.width).toBe(4000);
    expect(ms).toBeLessThan(4500);
    console.log(`[perf] applyClarity 4000x3000 amount=1: ${ms.toFixed(1)} ms`);
  });
});

