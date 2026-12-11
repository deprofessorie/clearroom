/**
 * Coons patch: four quadratic Bézier edges to one smooth surface.
 *
 * The surface is the bilinearly blended Coons patch, with the stored bottom and
 * left edges substituted in reverse:
 *
 *   Ctop(u)       = bez(top, u)
 *   Cright(v)     = bez(right, v)
 *   CbottomRev(u) = bez(bottom, 1 - u)
 *   CleftRev(v)   = bez(left, 1 - v)
 *
 *   S(u,v) = (1-v)·Ctop(u) + v·CbottomRev(u)
 *          + (1-u)·CleftRev(v) + u·Cright(v) − B(u,v)
 *
 * The reversal exists because the stored edges run clockwise (top q0→q1,
 * right q1→q2, bottom q2→q3, left q3→q0), while the surface parameterisation
 * needs top and bottom to run left→right and left and right to run top→bottom;
 * substituting all four edges as stored gives a patch that misses its own
 * corners. `B` is the bilinear patch through the four corners, and each `C` is
 * a quadratic Bézier `[start, control, end]`. The `− B` term is what makes the
 * straight-edged case exact instead of double-counting the corners.
 *
 * One further convention carries the weight, and the tests pin it too:
 *
 * - **`edgesFromQuad` puts each control point at the chord midpoint.** A
 *   quadratic Bézier with its control at the midpoint is exactly the linear
 *   segment between its endpoints, so a straight-edged quad leaves the `B`
 *   and edge terms cancelling to the bilinear map: the identity case is exact
 *   everywhere, not only at the sampled points.
 *
 * Pure arithmetic, no globals, no DOM: the same edges always yield the same
 * surface, so two images can be rendered concurrently.
 */

import type { CurvedEdges, Pt, Quad } from '../types'

/** Point on the quadratic Bézier `[p0, p1, p2]` at parameter `t`. */
function bez(edge: readonly [Pt, Pt, Pt], t: number): Pt {
  const [p0, p1, p2] = edge
  const mt = 1 - t
  const a = mt * mt
  const b = 2 * mt * t
  const c = t * t
  return { x: a * p0.x + b * p1.x + c * p2.x, y: a * p0.y + b * p1.y + c * p2.y }
}

/** The point halfway between `a` and `b`. */
function mid(a: Pt, b: Pt): Pt {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

/** A copy, so an edge can never alias a corner the caller still mutates. */
function copy(p: Pt): Pt {
  return { x: p.x, y: p.y }
}

/**
 * The four straight edges of `q`, stored clockwise from the top-left corner.
 *
 * Each control point sits at the chord midpoint, which is what makes the patch
 * reduce to the bilinear map on a straight-edged quad.
 */
export function edgesFromQuad(q: Quad): CurvedEdges {
  const [p0, p1, p2, p3] = q
  return {
    top: [copy(p0), mid(p0, p1), copy(p1)],
    right: [copy(p1), mid(p1, p2), copy(p2)],
    bottom: [copy(p2), mid(p2, p3), copy(p3)],
    left: [copy(p3), mid(p3, p0), copy(p0)],
  }
}

/**
 * The surface through `edges`, as `(u, v) -> Pt` with `(0,0)` at the top-left
 * corner and `(1,1)` at the bottom-right.
 *
 * The four corners are read from the start of each clockwise stored edge: top
 * starts at q0, right at q1, bottom at q2, left at q3.
 */
export function coonsFromEdges(edges: CurvedEdges): (u: number, v: number) => Pt {
  const { top, right, bottom, left } = edges
  const q0 = top[0]
  const q1 = right[0]
  const q2 = bottom[0]
  const q3 = left[0]

  return (u, v) => {
    const mu = 1 - u
    const mv = 1 - v

    // Stored bottom and left run clockwise; the surface needs them the other
    // way, so only their evaluation is reversed, never their storage.
    const topPt = bez(top, u)
    const bottomPt = bez(bottom, 1 - u)
    const leftPt = bez(left, 1 - v)
    const rightPt = bez(right, v)

    const edgeX = mv * topPt.x + v * bottomPt.x + mu * leftPt.x + u * rightPt.x
    const edgeY = mv * topPt.y + v * bottomPt.y + mu * leftPt.y + u * rightPt.y

    const bilinearX =
      mu * mv * q0.x + u * mv * q1.x + u * v * q2.x + mu * v * q3.x
    const bilinearY =
      mu * mv * q0.y + u * mv * q1.y + u * v * q2.y + mu * v * q3.y

    return { x: edgeX - bilinearX, y: edgeY - bilinearY }
  }
}

/**
 * Returns a fresh CurvedEdges with only the named edge's control point replaced.
 * Pure: no input is mutated; all stored points are copied and endpoints preserved.
 */
export function setEdgeControl(
  e: CurvedEdges,
  edge: keyof CurvedEdges,
  p: Pt,
): CurvedEdges {
  const next: CurvedEdges = {
    top: [copy(e.top[0]), copy(e.top[1]), copy(e.top[2])],
    right: [copy(e.right[0]), copy(e.right[1]), copy(e.right[2])],
    bottom: [copy(e.bottom[0]), copy(e.bottom[1]), copy(e.bottom[2])],
    left: [copy(e.left[0]), copy(e.left[1]), copy(e.left[2])],
  }
  next[edge] = [copy(e[edge][0]), copy(p), copy(e[edge][2])]
  return next
}