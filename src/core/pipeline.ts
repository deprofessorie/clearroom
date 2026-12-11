import { samplerFor } from './geometry/warp'
import { warpImage } from './render/resample'
import { flattenIllumination } from './tone/shading'
import { autoWhiteBalance, neutralisePaper, whiteBalanceFromPoint, whiteBalancePreset } from './colour/whitebalance'
import { bilateralDenoise } from './detail/denoise'
import { unsharpSharpen } from './detail/sharpen'
import { applyTone } from './tone/tone'
import { cleanScan } from './scan'
import { applyVibrance } from './colour/vibrance'
import { applyClarity } from './colour/clarity'
import { fixVignette } from './colour/vignette'
import { dampSkinShift } from './colour/skinsafe'
import { opDefaults } from './types'
import type { ClarityOp, DetailOp, FlattenOp, Op, PaperOp, PipelineInput, PipelineOutput, Pt, ScanOp, ToneOp, VibranceOp, VignetteFixOp, Warning, WarningCode, WhiteBalanceOp } from './types'

export type OpTable = Partial<Record<Op['op'], (src: ImageData, op: Op) => ImageData>>

// Full documented op order. 'rotate' stays listed for completeness, but runPipeline
// never routes rotate through applyOps (it is folded into the warp sampler).
const ORDER: Op['op'][] = [
  'rotate',
  'flatten',
  'paper',
  'whiteBalance',
  'tone',
  'scan',
  'clarity',
  'vibrance',
  'vignetteFix',
  'detail',
]

function isDefault(op: Op): boolean {
  const def = opDefaults[op.op] as unknown as Record<string, unknown>
  const o = op as unknown as Record<string, unknown>
  for (const key of Object.keys(def)) {
    if (!Object.is(o[key], def[key])) return false
  }
  for (const key of Object.keys(o)) {
    if (!(key in def)) return false
    if (!Object.is(o[key], def[key])) return false
  }
  return true
}

export function applyOps(src: ImageData, ops: Op[], table: OpTable, order: readonly Op['op'][] = ORDER): ImageData {
  const byKind = new Map<Op['op'], Op[]>()
  for (const op of ops) {
    const list = byKind.get(op.op)
    if (list) list.push(op)
    else byKind.set(op.op, [op])
  }

  let out = src
  for (const kind of order) {
    const list = byKind.get(kind)
    if (!list) continue
    const fn = table[kind]
    if (!fn) continue
    for (const op of list) {
      if (isDefault(op)) continue
      out = fn(out, op)
    }
  }
  return out
}

function dedupeWarnings(warnings: Warning[]): Warning[] {
  const seen = new Set<WarningCode>()
  const out: Warning[] = []
  for (const w of warnings) {
    if (seen.has(w.code)) continue
    seen.add(w.code)
    out.push(w)
  }
  return out
}

/**
 * Fold a rotation into a sampler in pixel space (no shear on non-square outputs).
 * Positive angles rotate the image clockwise on screen (y grows downward).
 */
function rotateSampler(
  sample: (u: number, v: number) => Pt,
  angleDeg: number,
  outW: number,
  outH: number,
): (u: number, v: number) => Pt {
  const theta = (angleDeg * Math.PI) / 180
  const cos = Math.cos(-theta)
  const sin = Math.sin(-theta)
  return (u: number, v: number) => {
    const x = (u - 0.5) * outW
    const y = (v - 0.5) * outH
    const xr = x * cos - y * sin
    const yr = x * sin + y * cos
    const ur = xr / outW + 0.5
    const vr = yr / outH + 0.5
    return sample(ur, vr)
  }
}

const defaultTable: OpTable = {
  flatten: (src, op) => {
    const f = op as FlattenOp
    if (!f.on) return src
    return flattenIllumination(src, f.strength)
  },
  paper: (src, op) => {
    const p = op as PaperOp
    if (!p.on) return src
    return neutralisePaper(src, p.strength)
  },
  whiteBalance: (src, op) => {
    const wb = op as WhiteBalanceOp
    if (!wb.on) return src
    if (wb.mode === 'point') {
      if (wb.point === null) return src
      return whiteBalanceFromPoint(src, wb.point)
    }
    if (wb.mode === 'preset') {
      if (wb.preset === null) return src
      return whiteBalancePreset(src, wb.preset)
    }
    // auto
    return autoWhiteBalance(src)
  },
  tone: (src, op) => applyTone(src, op as ToneOp),
  scan: (src, op) => {
    const s = op as ScanOp
    if (!s.on) return src
    return cleanScan(src, s.strength)
  },
  clarity: (src, op) => {
    const c = op as ClarityOp
    return applyClarity(src, c.amount)
  },
  vibrance: (src, op) => {
    const v = op as VibranceOp
    return applyVibrance(src, v.amount)
  },
  vignetteFix: (src, op) => {
    const v = op as VignetteFixOp
    return fixVignette(src, v.amount)
  },
  detail: (src, op) => {
    const d = op as DetailOp
    // Denoise then sharpen (order matters: sharpen after denoise avoids amplifying noise).
    return unsharpSharpen(bilateralDenoise(src, d.denoise), d.sharpen)
  },
}

export function runPipeline(input: PipelineInput): PipelineOutput {
  const { data, warp, outW, outH, ops } = input
  const warnings: Warning[] = []

  // Pull rotate ops out and sum their angles.
  let angleSum = 0
  const remaining: Op[] = []
  for (const op of ops) {
    if (op.op === 'rotate') {
      angleSum += op.angle
    } else {
      remaining.push(op)
    }
  }

  let warped: ImageData
  if (warp === null) {
    // Identity geometry at source size (never alias source). Rotation folds in.
    const identity = (u: number, v: number): Pt => ({ x: u * data.width, y: v * data.height })
    const sample = angleSum !== 0 ? rotateSampler(identity, angleSum, data.width, data.height) : identity
    warped = warpImage(data, data.width, data.height, sample)
  } else {
    const { sample, warnings: warpWarnings } = samplerFor(warp)
    warnings.push(...warpWarnings)
    const finalSample = angleSum !== 0 ? rotateSampler(sample, angleSum, outW, outH) : sample
    warped = warpImage(data, outW, outH, finalSample)
  }

  // Snapshot before clarity: corrective ops (rotate/flatten/paper/whiteBalance/tone/scan)
  // reach the image normally; the skin pass bounds only creative ops (clarity/vibrance/
  // vignetteFix/detail). Partition ORDER at 'clarity' and apply twice so ordering is preserved.
  const clarityIndex = ORDER.indexOf('clarity')
  const preClarity = ORDER.slice(0, clarityIndex)
  const postClarity = ORDER.slice(clarityIndex)
  const snapshot = applyOps(warped, remaining, defaultTable, preClarity)
  const graded = applyOps(snapshot, remaining, defaultTable, postClarity)
  const result = dampSkinShift(snapshot, graded)

  return { data: result, warnings: dedupeWarnings(warnings) }
}




