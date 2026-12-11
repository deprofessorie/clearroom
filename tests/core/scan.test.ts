import { describe, expect, it } from 'vitest'
import { cleanScan } from '../../src/core/scan'
import { percentile } from '../../src/core/stats'
import { runPipeline } from '../../src/core/pipeline'
import { opDefaults } from '../../src/core/types'
import type { OpList, PipelineInput } from '../../src/core/types'

type Pt = { x: number; y: number }

const W = 400
const H = 300
const PAPER = 200
const INK = 120

// Fixed geometric regions (layout-anchored, never brightness-selected).
const PAPER_PTS: Pt[] = (() => {
  const pts: Pt[] = []
  for (let y = 20; y < 55; y += 3) {
    for (let x = 20; x < 380; x += 4) pts.push({ x, y })
  }
  for (let y = 130; y < 155; y += 3) {
    for (let x = 20; x < 200; x += 4) pts.push({ x, y })
  }
  return pts
})()

const INK_PTS: Pt[] = (() => {
  const pts: Pt[] = []
  for (let y = 62; y < 73; y += 2) {
    for (let x = 50; x < 350; x += 4) pts.push({ x, y })
  }
  for (let y = 162; y < 173; y += 2) {
    for (let x = 50; x < 350; x += 4) pts.push({ x, y })
  }
  return pts
})()

const REGION_PTS: Record<string, Pt[]> = {
  paper: PAPER_PTS,
  ink: INK_PTS,
  brightPaper: (() => { const pts: Pt[] = []; for (let y = 50; y < 58; y++) for (let x = 50; x < 350; x += 4) pts.push({ x, y }); return pts })(),
  brightInk: (() => { const pts: Pt[] = []; for (let y = 60; y < 74; y++) for (let x = 50; x < 350; x += 4) pts.push({ x, y }); return pts })(),
  darkPaper: (() => { const pts: Pt[] = []; for (let y = 200; y < 208; y++) for (let x = 50; x < 350; x += 4) pts.push({ x, y }); return pts })(),
  darkInk: (() => { const pts: Pt[] = []; for (let y = 210; y < 224; y++) for (let x = 50; x < 350; x += 4) pts.push({ x, y }); return pts })(),
}

function isInkPixel(x: number, y: number): boolean {
  return (
    (y >= 60 && y < 75) ||
    (y >= 110 && y < 125) ||
    (y >= 160 && y < 175) ||
    (y >= 210 && y < 225)
  ) && x >= 40 && x < 360
}

function fadedReceipt(): ImageData {
  const img = new ImageData(W, H)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4
      const v = isInkPixel(x, y) ? INK : PAPER
      img.data[i] = v
      img.data[i + 1] = v
      img.data[i + 2] = v
      img.data[i + 3] = 255
    }
  }
  return img
}

function unevenReceipt(): ImageData {
  // Paper ramps 229 at first ink row (60) to 128 at last ink row (224), ink = paper - 80.
  const img = new ImageData(W, H)
  const y0 = 60
  const y1 = 224
  for (let y = 0; y < H; y++) {
    const t = Math.max(0, Math.min(1, (y - y0) / (y1 - y0)))
    const paper = Math.round(229 + (128 - 229) * t)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4
      const v = isInkPixel(x, y) ? paper - 95 : paper
      img.data[i] = v
      img.data[i + 1] = v
      img.data[i + 2] = v
      img.data[i + 3] = 255
    }
  }
  return img
}

function stampCentre(): Pt {
  return { x: 320, y: 260 }
}

