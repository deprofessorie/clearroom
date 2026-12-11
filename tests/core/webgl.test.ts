import { describe, expect, it } from 'vitest'
import { renderWebGL } from '../../src/core/render/webgl'
import { warpImage } from '../../src/core/render/resample'
import { samplerFor } from '../../src/core/geometry/warp'
import type { Quad } from '../../src/core/types'

function makePattern(w: number, h: number): ImageData {
  const img = new ImageData(w, h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const r = 128 + Math.round(90 * Math.sin(x / 13) + 40 * Math.cos(y / 17))
      const g = 128 + Math.round(70 * Math.sin((x + y) / 11) + 30 * Math.cos(x / 19))
      const b = 128 + Math.round(60 * Math.sin(y / 9) + 50 * Math.cos((x - y) / 23))
      img.data[i] = r
      img.data[i + 1] = g
      img.data[i + 2] = b
      img.data[i + 3] = 255
    }
  }
  return img
}

// Mean absolute difference over all channels (RGBA). Alpha is 255 for both CPU
// and GPU paths so it contributes 0 but is included to catch accidental alpha drift.
function meanAbsDiff(a: ImageData, b: ImageData): number {
  if (a.data.length !== b.data.length) throw new Error('size mismatch')
  let sum = 0
  for (let i = 0; i < a.data.length; i++) sum += Math.abs(a.data[i] - b.data[i])
  return sum / a.data.length
}

const quad: Quad = [
  { x: 24, y: 18 },
  { x: 298, y: 26 },
  { x: 306, y: 224 },
  { x: 16, y: 214 },
]
const sample = samplerFor({ kind: 'corners', quad }).sample

describe('renderWebGL', () => {
  it('matches the CPU preview perceptually, but is not required to match bit for bit', ({ skip }) => {
    const probe = document.createElement('canvas')
    const probeGl = probe.getContext('webgl') ?? probe.getContext('webgl2')
    if (!probeGl) {
      skip('no WebGL context in this browser')
      return
    }

    const src = makePattern(320, 240)
    const gpu = renderWebGL(src, sample, 800, 600)
    // A context-existing machine whose render falls back must fail loudly
    // (this catches shader/link regressions that would otherwise hide behind CPU fallback).
    expect(gpu.warnings.map((w) => w.code)).not.toContain('noWebGL')

    const cpu = warpImage(src, 800, 600, sample)
    const d = meanAbsDiff(gpu.data, cpu)
    console.log('[webgl] meanAbsDiff', d)
    expect(d).toBeLessThan(2.5)
  })

  it('falls back to the CPU renderer when no context is available', () => {
    const src = makePattern(64, 48)
    const fullQuad: Quad = [
      { x: 0, y: 0 },
      { x: 64, y: 0 },
      { x: 64, y: 48 },
      { x: 0, y: 48 },
    ]
    const sm = samplerFor({ kind: 'corners', quad: fullQuad }).sample
    const out = renderWebGL(src, sm, 64, 48, { forceFail: true })
    expect(out.data.data.length).toBe(64 * 48 * 4)
    expect(out.warnings.map((w) => w.code)).toContain('noWebGL')
    const cpu = warpImage(src, 64, 48, sm)
    expect(Array.from(out.data.data)).toEqual(Array.from(cpu.data))
  })
})
