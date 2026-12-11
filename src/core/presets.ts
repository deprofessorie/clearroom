import { opDefaults } from './types'
import type { AspectPreset, DocJob, Op, OpList } from './types'

export type PresetName = 'receipt' | 'invoice' | 'idCard' | 'product'

export type Preset = {
  labelKey: string
  aspect: AspectPreset
  ops: OpList
}

function fullOps(overrides: Partial<Record<Op['op'], Partial<Op>>>): OpList {
  return (Object.keys(opDefaults) as Op['op'][]).map((kind) => {
    const base = opDefaults[kind] as Op
    const over = overrides[kind]
    const merged = (over ? { ...base, ...over } : { ...base }) as Op
    // Keep JSON round-trip clean: normalise an undefined point to null, then deep-clone.
    if (merged.op === 'whiteBalance' && merged.point === undefined) {
      return structuredClone({ ...merged, point: null })
    }
    return structuredClone(merged)
  })
}

export const PRESETS: Record<PresetName, Preset> = {
  receipt: {
    labelKey: 'preset.receipt',
    aspect: 'receipt',
    ops: fullOps({
      flatten: { op: 'flatten', on: true, strength: 1 },
      paper: { op: 'paper', on: true, strength: 1 },
      scan: { op: 'scan', on: true, strength: 1 },
    }),
  },
  invoice: {
    labelKey: 'preset.invoice',
    aspect: 'a4',
    ops: fullOps({
      flatten: { op: 'flatten', on: true, strength: 1 },
      paper: { op: 'paper', on: true, strength: 1 },
    }),
  },
  idCard: {
    labelKey: 'preset.idCard',
    aspect: 'id1',
    ops: fullOps({
      flatten: { op: 'flatten', on: true, strength: 1 },
      paper: { op: 'paper', on: true, strength: 1 },
    }),
  },
  product: {
    labelKey: 'preset.product',
    aspect: 'auto',
    ops: fullOps({}),
  },
}

function cloneOps(ops: OpList): OpList {
  // structuredClone gives a deep copy of JSON-safe data (the ops are plain objects).
  // This keeps the module's preset objects isolated from caller mutations.
  return structuredClone(ops)
}

export function applyPreset(job: DocJob, preset: PresetName): DocJob {
  const p = PRESETS[preset]
  return {
    ...job,
    ops: cloneOps(p.ops),
    aspect: p.aspect,
    snapToPaper: preset !== 'product',
    // warp is intentionally preserved — pins are the user's work.
  }
}
