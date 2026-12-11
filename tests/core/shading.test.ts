import { describe, expect, it } from 'vitest'
import { flattenIllumination } from '../../src/core/tone/shading'
import { percentile as prodPercentile, stdLuma as prodStdLuma } from '../../src/core/stats'
import { runPipeline } from '../../src/core/pipeline'
import type { PipelineInput } from '../../src/core/types'
import {
  applyGradient,
  baseDocument,
  meanLuma,
  minLuma,
  paperUnevenness,
  percentile as helperPercentile,
  stdLuma as helperStdLuma,
} from '../helpers'

describe('flattenIllumination', () => {
  it('removes a smooth lighting gradient', () => {
    const lit = applyGradient(baseDocument(), 1.0, 0.45)   // bright top-left -> dark bottom-right
    const out = flattenIllumination(lit, 1)
    // Paper pixels only: ink is *supposed* to keep its own variance, and a
    // whole-image std/mean on a document with text never falls below ~0.2.
    expect(paperUnevenness(out)).toBeLessThan(0.03)
  })
  it('keeps mean brightness within 2%', () => {
    const lit = applyGradient(baseDocument(), 1.0, 0.45)
    const out = flattenIllumination(lit, 1)
    // Against the *lit* image, not the unlit base: flattening redistributes the
    // existing exposure, it does not re-expose the photo to paper white.
    expect(Math.abs(meanLuma(out) - meanLuma(lit)) / meanLuma(lit)).toBeLessThan(0.02)
  })
  it('is the identity at strength 0', () => {
    const lit = applyGradient(baseDocument(), 1.0, 0.45)
    expect(flattenIllumination(lit, 0).data).toEqual(lit.data)
  })
  it('does not invert dark ink', () => {
    const out = flattenIllumination(applyGradient(baseDocument(), 1.0, 0.45), 1)
    expect(minLuma(out)).toBeLessThan(60)   // text still dark
  })
  it('pins the stats oracle it is graded against', () => {
    const flat = new ImageData(16, 16)       // every pixel (0,0,0,255)
    for (let i = 3; i < flat.data.length; i += 4) flat.data[i] = 255
    // independent oracle (helper)
    expect(helperStdLuma(flat)).toBe(0)
    const ramp = new ImageData(256, 1)
    for (let x = 0; x < 256; x++) {
      ramp.data[x * 4] = ramp.data[x * 4 + 1] = ramp.data[x * 4 + 2] = x
      ramp.data[x * 4 + 3] = 255
    }
    expect(helperPercentile(ramp, 0)).toBe(0)
    expect(helperPercentile(ramp, 1)).toBe(255)
    // production oracle must agree with helper on the same 0-1 scale
    expect(prodStdLuma(flat)).toBe(0)
    expect(prodPercentile(ramp, 0)).toBe(0)
    expect(prodPercentile(ramp, 1)).toBe(255)
    expect(prodPercentile(ramp, 0.5)).toBe(helperPercentile(ramp, 0.5))
  })

  it('is reachable through runPipeline when flatten is on', () => {
    const lit = applyGradient(baseDocument(), 1.0, 0.45)
    const input: PipelineInput = {
      data: lit,
      warp: null,
      outW: lit.width,
      outH: lit.height,
      ops: [{ op: 'flatten', on: true, strength: 1 }],
    }
    const out = runPipeline(input).data
    expect(paperUnevenness(out)).toBeLessThan(0.03)
    expect(out.data).not.toEqual(lit.data)
  })

  it('does not black out a 1x10 (tall skinny) source', () => {
    const img = new ImageData(1, 10)
    for (let i = 0; i < img.data.length; i += 4) {
      img.data[i] = 180; img.data[i + 1] = 180; img.data[i + 2] = 180; img.data[i + 3] = 255
    }
    const out = flattenIllumination(img, 1)
    expect(out.width).toBe(1)
    expect(out.height).toBe(10)
    for (let i = 0; i < out.data.length; i += 4) {
      expect(out.data[i + 3]).toBe(255)
      expect(Number.isFinite(out.data[i])).toBe(true)
      expect(out.data[i]).toBeGreaterThan(0)
    }
  })

  it('does not black out a 10x1 (wide skinny) source', () => {
    const img = new ImageData(10, 1)
    for (let i = 0; i < img.data.length; i += 4) {
      img.data[i] = 180; img.data[i + 1] = 180; img.data[i + 2] = 180; img.data[i + 3] = 255
    }
    const out = flattenIllumination(img, 1)
    expect(out.width).toBe(10)
    expect(out.height).toBe(1)
    for (let i = 0; i < out.data.length; i += 4) {
      expect(out.data[i + 3]).toBe(255)
      expect(Number.isFinite(out.data[i])).toBe(true)
      expect(out.data[i]).toBeGreaterThan(0)
    }
  })

  it('treats NaN strength as identity (copy)', () => {
    const lit = applyGradient(baseDocument(), 1.0, 0.45)
    const out = flattenIllumination(lit, Number.NaN)
    expect(out.data).toEqual(lit.data)
    expect(out).not.toBe(lit)
  })

  it('is a no-op through runPipeline when flatten.on is false (even if not default)', () => {
    const lit = applyGradient(baseDocument(), 1.0, 0.45)
    const out = runPipeline({ data: lit, warp: null, outW: lit.width, outH: lit.height, ops: [{ op: 'flatten', on: false, strength: 0.7 }] }).data
    expect(out.data).toEqual(lit.data)
  })

  it('closing filter prevents ink-driven halo (dense ink block)', () => {
    // build lit doc then stamp a dense 80x80 dark-ink block (~92% ink)
    // so a 15-field-px window is mostly ink there.
    const lit = applyGradient(baseDocument(), 1.0, 0.45)
    const w = lit.width
    let seed = 0xBADC0DE >>> 0
    const rand = () => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed >>>= 0; seed ^= seed << 5; seed >>>= 0; return (seed >>> 0) / 0x100000000 }
    const bx0 = 160, by0 = 110, bw = 80, bh = 80
    // record which pixels in block were paper before stamping
    const paperInBlock: number[] = []
    for (let y = by0; y < by0 + bh; y++) {
      for (let x = bx0; x < bx0 + bw; x++) {
        const i = (y * w + x) * 4
        const wasPaper = (0.2126 * lit.data[i] + 0.7152 * lit.data[i + 1] + 0.0722 * lit.data[i + 2]) > 120
        if (rand() < 0.92) { // dense ink
          lit.data[i] = 25; lit.data[i + 1] = 25; lit.data[i + 2] = 25
        } else if (wasPaper) {
          paperInBlock.push(i)
        }
      }
    }
    const out = flattenIllumination(lit, 1)
    // paper pixels inside the block should not be blown out by an ink-depressed field
    let maxPaperInBlock = 0
    for (const i of paperInBlock) {
      const l = 0.2126 * out.data[i] + 0.7152 * out.data[i + 1] + 0.0722 * out.data[i + 2]
      if (l > maxPaperInBlock) maxPaperInBlock = l
    }
    // overall paper mean (>=75th pct) for reference
    const all: number[] = []
    for (let i = 0; i < out.data.length; i += 4) all.push(0.2126*out.data[i]+0.7152*out.data[i+1]+0.0722*out.data[i+2])
    all.sort((a,b)=>a-b)
    const p75 = all[Math.floor(0.75*(all.length-1))]
    let sum=0,n=0; for(const v of all){ if(v>=p75){sum+=v;n++;} }
    const paperMean = sum/n
    // Without closing filter the estimated B inside the dense ink block collapses,
    // so remaining paper pixels there are over-brightened toward clipping.
    expect(maxPaperInBlock - paperMean).toBeLessThan(12)
    // also ensure we actually measured some paper pixels in the block
    expect(paperInBlock.length).toBeGreaterThan(20)
  })
})
