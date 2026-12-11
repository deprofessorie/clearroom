import { describe, expect, it } from 'vitest'
import { runPipeline } from '../../src/core/pipeline'
import {
  autoWhiteBalance,
  neutralisePaper,
  WB_PRESET_GAINS,
  whiteBalanceFromPoint,
  whiteBalancePreset,
} from '../../src/core/colour/whitebalance'
import {
  baseDocument,
  channelSpreadAt,
  channelSpreadOfPaper,
  countAt255,
  meanDelta,
  meanLuma,
  measureChannelMeans,
  minLuma,
  multiplyChannels,
  spread,
} from '../helpers'

describe('white balance', () => {
  it('neutralises a known cast within 2%', () => {
    const base = baseDocument()
    const cast = multiplyChannels(base, [1.2, 1.0, 0.82])
    const gains = measureChannelMeans(autoWhiteBalance(cast))
    expect(spread(gains)).toBeLessThan(0.02)
  })

  it('is near-identity on an already neutral image', () => {
    const base = baseDocument()
    expect(meanDelta(base, autoWhiteBalance(base))).toBeLessThan(1.5)
  })

  it('makes the tapped pixel neutral', () => {
    const base = baseDocument()
    const cast = multiplyChannels(base, [1.2, 1.0, 0.82])
    const out = whiteBalanceFromPoint(cast, { x: 300, y: 200 })
    expect(channelSpreadAt(out, { x: 300, y: 200 })).toBeLessThan(3)
  })

  it('never clips a channel (guard scales before quantisation)', () => {
    // Red is 240 everywhere, with a single brightest pixel at 250 (no 255). G/B lower.
    // Warm preset red gain is 1.10. Without clip guard: 250*1.10=275 and 240*1.10=264,
    // so every pixel clamps to 255 (count == image area). With guard gains are scaled by
    // 255/275 so the unique brightest pixel lands exactly at 255 and others stay below.
    const base = baseDocument()
    const img = new ImageData(base.width, base.height)
    for (let i = 0; i < base.data.length; i += 4) {
      img.data[i] = 240
      img.data[i + 1] = 192
      img.data[i + 2] = 192
      img.data[i + 3] = 255
    }
    img.data[0] = 250
    img.data[1] = 200
    img.data[2] = 200
    const out = whiteBalancePreset(img, 'warm')
    expect(countAt255(out)).toBeLessThanOrEqual(1)
  })

  it('daylight preset is identity (byte-identical copy)', () => {
    const base = baseDocument()
    const out = whiteBalancePreset(base, 'daylight')
    expect(out.data).toEqual(base.data)
    expect(out).not.toBe(base)
  })

  it('warm preset raises red mean and lowers blue relative to source', () => {
    const base = baseDocument()
    const srcMeans = measureChannelMeans(base)
    const out = whiteBalancePreset(base, 'warm')
    const outMeans = measureChannelMeans(out)
    expect(outMeans[0] / srcMeans[0]).toBeGreaterThan(outMeans[2] / srcMeans[2])
    // explicit direction against source
    expect(outMeans[0]).toBeGreaterThan(srcMeans[0] - 0.5)
    expect(outMeans[2]).toBeLessThan(srcMeans[2] + 0.5)
    expect(WB_PRESET_GAINS.warm).toEqual([1.1, 1.0, 0.88])
  })

  it('neutralises cast paper without touching ink', () => {
    const castPaper = multiplyChannels(baseDocument(), [1.15, 1.0, 0.85])
    const out = neutralisePaper(castPaper, 1)
    expect(channelSpreadOfPaper(out)).toBeLessThan(0.02) // paper channel means within 2%
    expect(minLuma(out)).toBeLessThan(60) // ink stays ink
  })

  it('is the identity at paper strength 0', () => {
    const castPaper = multiplyChannels(baseDocument(), [1.15, 1.0, 0.85])
    const out = neutralisePaper(castPaper, 0)
    expect(out.data).toEqual(castPaper.data)
    expect(out).not.toBe(castPaper)
  })

  it('treats NaN paper strength as identity (copy)', () => {
    const lit = multiplyChannels(baseDocument(), [1.15, 1.0, 0.85])
    const out = neutralisePaper(lit, Number.NaN)
    expect(out.data).toEqual(lit.data)
    expect(out).not.toBe(lit)
  })

  it('whiteBalance is reachable through runPipeline', () => {
    const src = multiplyChannels(baseDocument(), [1.2, 1.0, 0.82])
    const out = runPipeline({
      data: src,
      warp: null,
      outW: src.width,
      outH: src.height,
      ops: [{ op: 'whiteBalance', on: true, mode: 'auto', point: null, preset: null }],
    }).data
    expect(out.data).not.toEqual(src.data)
    const neutral = runPipeline({
      data: src,
      warp: null,
      outW: src.width,
      outH: src.height,
      ops: [{ op: 'whiteBalance', on: false, mode: 'auto', point: null, preset: null }],
    }).data
    expect(neutral.data).toEqual(src.data)
  })

  it('paper is reachable through runPipeline', () => {
    const src = multiplyChannels(baseDocument(), [1.15, 1.0, 0.85])
    const out = runPipeline({
      data: src,
      warp: null,
      outW: src.width,
      outH: src.height,
      ops: [{ op: 'paper', on: true, strength: 1 }],
    }).data
    expect(out.data).not.toEqual(src.data)
    const neutral = runPipeline({
      data: src,
      warp: null,
      outW: src.width,
      outH: src.height,
      ops: [{ op: 'paper', on: false, strength: 1 }],
    }).data
    expect(neutral.data).toEqual(src.data)
  })

  it('point-null whiteBalance is a no-op through runPipeline', () => {
    const src = multiplyChannels(baseDocument(), [1.2, 1.0, 0.82])
    const out = runPipeline({
      data: src,
      warp: null,
      outW: src.width,
      outH: src.height,
      ops: [{ op: 'whiteBalance', on: true, mode: 'point', point: null, preset: null }],
    }).data
    expect(out.data).toEqual(src.data)
  })

  it('is a no-op on a greenless image (no black frame)', () => {
    const img = new ImageData(200, 200)
    for (let i = 0; i < img.data.length; i += 4) {
      img.data[i] = 200
      img.data[i + 1] = 0
      img.data[i + 2] = 0
      img.data[i + 3] = 255
    }
    // a few blue pixels to cover blue channel too
    for (let i = 0; i < 40; i += 4) {
      img.data[i] = 0
      img.data[i + 1] = 0
      img.data[i + 2] = 200
      img.data[i + 3] = 255
    }
    const out = neutralisePaper(img, 1)
    expect(out.data).toEqual(img.data)
    expect(out).not.toBe(img)
    // a mid-tone red pixel is still 200, not blacked out
    const mid = (100 * 200 + 100) * 4
    expect(out.data[mid]).toBe(200)
    expect(out.data[mid + 1]).toBe(0)
    expect(out.data[mid + 2]).toBe(0)
  })

  it('is a no-op on a magenta (greenless) image', () => {
    const img = new ImageData(64, 64)
    for (let i = 0; i < img.data.length; i += 4) {
      img.data[i] = 180
      img.data[i + 1] = 0
      img.data[i + 2] = 180
      img.data[i + 3] = 255
    }
    const out = neutralisePaper(img, 1)
    expect(out.data).toEqual(img.data)
    expect(meanLuma(out)).not.toBe(0)
  })
})