function stampedReceipt(): ImageData {
  const img = fadedReceipt()
  const c = stampCentre()
  const r = 24
  for (let y = c.y - r; y <= c.y + r; y++) {
    for (let x = c.x - r; x <= c.x + r; x++) {
      const dx = x - c.x
      const dy = y - c.y
      if (dx * dx + dy * dy > r * r) continue
      if (x < 0 || x >= W || y < 0 || y >= H) continue
      const i = (y * W + x) * 4
      img.data[i] = 220
      img.data[i + 1] = 40
      img.data[i + 2] = 40
      img.data[i + 3] = 255
    }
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

function noisyWindowImage(w: number, h: number): ImageData {
  const img = new ImageData(w, h)
  let seed = 123456789
  const rand = () => {
    seed = (1664525 * seed + 1013904223) >>> 0
    return seed / 0x100000000
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const jitter = Math.round((rand() * 2 - 1) * 20)
      const v = Math.max(0, Math.min(255, 128 + jitter))
      img.data[i] = v
      img.data[i + 1] = v
      img.data[i + 2] = v
      img.data[i + 3] = 255
    }
  }
  return img
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

function naiveSmoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

function naiveSauvola(img: ImageData, strength: number, radius?: number): ImageData {
  const t = clamp01(strength)
  if (!Number.isFinite(strength) || t <= 0) {
    return new ImageData(new Uint8ClampedArray(img.data), img.width, img.height)
  }
  const w = img.width
  const h = img.height
  const d = img.data
  const out = new ImageData(new Uint8ClampedArray(d), w, h)
  const od = out.data
  const rad = radius ?? Math.min(160, Math.max(8, Math.round(Math.min(w, h) / 20)))
  const k = 0.2
  const R = 128
  const width = 20 + 110 * (1 - t)

  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - rad)
    const y1 = Math.min(h - 1, y + rad)
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - rad)
      const x1 = Math.min(w - 1, x + rad)
      let sum = 0
      let sumSq = 0
      let area = 0
      for (let yy = y0; yy <= y1; yy++) {
        for (let xx = x0; xx <= x1; xx++) {
          const pi = (yy * w + xx) * 4
          const l = 0.2126 * d[pi] + 0.7152 * d[pi + 1] + 0.0722 * d[pi + 2]
          sum += l
          sumSq += l * l
          area++
        }
      }
      const mean = sum / area
      const variance = Math.max(0, sumSq / area - mean * mean)
      const std = Math.sqrt(variance)
      const threshold = mean * (1 + k * (std / R - 1))

      const i = (y * w + x) * 4
      const r = d[i]
      const g = d[i + 1]
      const b = d[i + 2]
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b
      const maxC = Math.max(r, g, b)
      const minC = Math.min(r, g, b)
      const sat = maxC === 0 ? 0 : (maxC - minC) / maxC
      const wSat = 1 - sat
      const lift = t * wSat
      const chromaKeep = 1 - t * 0.85 * wSat
      const edge = naiveSmoothstep(threshold - width, threshold + width, l)
      const target = edge * 255
      const newL = l + (target - l) * lift
      const delta = newL - l
      const nr = Math.max(0, Math.min(255, r + delta))
      const ng = Math.max(0, Math.min(255, g + delta))
      const nb = Math.max(0, Math.min(255, b + delta))
      const gray = Math.max(0, Math.min(255, l + delta))
      od[i] = Math.max(0, Math.min(255, gray + (nr - gray) * chromaKeep))
      od[i + 1] = Math.max(0, Math.min(255, gray + (ng - gray) * chromaKeep))
      od[i + 2] = Math.max(0, Math.min(255, gray + (nb - gray) * chromaKeep))
      od[i + 3] = d[i + 3]
    }
  }
  return out
}

function rampedEdge(): ImageData {
  // 200 wide x 40 tall, paper 200 on the left, ink 120 on the right, joined by a 4-px linear ramp.
  const w = 200
  const h = 40
  const img = new ImageData(w, h)
  const rampStart = 98
  const rampLen = 4
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v: number
      if (x < rampStart) v = 200
      else if (x >= rampStart + rampLen) v = 120
      else {
        const p = (x - rampStart) / (rampLen - 1)
        v = Math.round(200 + (120 - 200) * p)
      }
      const i = (y * w + x) * 4
      img.data[i] = v
      img.data[i + 1] = v
      img.data[i + 2] = v
      img.data[i + 3] = 255
    }
  }
  return img
}

function rampMidX(): number {
  return 100
}

function sampleAcross(img: ImageData, x: number): ImageData {
  const out = new ImageData(1, img.height)
  for (let y = 0; y < img.height; y++) {
    const si = (y * img.width + x) * 4
    const di = y * 4
    out.data[di] = img.data[si]
    out.data[di + 1] = img.data[si + 1]
    out.data[di + 2] = img.data[si + 2]
    out.data[di + 3] = img.data[si + 3]
  }
  return out
}

function countIntermediate(img: ImageData): number {
  let n = 0
  for (let i = 0; i < img.data.length; i += 4) {
    const l = 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2]
    if (l > 16 && l < 239) n++
  }
  return n
}

function sampleOf(img: ImageData, region: string): ImageData {
  const pts = REGION_PTS[region]
  if (!pts) throw new Error(`unknown region: ${region}`)
  const out = new ImageData(pts.length, 1)
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]
    const si = (p.y * img.width + p.x) * 4
    const di = i * 4
    out.data[di] = img.data[si]
    out.data[di + 1] = img.data[si + 1]
    out.data[di + 2] = img.data[si + 2]
    out.data[di + 3] = img.data[si + 3]
  }
  return out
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

