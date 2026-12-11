/**
 * Mesh warp: a row-major lattice of pins to one smooth surface.
 *
 * `MeshSpec` stores `nodes[row * cols + col]`, `(0, 0)` is the top-left corner
 * and `(1, 1)` the bottom-right, matching every other warp in this core.
 *
 * Two decisions carry the weight here.
 *
 * - **Uniform Catmull-Rom, tensor product.** The surface is the tensor product
 *   of two one-dimensional cubic Catmull-Rom interpolants, one across each row
 *   and one down each column. Catmull-Rom *interpolates*: it passes through
 *   every node, which is the property the product depends on. A pin dragged
 *   onto a crease must take the surface to that crease exactly; an approximating
 *   spline (a B-spline, say) would leave the surface short of the pin and the
 *   tool would feel as if it ignored the drag.
 *
 * - **The border rule is point reflection, not index clamping.** Catmull-Rom
 *   needs a fourth control point on each side of a segment, and the lattice has
 *   no node outside the grid. Clamping the index (repeating the edge node) is
 *   the usual shortcut, but it destroys linear precision in the border cells: on
 *   a lattice with spacing 1 the tangent at the first node becomes `(p1 - p0)/2`
 *   instead of `p1 - p0`, so the cubic misses the straight line between the two
 *   nodes it interpolates (by 0.0625 of a cell at `t = 0.5`). Point-reflecting
 *   the neighbour across the edge node (`ghost = 2·p0 − p1`) is exact linear
 *   extrapolation, so every cell, border cells included, reproduces a linear
 *   lattice exactly. That is what makes `meshFromQuad`'s bilinear lattice an
 *   identity everywhere rather than only at the nodes, and the identity is the
 *   one property the rest of the product relies on.
 *
 *   For a deformed mesh the ghost is synthetic and only the border tangents
 *   change; the nodes themselves are still interpolated exactly.
 *
 * **`clampMeshNodes`** keeps every pin inside the frame and keeps the lattice
 * from folding. It makes one pass per axis, and each pass is a single sweep -
 * there is no repeated pass over the mesh. The frame clamp and both sweeps work
 * in place on a copy:
 *
 * - the x sweep walks each row left to right, the y sweep each column top to
 *   bottom (the order the plan fixes), and each node is clamped into the closed
 *   interval spanned by its neighbours on that axis:
 *   `x = clamp(x, x_left, x_right)`.
 * - A node may land *exactly* on a neighbour: a collapsed edge is a degenerate
 *   patch and renders, while a fold is torn and does not. So the interval is
 *   closed, and `max`/`min` only ever select an existing coordinate - the clamp
 *   never invents a number between nodes.
 *
 * One pass per axis is enough, and that is deliberate rather than lucky. The
 * upper bound is the neighbour the sweep has *not* visited yet, so a bound that
 * pushes a later node out of order is resolved when that node is visited: it
 * inherits the bound as its lower bound. A node visited earlier can never be
 * pushed back into violation, because later steps only move themselves. That
 * makes the sweep carry its bound forward, so no iteration to a fixed point is
 * needed and none is used - an iterating clamp that might not terminate would
 * be a worse bug than the fold it chased. Where an input is already folded
 * (the interval is inverted, `left > right`, which no single drag of one node
 * can produce), the lower bound wins; applying the clamp again then finds every
 * row and column ordered and changes nothing, so it is idempotent on any input.
 *
 * The sweep order is therefore part of the contract, and it has a visible
 * consequence: the later node in the sweep wins. A pin dragged rightwards or
 * downwards stops at the neighbour ahead of it, while a pin dragged leftwards
 * or upwards is kept at the frame edge and the node *behind* it is clamped to
 * it, so the pin the user dropped always stays where the user dropped it. Both
 * readings keep the row or column ordered; neither leaves a fold.
 *
 * Pure arithmetic, no globals, no DOM: the same mesh always yields the same
 * sample, so two images can be rendered concurrently.
 */

import type { MeshSpec, Pt, Quad } from '../types'

/** A uniform Catmull-Rom segment through `p1`, `p2` with `p0`, `p3` as guides. */
function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t
  const t3 = t2 * t
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  )
}

/** Bilinear point inside `q`, clockwise from top-left. */
function bilinear(q: Quad, u: number, v: number): Pt {
  const [p0, p1, p2, p3] = q
  const topX = p0.x + (p1.x - p0.x) * u
  const topY = p0.y + (p1.y - p0.y) * u
  const bottomX = p3.x + (p2.x - p3.x) * u
  const bottomY = p3.y + (p2.y - p3.y) * u
  return { x: topX + (bottomX - topX) * v, y: topY + (bottomY - topY) * v }
}

