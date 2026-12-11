import { ingest, MAX_WORKING_PIXELS, toImageData } from '../core/ingest'
import { runPipeline } from '../core/pipeline'
import type { OpList, Pt, Warning, WarpModel, WhiteBalanceOp } from '../core/types'

export type RenderMode = 'preview' | 'export'

export type RenderRequest = {
  id: number
  mode: RenderMode
  file: File
  warp: WarpModel | null
  ops: OpList
  outW?: number
  outH?: number
  maxPixels?: number
}

export type RenderResponse =
  | {
      id: number
      data: ImageData
      warnings: Warning[]
      width: number
      height: number
      error?: undefined
    }
  | {
      id: number
      error: string
      data?: undefined
      warnings?: undefined
      width?: undefined
      height?: undefined
    }

export type RenderCoreResult = { data: ImageData; warnings: Warning[]; width: number; height: number }

function dedupeWarnings(warnings: Warning[]): Warning[] {
  const seen = new Set<string>()
  const out: Warning[] = []
  for (const w of warnings) {
    if (seen.has(w.code)) continue
    seen.add(w.code)
    out.push(w)
  }
  return out
}

function scalePt(p: Pt, sx: number, sy: number): Pt {
  return { x: p.x * sx, y: p.y * sy }
}

function scaleWarp(warp: WarpModel, sx: number, sy: number): WarpModel {
  switch (warp.kind) {
    case 'corners':
      return {
        kind: 'corners',
        quad: [
          scalePt(warp.quad[0], sx, sy),
          scalePt(warp.quad[1], sx, sy),
          scalePt(warp.quad[2], sx, sy),
          scalePt(warp.quad[3], sx, sy),
        ],
      }
    case 'curved':
      return {
        kind: 'curved',
        edges: {
          top: [scalePt(warp.edges.top[0], sx, sy), scalePt(warp.edges.top[1], sx, sy), scalePt(warp.edges.top[2], sx, sy)],
          right: [scalePt(warp.edges.right[0], sx, sy), scalePt(warp.edges.right[1], sx, sy), scalePt(warp.edges.right[2], sx, sy)],
          bottom: [scalePt(warp.edges.bottom[0], sx, sy), scalePt(warp.edges.bottom[1], sx, sy), scalePt(warp.edges.bottom[2], sx, sy)],
          left: [scalePt(warp.edges.left[0], sx, sy), scalePt(warp.edges.left[1], sx, sy), scalePt(warp.edges.left[2], sx, sy)],
        },
      }
    case 'grid':
      return {
        kind: 'grid',
        mesh: {
          cols: warp.mesh.cols,
          rows: warp.mesh.rows,
          nodes: warp.mesh.nodes.map((p) => scalePt(p, sx, sy)),
        },
      }
  }
}

function scaleOps(ops: OpList, sx: number, sy: number): OpList {
  return ops.map((op) => {
    if (op.op !== 'whiteBalance') return { ...op } as typeof op
    const wb: WhiteBalanceOp = {
      ...op,
      point: op.point ? scalePt(op.point, sx, sy) : null,
    }
    return wb
  })
}

/**
 * Re-ingests from the stored File on every call (never trusting a cached bitmap,
 * which is how orientation gets applied twice), runs runPipeline, and returns the
 * result. Shared by the worker entry and the inline fallback so pixels are identical.
 */
export async function renderCore(req: Omit<RenderRequest, 'id'>): Promise<RenderCoreResult> {
  const maxPixels = req.maxPixels ?? MAX_WORKING_PIXELS
  const ing = await ingest(req.file, { maxPixels })
  let bitmap: ImageBitmap | null = ing.bitmap
  const preWarnings: Warning[] = []
  if (ing.guarded) preWarnings.push({ code: 'guardedResolution' })

  let outWArg = req.outW
  let outHArg = req.outH
  let warpForPipeline = req.warp
  let opsForPipeline = req.ops

  try {
    if (req.mode === 'preview') {
      const origW = bitmap.width
      const origH = bitmap.height
      const long = Math.max(origW, origH)
      if (long > 1600) {
        const scale = 1600 / long
        const tw = Math.max(1, Math.round(origW * scale))
        const th = Math.max(1, Math.round(origH * scale))
        const resized = await createImageBitmap(bitmap, {
          resizeWidth: tw,
          resizeHeight: th,
          resizeQuality: 'high',
        })
        // close old only after successful resize, then replace
        bitmap.close()
        bitmap = resized
        const sx = bitmap.width / origW
        const sy = bitmap.height / origH
        if (sx !== 1 || sy !== 1) {
          if (warpForPipeline) warpForPipeline = scaleWarp(warpForPipeline, sx, sy)
          opsForPipeline = scaleOps(opsForPipeline, sx, sy)
        }
      }
    }

    const src = toImageData(bitmap)
    const w = bitmap.width
    const h = bitmap.height
    bitmap.close()
    bitmap = null

    const outW = outWArg ?? w
    const outH = outHArg ?? h
    const result = runPipeline({ data: src, warp: warpForPipeline, outW, outH, ops: opsForPipeline })
    return {
      data: result.data,
      warnings: dedupeWarnings([...preWarnings, ...result.warnings]),
      width: result.data.width,
      height: result.data.height,
    }
  } finally {
    if (bitmap) {
      bitmap.close()
      bitmap = null
    }
  }
}