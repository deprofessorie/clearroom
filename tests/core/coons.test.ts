import { describe, expect, it } from 'vitest'
import { coonsFromEdges, edgesFromQuad, setEdgeControl } from '../../src/core/geometry/coons'
import type { CurvedEdges, Pt, Quad } from '../../src/core/types'
import { bez, expectPt, lerp2, mid } from '../helpers'

// A photographed page, clockwise from top-left, at the same pixel scale as the
// homography tests.
const q: Quad = [
  { x: 100, y: 80 },
  { x: 900, y: 120 },
  { x: 880, y: 700 },
  { x: 60, y: 660 },
]

/** Eleven samples along an edge, both endpoints included. */
const along = Array.from({ length: 11 }, (_, i) => i / 10)

describe('edgesFromQuad', () => {
  it('stores every edge clockwise, from corner to corner', () => {
    // The storage order is what Task 24's handles read, so it is pinned here:
    // top q0->q1, right q1->q2, bottom q2->q3, left q3->q0.
    const e = edgesFromQuad(q)
    expectPt(e.top[0], q[0])
    expectPt(e.top[2], q[1])
    expectPt(e.right[0], q[1])
    expectPt(e.right[2], q[2])
    expectPt(e.bottom[0], q[2])
    expectPt(e.bottom[2], q[3])
    expectPt(e.left[0], q[3])
    expectPt(e.left[2], q[0])
  })

  it('places every control point at its chord midpoint', () => {
    const e = edgesFromQuad(q)
    expectPt(e.top[1], mid(q[0], q[1]))
    expectPt(e.right[1], mid(q[1], q[2]))
    expectPt(e.bottom[1], mid(q[2], q[3]))
    expectPt(e.left[1], mid(q[3], q[0]))
  })
})

describe('coonsFromEdges', () => {
  it('reduces to the bilinear map when the edges are straight', () => {
    // Corners as well as the centre: a patch can match the bilinear map at
    // (0.5,0.5) and still miss the edges it is supposed to pass through.
    const s = coonsFromEdges(edgesFromQuad(q))
    for (const [u, v] of [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0.5, 0.5],
    ] as const) {
      const p = s(u, v)
      expect(p.x).toBeCloseTo(lerp2(q, u, v).x, 6)
      expect(p.y).toBeCloseTo(lerp2(q, u, v).y, 6)
    }
  })

  // Each edge is checked along its whole length, not only at its midpoint:
  // that is the one point every parametrisation gets right.

  it('passes exactly through a bowed top edge', () => {
    const e = edgesFromQuad(q)
    e.top[1] = { x: 500, y: 20 } // bulge upward
    const s = coonsFromEdges(e)
    for (const u of along) expectPt(s(u, 0), bez(e.top, u), 1e-6)
  })

  it('passes exactly through a bowed right edge', () => {
    const e = edgesFromQuad(q)
    e.right[1] = { x: 980, y: 400 } // bulge rightward
    const s = coonsFromEdges(e)
    for (const v of along) expectPt(s(1, v), bez(e.right, v), 1e-6)
  })

  it('passes exactly through a bowed bottom edge', () => {
    // The stored bottom runs q2->q3 while the surface's v = 1 edge runs
    // left->right, so this is the test that catches a missing reversal.
    const e = edgesFromQuad(q)
    e.bottom[1] = { x: 470, y: 760 } // bulge downward
    const s = coonsFromEdges(e)
    for (const u of along) expectPt(s(u, 1), bez(e.bottom, 1 - u), 1e-6)
  })

  it('passes exactly through a bowed left edge', () => {
    // Same reversal question as the bottom edge, on the v axis.
    const e = edgesFromQuad(q)
    e.left[1] = { x: -20, y: 370 } // bulge leftward
    const s = coonsFromEdges(e)
    for (const v of along) expectPt(s(0, v), bez(e.left, 1 - v), 1e-6)
  })

  it('keeps all four corners when a single edge is bowed', () => {
    // Bowing one side must not drag the paper's corners off the page.
    const e = edgesFromQuad(q)
    e.top[1] = { x: 500, y: 20 }
    const s = coonsFromEdges(e)
    expectPt(s(0, 0), q[0])
    expectPt(s(1, 0), q[1])
    expectPt(s(1, 1), q[2])
    expectPt(s(0, 1), q[3])
  })

  it('interpolates between two bowed edges without a seam', () => {
    // With the top and bottom bowed in opposite directions, the interior must
    // stay a smooth blend: the surface at v = 0.5 is the average of the two
    // surface edges, and the otherwise straight left and right edges are
    // exactly the quad's lines.
    const e = edgesFromQuad(q)
    e.top[1] = { x: 500, y: 20 }
    e.bottom[1] = { x: 470, y: 760 }
    const s = coonsFromEdges(e)
    for (const u of along) {
      const expected: Pt = {
        x: (bez(e.top, u).x + bez(e.bottom, 1 - u).x) / 2,
        y: (bez(e.top, u).y + bez(e.bottom, 1 - u).y) / 2,
      }
      // The left/right edge terms and the bilinear term cancel at v = 0.5 for
      // straight sides, so the average is exact.
      expectPt(s(u, 0.5), expected, 1e-6)
    }
  })
})

describe('CurvedEdges contract', () => {
  it('is three points per side, not four', () => {
    // Guards the type the later tasks consume: start, control, end.
    const e: CurvedEdges = edgesFromQuad(q)
    expect(e.top).toHaveLength(3)
    expect(e.right).toHaveLength(3)
    expect(e.bottom).toHaveLength(3)
    expect(e.left).toHaveLength(3)
  })
})

describe('setEdgeControl', () => {
  it('replaces only the named control and keeps endpoints intact', () => {
    const original = edgesFromQuad(q)
    const moved = { x: 500, y: -200 } // outside the quad
    const next = setEdgeControl(original, 'top', moved)

    // (a) new top[1] equals moved
    expect(next.top[1]).toEqual({ x: 500, y: -200 })

    // (b) all eight stored endpoints byte-identical values to original's and equal to quad corners
    expect(next.top[0]).toEqual(original.top[0])
    expect(next.top[2]).toEqual(original.top[2])
    expect(next.right[0]).toEqual(original.right[0])
    expect(next.right[2]).toEqual(original.right[2])
    expect(next.bottom[0]).toEqual(original.bottom[0])
    expect(next.bottom[2]).toEqual(original.bottom[2])
    expect(next.left[0]).toEqual(original.left[0])
    expect(next.left[2]).toEqual(original.left[2])

    expect(next.top[0]).toEqual(q[0])
    expect(next.top[2]).toEqual(q[1])
    expect(next.right[0]).toEqual(q[1])
    expect(next.right[2]).toEqual(q[2])
    expect(next.bottom[0]).toEqual(q[2])
    expect(next.bottom[2]).toEqual(q[3])
    expect(next.left[0]).toEqual(q[3])
    expect(next.left[2]).toEqual(q[0])

    // (c) other three controls unchanged
    expect(next.right[1]).toEqual(original.right[1])
    expect(next.bottom[1]).toEqual(original.bottom[1])
    expect(next.left[1]).toEqual(original.left[1])

    // (d) original edges object unchanged
    expect(original.top[1]).toEqual(mid(q[0], q[1]))
  })
})
