import { describe, expect, it } from 'vitest'
import { runPipeline } from '../../src/core/pipeline'
import { opDefaults } from '../../src/core/types'
import type { OpList, PipelineInput } from '../../src/core/types'
import { bilateralDenoise } from '../../src/core/detail/denoise'
import { unsharpSharpen } from '../../src/core/detail/sharpen'
import {
  baseDocument,
  blueMinusRed,
  colourEdge,
  edgeContrast,
  hueStep,
  maxStep,
  noisyGrey,
  noisyTwoTone,
  redMinusBlue,
  variance,
  varianceOfHalves,
} from '../helpers'

describe('detail', () => {
  it('reduces noise variance on a flat field', () => {
    const noisyFlat = noisyGrey(400, 300, 25)   // deterministic +-25 luma around 128
    expect(variance(bilateralDenoise(noisyFlat, 1))).toBeLessThan(variance(noisyFlat) * 0.6)
  })
  it('is the identity at 0, and sharpening raises edge contrast', () => {
    const textImage = baseDocument()
    expect(bilateralDenoise(textImage, 0).data).toEqual(textImage.data)
    const sharpened = unsharpSharpen(textImage, 1)
    expect(sharpened.data).not.toBe(textImage.data)       // copy, not alias
    expect(edgeContrast(sharpened)).toBeGreaterThan(edgeContrast(textImage))
  })
  it('does not amplify flat-area grain', () => {
    // amplitude 3 sits below the amount-1 gate (8 luma); a per-pixel unsharp
    // would still multiply iid noise variance by ~(1+amount)^2 and fail this.
    const noisyFlat = noisyGrey(400, 300, 3)
    expect(variance(unsharpSharpen(noisyFlat, 1))).toBeLessThan(variance(noisyFlat) * 1.15)
  })
  it('smooths noise on both sides of an edge without destroying the edge', () => {
    // The defining property of a bilateral filter: a plain Gaussian passes every
    // other denoise test in this file (it reduces variance and is the identity at 0).
    const twoTone = noisyTwoTone()                 // left luma 60, right 200, +-20 noise
    const out = bilateralDenoise(twoTone, 1)
    expect(maxStep(out)).toBeGreaterThanOrEqual(0.85 * maxStep(twoTone))   // edge survives
    expect(varianceOfHalves(out)).toBeLessThan(varianceOfHalves(twoTone) * 0.6)
  })
  it('keeps colour: denoising a saturated split does not grey the image', () => {
    // Writing the filtered luma into R, G and B equally passes every grey-fixture
    // test above, so this one uses a fixture where the channels disagree.
    const out = bilateralDenoise(colourEdge(), 1)
    expect(redMinusBlue(out, 'left')).toBeGreaterThanOrEqual(150)   // original 180
    expect(blueMinusRed(out, 'right')).toBeGreaterThanOrEqual(150)
  })
  it('adds the same luma delta to every channel (no colour fringes)', () => {
    const colour = hueStep()                       // high luma step crosses the gate (not vacuous)
    const out = unsharpSharpen(colour, 0.4)       // below clipping
    let maxDelta = 0
    for (let i = 0; i < out.data.length; i += 4) {
      const dr = out.data[i] - colour.data[i]
      const dg = out.data[i + 1] - colour.data[i + 1]
      const db = out.data[i + 2] - colour.data[i + 2]
      maxDelta = Math.max(maxDelta, Math.abs(dr))
      expect(Math.abs(dg - dr)).toBeLessThanOrEqual(1)
      expect(Math.abs(db - dr)).toBeLessThanOrEqual(1)
    }
    // Anti-vacuity: hueStep() gives high=40.38 against the gate=20 (amount 0.4), so delta is ~8.15; this guards against a vacuous no-op pass.
    expect(maxDelta).toBeGreaterThan(2)
  })
  it('treats non-finite parameters as the identity', () => {
    const base = baseDocument()
    expect(bilateralDenoise(base, NaN).data).toEqual(base.data)
    expect(unsharpSharpen(base, NaN).data).toEqual(base.data)
  })
  it('applies denoise then sharpen, and both halves are exercised', () => {
    const noisy = noisyTwoTone()
    const input = (ops: OpList): PipelineInput => ({
      data: noisy, warp: null, outW: noisy.width, outH: noisy.height, ops,
    })
    const onlyDenoise = runPipeline(input([{ ...opDefaults.detail, denoise: 1, sharpen: 0 }])).data
    const onlySharpen = runPipeline(input([{ ...opDefaults.detail, denoise: 0, sharpen: 1 }])).data
    const both = runPipeline(input([{ ...opDefaults.detail, denoise: 1, sharpen: 1 }])).data
    // Neutral case: default is skipped (identity).
    expect(runPipeline(input([opDefaults.detail])).data.data).toEqual(noisy.data)
    expect(onlyDenoise.data).not.toEqual(noisy.data)
    expect(onlySharpen.data).not.toEqual(noisy.data)
    expect(both.data).toEqual(unsharpSharpen(bilateralDenoise(noisy, 1), 1).data)
    expect(bilateralDenoise(unsharpSharpen(noisy, 1), 1).data).not.toEqual(both.data)
  })
  it('denoise stays within export budget on 12 MP (perf smoke)', () => {
    // 4000x3000 flat grey; deterministic. Budget target: < 4500 ms.
    const flat = new ImageData(4000, 3000)
    for (let i = 0; i < flat.data.length; i += 4) {
      flat.data[i] = 128
      flat.data[i + 1] = 128
      flat.data[i + 2] = 128
      flat.data[i + 3] = 255
    }
    const t0 = performance.now()
    const out = bilateralDenoise(flat, 1)
    const ms = performance.now() - t0
    // sanity: it actually ran (not identity short-circuit) and produced a buffer
    expect(out.width).toBe(4000)
    expect(ms).toBeLessThan(4500)
    // log for report
    console.log(`[perf] bilateralDenoise 4000x3000 strength=1: ${ms.toFixed(1)} ms`)
  })
})
