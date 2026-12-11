import { describe, expect, it } from 'vitest'
import { buildLut, applyTone } from '../../src/core/tone/tone'
import { buildRawLut, enforceMonotonic } from '../../src/core/tone/curves'
import { opDefaults } from '../../src/core/types'
import type { OpList, PipelineInput } from '../../src/core/types'
import { runPipeline } from '../../src/core/pipeline'
import {
  baseDocument,
  blownHighlights,
  countAt255,
  maxLuma,
  meanLuma,
  multiplyChannels,
  neutralTone,
} from '../helpers'

describe('tone', () => {
  it('maps black and white points exactly', () => {
    const lut = buildLut({ black: 20, white: 240, exposure: 0, highlights: 0, shadows: 0 })
    expect(lut[20]).toBe(0)
    expect(lut[240]).toBe(255)
    expect(buildLut(neutralTone())).toEqual(Uint8Array.from({ length: 256 }, (_, i) => i))
  })

  it('compresses clipped highlights instead of clipping harder', () => {
    const blown = blownHighlights()
    expect(countAt255(blown)).toBeGreaterThan(1000) // the fixture really is clipped
    const out = applyTone(blown, { ...neutralTone(), highlights: 1 })
    // Ceiling is LINEAR 0.98, which gamma-encodes to code ~253, not the 250 a
    // code-space reading would give. Pin the range so a 250 ceiling fails.
    expect(countAt255(out)).toBe(0)
    expect(maxLuma(out)).toBeGreaterThanOrEqual(252)
    expect(maxLuma(out)).toBeLessThanOrEqual(254)
  })

  it('lifts shadows without moving the white point', () => {
    // Split in two, because a dark fixture's max sits inside the shadow zone and
    // is *meant* to move; only a lit fixture can show the white point is untouched.
    const dark = multiplyChannels(baseDocument(), [0.4, 0.4, 0.4])
    const lifted = applyTone(dark, { ...neutralTone(), shadows: 1 })
    expect(meanLuma(lifted)).toBeGreaterThan(meanLuma(dark))
    expect(maxLuma(lifted)).toBeGreaterThanOrEqual(maxLuma(dark) - 1) // no inversion

    const lit = baseDocument() // max luma ~230, linear ~0.80
    const shadowed = applyTone(lit, { ...neutralTone(), shadows: 1 })
    expect(Math.abs(maxLuma(shadowed) - maxLuma(lit))).toBeLessThanOrEqual(1)
  })

  it('is monotonic: no brightness inversions (raw curve)', () => {
    // Documented domains: black/white 0..255, exposure [-4,4], highlights [0,1], shadows [-1,1].
    // The formula is monotonic across the in-range domain (exhaustive grid search found 0 inversions);
    // the cumulative-max pass is a defensive invariant against out-of-domain/rounding edge cases.
    const cases: Array<{ black: number; white: number; exposure: number; highlights: number; shadows: number }> = [
      { black: 12, white: 233, exposure: 0.3, highlights: 0.7, shadows: -0.4 },
      { black: 0, white: 255, exposure: 0, highlights: 1, shadows: -1.5 }, // out-of-domain: sanitize clamps shadows to -1
      { black: 0, white: 255, exposure: 0, highlights: 1, shadows: -1 },
      { black: 0, white: 255, exposure: 4, highlights: 1, shadows: -1 },
      { black: 0, white: 255, exposure: -4, highlights: 0, shadows: 1 },
      { black: 50, white: 200, exposure: 2, highlights: 1, shadows: 1 },
      { black: 0, white: 10, exposure: 2, highlights: 1, shadows: -1 },
    ]
    for (const p of cases) {
      const lut = buildRawLut(p)
      for (let i = 1; i < 256; i++) expect(lut[i]).toBeGreaterThanOrEqual(lut[i - 1])
    }
  })

  it('is monotonic across the whole in-domain parameter grid (raw curve)', () => {
    const blacks = [0, 20, 120, 254]
    const whites = [130, 240, 255]
    const exposures = [-2, 0, 2]
    const highlightVals = [0, 0.5, 1]
    const shadowVals = [-1, 0, 1]
    let nonIdentity = 0
    for (const black of blacks)
      for (const white of whites)
        for (const exposure of exposures)
          for (const highlights of highlightVals)
            for (const shadows of shadowVals) {
              const lut = buildRawLut({ black, white, exposure, highlights, shadows })
              for (let i = 1; i < 256; i++) {
                expect(
                  lut[i],
                  `lut inversion at ${i} for ${JSON.stringify({ black, white, exposure, highlights, shadows })}`,
                ).toBeGreaterThanOrEqual(lut[i - 1])
              }
              if (lut.some((v, i) => v !== i)) nonIdentity++
            }
    expect(nonIdentity).toBeGreaterThan(100) // the grid really exercises the curve
  })

  it('routes buildLut through the monotonicity pass', () => {
    const params = { black: 20, white: 240, exposure: 0.5, highlights: 1, shadows: -0.5 }
    const raw = buildRawLut(params)
    const rawCopy = new Uint8Array(raw)
    const enforced = enforceMonotonic(raw)
    expect(Array.from(buildLut(params))).toEqual(Array.from(enforced))
    // enforceMonotonic returns a new Uint8Array and does not mutate input
    expect(enforced).not.toBe(raw)
    expect(Array.from(raw)).toEqual(Array.from(rawCopy))
  })

  it('pins exact LUT entries for a representative parameter set (independent oracle)', () => {
    // Expected values from an independent reimplementation of the 6-stage formula
    // (decode gamma2.2 -> black/white remap -> exposure -> highlight knee K=0.75/ceiling=0.98
    //  -> shadow lift S=0.35 -> gamma encode -> round/clamp -> cummax), NOT from curves.ts.
    // Params: {black:20, white:240, exposure:0, highlights:1, shadows:0}
    const lut = buildLut({ black: 20, white: 240, exposure: 0, highlights: 1, shadows: 0 })
    const expected: Record<number, number> = {
      0: 0,
      20: 0,
      128: 135,
      240: 253,
      254: 253,
      255: 253,
    }
    for (const [idx, val] of Object.entries(expected)) {
      expect(lut[Number(idx)], `lut[${idx}]`).toBe(val)
    }
  })

  it('never writes a non-finite LUT and survives inverted/out-of-domain points', () => {
    const base = baseDocument()
    const nan = applyTone(base, { black: NaN, white: NaN, exposure: NaN, highlights: NaN, shadows: NaN })
    expect(nan.data).toEqual(base.data)
    expect(nan.data).not.toBe(base.data) // copy, not alias

    // inverted points
    const inverted = buildLut({ black: 200, white: 100, exposure: 0, highlights: 0, shadows: 0 })
    expect(Math.min(...inverted)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...inverted)).toBeLessThanOrEqual(255)
    for (let i = 1; i < 256; i++) expect(inverted[i]).toBeGreaterThanOrEqual(inverted[i - 1])

    // out-of-domain (negative / >255) must be clamped to 8-bit, not produce NaN->0 black frame
    const outOfDomain = buildLut({ black: -50, white: 300, exposure: 0, highlights: 0, shadows: 0 })
    expect(Array.from(outOfDomain)).toEqual(Array.from({ length: 256 }, (_, i) => i))
    const out2 = buildLut({ black: -1, white: 256, exposure: 0, highlights: 0, shadows: 0 })
    expect(Array.from(out2)).toEqual(Array.from({ length: 256 }, (_, i) => i))
    const img = applyTone(base, { black: -50, white: 300, exposure: 0, highlights: 0, shadows: 0 })
    expect(img.data).toEqual(base.data)
  })

  it('is skipped by runPipeline at the default tone, and applied otherwise', () => {
    const base = baseDocument()
    const input = (ops: OpList): PipelineInput => ({
      data: base,
      warp: null,
      outW: base.width,
      outH: base.height,
      ops,
    })
    expect(runPipeline(input([opDefaults.tone])).data.data).toEqual(base.data)
    const warmed = runPipeline(input([{ ...opDefaults.tone, exposure: 0.3 }])).data
    expect(warmed.data).not.toEqual(base.data)
  })
})