/** A lattice of `cols` x `rows` nodes laid bilinearly inside `q`. */
export function meshFromQuad(q: Quad, cols: number, rows: number): MeshSpec {
  if (!Number.isInteger(cols) || cols < 2) {
    throw new RangeError(`mesh cols must be an integer >= 2, got ${cols}`)
  }
  if (!Number.isInteger(rows) || rows < 2) {
    throw new RangeError(`mesh rows must be an integer >= 2, got ${rows}`)
  }

  const nodes: Pt[] = []
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      nodes.push(bilinear(q, col / (cols - 1), row / (rows - 1)))
    }
  }
  return { cols, rows, nodes }
}

/**
 * The surface through `m`, as `(u, v) -> Pt` with `(0, 0)` at the top-left
 * node and `(1, 1)` at the bottom-right.
 *
 * Parameters outside `[0, 1]` extrapolate through the nearest cell rather than
 * returning `NaN`; the renderer only ever asks for the unit square.
 */
export function meshSampler(m: MeshSpec): (u: number, v: number) => Pt {
  const { cols, rows, nodes } = m

  /**
   * One coordinate of node `(col, row)`; `vertical` picks y over x. Outside the
   * lattice this returns the reflected ghost `2*edge - neighbour` - the exact
   * linear extrapolation the header describes - so the border cells stay
   * linear without any `Pt` being built.
   */
  const coord = (row: number, col: number, vertical: boolean): number => {
    if (row < 0) return 2 * coord(0, col, vertical) - coord(1, col, vertical)
    if (row > rows - 1) {
      return 2 * coord(rows - 1, col, vertical) - coord(rows - 2, col, vertical)
    }
    if (col < 0) return 2 * coord(row, 0, vertical) - coord(row, 1, vertical)
    if (col > cols - 1) {
      return 2 * coord(row, cols - 1, vertical) - coord(row, cols - 2, vertical)
    }
    const node = nodes[row * cols + col]
    return vertical ? node.y : node.x
  }

  /** One row's curve at `tx`, along one axis, as a scalar. */
  const rowBlend = (row: number, i: number, tx: number, vertical: boolean): number =>
    catmullRom(
      coord(row, i - 1, vertical),
      coord(row, i, vertical),
      coord(row, i + 1, vertical),
      coord(row, i + 2, vertical),
      tx,
    )

  return (u, v) => {
    const fx = u * (cols - 1)
    const i = Math.min(Math.max(Math.floor(fx), 0), cols - 2)
    const tx = fx - i

    const fy = v * (rows - 1)
    const j = Math.min(Math.max(Math.floor(fy), 0), rows - 2)
    const ty = fy - j

    // Scalars only. This runs once per output pixel, so the single `Pt`
    // returned below is the only allocation it is allowed to make; a shared
    // returned object would alias across callers and make every pixel the last
    // pixel.
    const x0 = rowBlend(j - 1, i, tx, false)
    const x1 = rowBlend(j, i, tx, false)
    const x2 = rowBlend(j + 1, i, tx, false)
    const x3 = rowBlend(j + 2, i, tx, false)
    const y0 = rowBlend(j - 1, i, tx, true)
    const y1 = rowBlend(j, i, tx, true)
    const y2 = rowBlend(j + 1, i, tx, true)
    const y3 = rowBlend(j + 2, i, tx, true)
    return {
      x: catmullRom(x0, x1, x2, x3, ty),
      y: catmullRom(y0, y1, y2, y3, ty),
    }
  }
}

/** `v` inside the closed interval `[lo, hi]`; an inverted interval keeps `lo`. */
function clampAxis(v: number, lo: number, hi: number): number {
  return lo > hi ? lo : Math.min(Math.max(v, lo), hi)
}

/**
 * `m` with every node inside the frame and no row or column folded over
 * itself. A valid mesh comes back unchanged, value for value.
 */
export function clampMeshNodes(m: MeshSpec, limits: { w: number; h: number }): MeshSpec {
  const { cols, rows } = m
  const nodes = m.nodes.map((p) => ({
    x: Math.min(Math.max(p.x, 0), limits.w),
    y: Math.min(Math.max(p.y, 0), limits.h),
  }))

  // x: left to right within each row. The nodes still to be visited supply the
  // upper bounds, so a bound that pushes one of them out of order is picked up
  // as that node's lower bound when its turn comes.
  for (let row = 0; row < rows; row += 1) {
    const base = row * cols
    for (let col = 0; col < cols; col += 1) {
      const here = nodes[base + col]
      const lo = col === 0 ? -Infinity : nodes[base + col - 1].x
      const hi = col === cols - 1 ? Infinity : nodes[base + col + 1].x
      here.x = clampAxis(here.x, lo, hi)
    }
  }

  // y: top to bottom within each column, on the same contract.
  for (let col = 0; col < cols; col += 1) {
    for (let row = 0; row < rows; row += 1) {
      const here = nodes[row * cols + col]
      const lo = row === 0 ? -Infinity : nodes[(row - 1) * cols + col].y
      const hi = row === rows - 1 ? Infinity : nodes[(row + 1) * cols + col].y
      here.y = clampAxis(here.y, lo, hi)
    }
  }

  return { cols, rows, nodes }
}
