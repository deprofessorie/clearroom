/**
 * The warp entry point: one sampler for all three warp models.
 *
 * Every geometry module before this one produces the same shape,
 * `(u, v) -> Pt`, but each takes a different model. The resampler, the
 * pipeline, the worker and the WebGL mesh are all given a `WarpModel` and must
 * not each repeat the dispatch, so this module is the single place that knows
 * how a model becomes a sampler.
 *
 * Three decisions carry the weight here.
 *
 * - **The corners model is projective, not bilinear.** A homography sends
 *   `(0.5, 0.5)` to the crossing of the quad's diagonals; bilinear
 *   interpolation sends it to the average of the four corners. Those agree
 *   only for a parallelogram, which is why the tests use a general quad for
 *   the centre assertion: swapping in a bilinear map there misses by pixels,
 *   not by rounding. The corner pins alone cannot tell the two models apart.
 *
 * - **A refused homography still samples.** `homographyFromUnitSquare` returns
 *   `null` for collinear, coincident or non-finite pins rather than a matrix
 *   of `NaN`. Dropping that null on the floor would blank a render with no
 *   explanation, so the fallback maps the unit square across the quad's
 *   bounding box and reports `degenerateQuad`. Four collinear pins give a box
 *   with zero extent on one axis; the fallback *multiplies* by the extent
 *   instead of dividing by it, so that axis collapses to a finite coordinate
 *   rather than `0/0`.
 *
 * - **Warnings belong to the call.** `samplerFor` creates the array it returns
 *   and never hoists it: two images render concurrently, and neither may
 *   inherit a warning the other raised.
 *
 * There is deliberately no LUT here. The resampler (Task 8) samples through
 * `sample` per pixel, and Task 29's accelerator is a quad mesh with per-vertex
 * UVs - the same idea done properly on the GPU. An exported LUT builder would
 * be dead weight in a size-budgeted bundle.
 *
 * Pure arithmetic, no globals, no DOM: this runs in a Worker, and the same
 * model always yields the same sampler.
 */

import type { Pt, Quad, WarpModel, Warning } from '../types'
import { coonsFromEdges } from './coons'
import { applyH, homographyFromUnitSquare } from './homography'
import { meshSampler } from './mesh'

/** A model resolved to its sampler, plus whatever the model could not do. */
export type WarpSampler = {
  /** `(u, v)` in the unit square to a point in source-image space. */
  sample: (u: number, v: number) => Pt
  /**
   * Warnings raised while resolving the model. Owned by the caller: every
   * `samplerFor` call gets a fresh array.
   */
  warnings: Warning[]
}

/** `n` when finite, else `0`: a degenerate quad must never hand back `NaN`. */
function finiteOrZero(n: number): number {
  return Number.isFinite(n) ? n : 0
}

/**
 * Maps the unit square across the bounding box of `q`.
 *
 * This is the fallback for a quad whose homography was refused. It is a real
 * image-space placement, not a placeholder: `(0, 0)` lands on the box's
 * top-left and `(1, 1)` on its bottom-right. A box with no width or height
 * still answers finitely, because the extent is a factor (`min + u * 0 =
 * min`) and is never a divisor. Non-finite pins leave no usable box at all,
 * so the output is pinned to the origin rather than to `NaN`.
 */
function boundingBoxSampler(q: Quad): (u: number, v: number) => Pt {
  let minX = q[0].x
  let maxX = q[0].x
  let minY = q[0].y
  let maxY = q[0].y
  for (const p of q) {
    minX = Math.min(minX, p.x)
    maxX = Math.max(maxX, p.x)
    minY = Math.min(minY, p.y)
    maxY = Math.max(maxY, p.y)
  }
  const width = maxX - minX
  const height = maxY - minY

  return (u, v) => ({
    x: finiteOrZero(minX + u * width),
    y: finiteOrZero(minY + v * height),
  })
}

/**
 * The sampler for `model`, with any warnings the model raised.
 *
 * `corners` is projective through `homographyFromUnitSquare`; `curved` is the
 * Coons patch; `grid` is the Catmull-Rom mesh. A degenerate corner set falls
 * back to a bounding-box placement and a `degenerateQuad` warning.
 */
export function samplerFor(model: WarpModel): WarpSampler {
  const warnings: Warning[] = []

  switch (model.kind) {
    case 'corners': {
      const h = homographyFromUnitSquare(model.quad)
      if (h !== null) return { sample: (u, v) => applyH(h, u, v), warnings }
      warnings.push({ code: 'degenerateQuad' })
      return { sample: boundingBoxSampler(model.quad), warnings }
    }
    case 'curved':
      return { sample: coonsFromEdges(model.edges), warnings }
    case 'grid':
      return { sample: meshSampler(model.mesh), warnings }
  }
}