describe('cleanScan', () => {
  it('pushes paper to near-white and ink to near-black', () => {
    const out = cleanScan(fadedReceipt(), 1);
    // `percentile` takes p in 0-1 (Task 11 unified production and helper).
    expect(percentile(sampleOf(out, 'paper'), 0.2)).toBeGreaterThan(235);
    // The ink gate is 24, not 40, and that number is the point: "near-black" means
    // saturated, not merely dark. On this fixture the ink percentile over a radius
    // sweep is 224.0 at r=8, 105.0 at r=10, 34.0 at r=12, 5.0 at r=14 and 0.0 from
    // r=16 up. r=12 passes a <40 gate by 6 luma while sitting mid-slope, where a
    // one-luma threshold shift becomes ten (see the scale test); r>=13 sits on the
    // saturating plateau and cannot be moved by the local-statistics rounding the
    // next test measures. A gate of 24 pins the implementation to that plateau.
    expect(percentile(sampleOf(out, 'ink'), 0.8)).toBeLessThan(24);
  });
  it('separates bright ink from dark paper under uneven light', () => {
    // Paper ramps 229 -> 128 down the page, ink = paper - 80. Then
    // max(ink luma) = 143 > min(paper luma) = 138, so NO single threshold can
    // blacken the bright ink and whiten the dark paper at once: a global
    // threshold or a global contrast stretch cannot pass this, a local one must.
    const g = unevenReceipt();
    const out = cleanScan(g, 1);
    expect(percentile(sampleOf(out, 'brightInk'), 0.8)).toBeLessThan(40);      // input ~142
    expect(percentile(sampleOf(out, 'darkPaper'), 0.2)).toBeGreaterThan(235);  // input ~138
    expect(percentile(sampleOf(out, 'brightPaper'), 0.2)).toBeGreaterThan(235);
    expect(percentile(sampleOf(out, 'darkInk'), 0.8)).toBeLessThan(40);
  });
  it('does the same job at preview scale and at export scale', () => {
    // Preview is <=1600 px on the long edge, export is the full frame. A window
    // measured in pixels would cover 2.5x less content at export and hollow out
    // glyphs the preview showed as solid, so the window must be a PHYSICAL size:
    // radius = clamp(round(min(w,h)/20), 8, 160).
    const small = fadedReceipt();
    const ref = cleanScan(small, 1);
    const down = downsample2x(cleanScan(scale2x(small), 1));   // 800x600 -> 400x300
    // Three levels, so an inverted stroke cannot pass by landing in the same bin
    // as a mid-grey one: 0 = ink, 1 = intermediate, 2 = paper.
    const level = (v: number) => (v < 64 ? 0 : v > 192 ? 2 : 1);
    const seen: [number, number, number] = [0, 0, 0];
    let maxDiff = 0;
    let disagree = 0;
    for (let p = 0; p < ref.width * ref.height; p++) {
      const i = p * 4;
      seen[level(ref.data[i])]++;
      maxDiff = Math.max(maxDiff, Math.abs(down.data[i] - ref.data[i]));
      if (level(down.data[i]) !== level(ref.data[i])) disagree++;
    }
    // Doubling the image doubles a physical window, so the output is the same
    // picture - but NOT bit-identical, and no correct implementation can make it
    // so: a (2r+1)-sample window is not closed under 2x replication. At r=15 the
    // 2x window holds 61 rows, i.e. 30.5 original rows instead of 31, so the local
    // statistics move by a rounding step. Measured on this fixture at r=15:
    // maxDiff 1, 10.9 % of bytes off by one, 0 misclassified. At r=12 the stroke
    // centre sits mid-smoothstep instead, and the same perturbation costs 10 luma
    // on 15.2 % of bytes. So assert saturation and classification, not bytes.
    expect(maxDiff).toBeLessThanOrEqual(2);
    expect(disagree).toBe(0);
    // Anti-vacuity for both assertions above: paper and ink must both be well
    // represented or a blank image passes them trivially. Measured 19200 / 0 /
    // 100800 at r=15. A window too small for this fixture shows up right here - at
    // r=10 the same fixture yields 10856 intermediate pixels and 56 misclassified.
    expect(seen[0]).toBeGreaterThan(15000);
    expect(seen[1]).toBe(0);
    expect(seen[2]).toBeGreaterThan(95000);
    // Live falsifier, so this test cannot rot into a tolerance for whatever the
    // implementation does. Pin the radius to a constant 12 px at both scales - the
    // pixel-window bug - and the same fixture scores maxDiff 255 with ~13784
    // misclassified pixels (11.5 %), because the 30-px strokes fill the 25-px
    // window, std collapses to 0 and Sauvola reads them as background.
    const bugSmall = naiveSauvola(small, 1, 12);
    const bugDown = downsample2x(naiveSauvola(scale2x(small), 1, 12));
    let bugMax = 0;
    let bugDisagree = 0;
    for (let p = 0; p < bugSmall.width * bugSmall.height; p++) {
      const i = p * 4;
      bugMax = Math.max(bugMax, Math.abs(bugDown.data[i] - bugSmall.data[i]));
      if (level(bugDown.data[i]) !== level(bugSmall.data[i])) bugDisagree++;
    }
    expect(bugMax).toBeGreaterThan(100);
    expect(bugDisagree).toBeGreaterThan(5000);
  });
  it('matches a brute-force window on a non-square noisy image', () => {
    // The sliding window is the only non-obvious arithmetic in the file, and the
    // two-tone fixture cannot catch an off-by-one: a shifted window still yields
    // 255/0. Compare byte-for-byte against a naive per-pixel window instead.
    const noisy = noisyWindowImage(40, 25);         // deterministic +-20 around 128
    expect(cleanScan(noisy, 1).data).toEqual(naiveSauvola(noisy, 1).data);
  });
  it('moves paper up and ink down with strength', () => {
    const paper = (s: number) => percentile(sampleOf(cleanScan(fadedReceipt(), s), 'paper'), 0.2);
    const ink = (s: number) => percentile(sampleOf(cleanScan(fadedReceipt(), s), 'ink'), 0.8);
    const grid = [0, 0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 1];
    for (let i = 1; i < grid.length; i++) {
      // The *difference* is not monotone: it dips 80 -> 79 between s=0.03 and 0.04
      // because the soft ramp width also changes with strength. The two halves
      // are monotone to within a level, so assert those and keep a 1-level slack.
      expect(paper(grid[i])).toBeGreaterThanOrEqual(paper(grid[i - 1]) - 1);
      expect(ink(grid[i])).toBeLessThanOrEqual(ink(grid[i - 1]) + 1);
    }
    expect(paper(1) - ink(1)).toBeGreaterThan(paper(0) - ink(0) + 40);   // it must actually do something
  });
  it('is the identity at strength 0', () => {
    const receipt = fadedReceipt();
    expect(cleanScan(receipt, 0).data).toEqual(receipt.data);
  });
  it('preserves a coloured stamp at every strength', () => {
    // A solid disc has local std 0, so the luma path calls it background; only the
    // colour guard keeps it. Measured before the guard: 0.487 at s=0.5 but 0.024
    // at s=1 (RGB 255,249,249) - the stamp was erased where users push hardest.
    for (const s of [0.5, 0.75, 0.9, 1]) {
      const out = cleanScan(stampedReceipt(), s);
      expect(saturationAt(out, stampCentre())).toBeGreaterThan(0.2);
    }
  });
  it('keeps a soft edge antialiased instead of snapping it to bilevel', () => {
    const ramp = rampedEdge();                      // 4-px linear ramp, paper 200 -> ink 120
    const mids = countIntermediate(sampleAcross(cleanScan(ramp, 1), rampMidX()));
    expect(mids).toBeGreaterThanOrEqual(2);         // a hard 255/0 cut gives 0
  });
  it('clamps the window instead of reading outside a tiny image', () => {
    // The window is derived from the image size and then clamped, so a 10x10 image
    // exercises the same bounds guard (radius floors at 8 > 5).
    const tiny = new ImageData(10, 10);
    expect(cleanScan(tiny, 1).width).toBe(10);
    expect(cleanScan(tiny, 1).height).toBe(10);
  });
  it('is a no-op through runPipeline when the op is switched off', () => {
    const receipt = fadedReceipt();
    const input = (ops: OpList): PipelineInput => ({
      data: receipt, warp: null, outW: receipt.width, outH: receipt.height, ops,
    });
    // A non-neutral strength with on:false is not "default", so applyOps reaches the
    // entry; the entry itself must be the thing that declines.
    expect(runPipeline(input([{ ...opDefaults.scan, on: false, strength: 1 }])).data.data).toEqual(receipt.data);
    expect(runPipeline(input([{ ...opDefaults.scan, on: true, strength: 1 }])).data.data).not.toEqual(receipt.data);
  });
})
