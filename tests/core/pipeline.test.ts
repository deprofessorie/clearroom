import { describe, expect, it } from 'vitest'
import { runPipeline, applyOps, type OpTable } from '../../src/core/pipeline'
import { opDefaults } from '../../src/core/types'
import type { Op, PipelineInput, Quad, WarpModel } from '../../src/core/types'
import { mapChannels } from '../helpers'

function patternedSrc(w: number, h: number): ImageData {
  const img = new ImageData(w, h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      // every channel under 128 so *2 and +10 cannot clamp
      img.data[i] = (x * 7 + y * 3) % 100 + 10
      img.data[i + 1] = (x * 5 + y * 11) % 100 + 10
      img.data[i + 2] = (x * 13 + y * 2) % 100 + 10
      img.data[i + 3] = 255
    }
  }
  return img
}

const src = patternedSrc(10, 8)

const flattenOp: Op = { op: 'flatten', on: true, strength: 0.5 }
const toneOp: Op = { op: 'tone', black: 10, white: 245, exposure: 0.1, highlights: 0, shadows: 0 }
const rotateOp: Op = { op: 'rotate', angle: 15 }

const quad: Quad = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 8 },
  { x: 0, y: 8 },
]
const corners: WarpModel = { kind: 'corners', quad }
const flatQuad: Quad = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 20, y: 0 },
  { x: 5, y: 0 },
]

const base: PipelineInput = {
  data: src,
  warp: null,
  outW: 40,
  outH: 24,
  ops: [],
}

// two fake implementations for two *table* ops, chosen because they do NOT
// commute: flattening (*2) then toning (+10) is not toning then flattening.
// `rotate` is deliberately NOT one of them — it is folded into the warp-stage
// sampler, not applied through the table, so it never reaches `applyOps`.
const flattenFake = (s: ImageData) => mapChannels(s, (v) => v * 2)
const toneFake = (s: ImageData) => mapChannels(s, (v) => v + 10)
const table: OpTable = { flatten: flattenFake, tone: toneFake }

describe('pipeline', () => {
  it('applies ops in the documented order regardless of array order', () => {
    const a = applyOps(src, [toneOp, flattenOp], table)
    const b = applyOps(src, [flattenOp, toneOp], table)
    expect(a.data).toEqual(b.data) // array order is irrelevant
    expect(a.data).toEqual(toneFake(flattenFake(src)).data) // flatten really runs first
    expect(a.data).not.toEqual(flattenFake(toneFake(src)).data)
  })
  it('is deterministic', () => {
    expect(runPipeline(base).data.data).toEqual(runPipeline(base).data.data)
  })
  it('warps only when a model is present', () => {
    const noWarp = runPipeline({ ...base, warp: null })
    expect(noWarp.data.width).toBe(base.data.width) // null warp -> passthrough at source size
    expect(noWarp.data).not.toBe(base.data) // never alias the caller's buffer
    expect(runPipeline({ ...base, warp: corners }).data.width).toBe(base.outW) // model -> computed output size
  })
  it('surfaces the degenerate-quad warning but still returns pixels', () => {
    const r = runPipeline({ ...base, warp: { kind: 'corners', quad: flatQuad } })
    expect(r.warnings.map((w) => w.code)).toContain('degenerateQuad')
    expect(r.data.width).toBeGreaterThan(0)
  })
  it('rotates the sampler, so the output size never changes', () => {
    // rotateOp carries a NON-ZERO angle (15 deg); at 0 deg this would equal plain
    const plain = runPipeline({ ...base, ops: [{ op: 'rotate', angle: 0 }] })
    const turned = runPipeline({ ...base, ops: [rotateOp] })
    expect(turned.data.width).toBe(plain.data.width)
    expect(turned.data.height).toBe(plain.data.height)
    expect(turned.data.data).not.toEqual(plain.data.data)
  })
  it('skips ops that deep-equal their defaults (applyOps)', () => {
    let calls = 0
    const spike = (s: ImageData) => {
      calls++
      return mapChannels(s, (v) => v + 1)
    }
    applyOps(src, [opDefaults.flatten as Op], { flatten: spike })
    expect(calls).toBe(0)
  })

  it('skips an op whose kind has no table entry (skeleton state)', () => {
    const out = applyOps(src, [flattenOp], {})
    expect(out).toBe(src) // documented no-op: returns same ImageData object
    // partial table: executes only what it has
    const partial: OpTable = { tone: toneFake }
    const out2 = applyOps(src, [flattenOp, toneOp], partial)
    expect(out2.data).toEqual(toneFake(src).data) // flatten skipped, tone applied
  })

  it('positive rotation turns the image clockwise on screen (y grows downward)', () => {
    // 8x8 opaque black image with a single bright red pixel at top-left (0,0).
    const img = new ImageData(8, 8)
    for (let i = 0; i < img.data.length; i += 4) {
      img.data[i] = 0
      img.data[i + 1] = 0
      img.data[i + 2] = 0
      img.data[i + 3] = 255
    }
    img.data[0] = 255 // (0,0) R
    img.data[1] = 0
    img.data[2] = 0
    img.data[3] = 255

    const out = runPipeline({ data: img, warp: null, outW: 8, outH: 8, ops: [{ op: 'rotate', angle: 90 }] })
    // A +90deg clockwise image rotation moves source top-left to output top-right.
    const topRight = (0 * 8 + 7) * 4
    const topLeft = (0 * 8 + 0) * 4
    const bottomLeft = (7 * 8 + 0) * 4
    expect([out.data.data[topRight], out.data.data[topRight + 1], out.data.data[topRight + 2], out.data.data[topRight + 3]]).toEqual([255, 0, 0, 255])
    // sanity: original corners that were black remain black
    expect([out.data.data[topLeft], out.data.data[topLeft + 1], out.data.data[topLeft + 2]]).toEqual([0, 0, 0])
    expect([out.data.data[bottomLeft], out.data.data[bottomLeft + 1], out.data.data[bottomLeft + 2]]).toEqual([0, 0, 0])
  })
})
