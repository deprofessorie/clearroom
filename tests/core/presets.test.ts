import { describe, expect, it } from 'vitest'
import { PRESETS, applyPreset } from '../../src/core/presets'
import { opDefaults } from '../../src/core/types'
import type { DocJob, Op, Quad } from '../../src/core/types'

const q: Quad = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 150 },
  { x: 0, y: 150 },
]

const baseJob: DocJob = {
  id: 'job-1',
  file: new File([], 'in.jpg'),
  mode: 'document',
  warp: null,
  ops: [],
  aspect: 'auto',
  snapToPaper: true,
}

describe('presets', () => {
  it('every preset round-trips through JSON unchanged', () => {
    for (const p of Object.values(PRESETS)) {
      expect(JSON.parse(JSON.stringify(p))).toEqual(p)
      // `toEqual` ignores undefined-valued keys, so it cannot catch a preset that
      // serialises to a hole. Compare the serialised text instead.
      for (const op of p.ops) {
        expect(Object.values(op).every((v) => v !== undefined)).toBe(true)
      }
    }
  })

  it('the receipt preset turns on flatten and clean scan', () => {
    const ops = PRESETS.receipt.ops
    expect(ops.find((o) => o.op === 'flatten')).toMatchObject({ on: true })
    expect(ops.find((o) => o.op === 'scan')).toMatchObject({ on: true })
  })

  it('the id card preset never enables clean scan, which destroys photos on cards', () => {
    expect(PRESETS.idCard.ops.find((o) => o.op === 'scan')).toMatchObject({ on: false })
  })

  it('every preset carries all ten op kinds exactly once', () => {
    for (const p of Object.values(PRESETS)) {
      const kinds = p.ops.map((o) => o.op).sort()
      expect(kinds).toEqual(Object.keys(opDefaults).sort())
    }
  })

  it("applying a preset keeps the user's pins", () => {
    const job: DocJob = { ...baseJob, warp: { kind: 'corners', quad: q }, aspect: 'auto' }
    const next = applyPreset(job, 'receipt')
    expect(next.warp).toBe(job.warp) // a preset must never discard placed pins
    expect(next.ops).toEqual(PRESETS.receipt.ops)
    expect(next.aspect).toBe(PRESETS.receipt.aspect)
  })

  it("applying a preset hands out fresh op objects, not the module's own", () => {
    const job: DocJob = { ...baseJob, warp: null, aspect: 'auto' }
    const next = applyPreset(job, 'receipt')
    expect(next.ops).not.toBe(PRESETS.receipt.ops)
    // This line only proves the ARRAY is fresh; replacing a slot passes against a
    // shallow array copy whose op objects are still shared. The nested `point`
    // mutation below is the assertion that actually catches op-level aliasing.
    next.ops[0] = { op: 'rotate', angle: 45 }
    expect(PRESETS.receipt.ops[0].op).not.toBe('rotate')
    const flatten = next.ops.find((o) => o.op === 'flatten') as Extract<Op, { op: 'flatten' }>
    const presetFlatten = PRESETS.receipt.ops.find((o) => o.op === 'flatten') as Extract<
      Op,
      { op: 'flatten' }
    >
    expect(flatten).not.toBe(presetFlatten)
    flatten.strength = 0.123 // mutate a flat scalar on the returned op
    expect(presetFlatten.strength).toBe(1)
    const wb = next.ops.find((o) => o.op === 'whiteBalance') as Extract<Op, { op: 'whiteBalance' }>
    wb.point = { x: 1, y: 1 }
    const presetWb = PRESETS.receipt.ops.find((o) => o.op === 'whiteBalance') as Extract<
      Op,
      { op: 'whiteBalance' }
    >
    expect(presetWb.point).toBeNull() // nested objects cloned too
  })

  it('sets snapToPaper for paper presets but not for product shots', () => {
    for (const p of ['receipt', 'invoice', 'idCard'] as const) {
      expect(applyPreset({ ...baseJob, warp: null, aspect: 'auto' }, p).snapToPaper).toBe(true)
    }
    expect(applyPreset({ ...baseJob, warp: null, aspect: 'auto' }, 'product').snapToPaper).toBe(
      false,
    )
  })
})
