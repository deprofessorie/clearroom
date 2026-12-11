import { describe, expect, it } from 'vitest'
import {
  clampMeshNodes,
  meshFromQuad,
  meshSampler,
} from '../../src/core/geometry/mesh'
import type { MeshSpec, Pt, Quad } from '../../src/core/types'
import { expectPt, lerp2 } from '../helpers'

// A photographed page, clockwise from top-left, at the same pixel scale as the
// homography and Coons tests.
const q: Quad = [
  { x: 100, y: 80 },
  { x: 900, y: 120 },
  { x: 880, y: 700 },
  { x: 60, y: 660 },
]

const FRAME = { w: 1000, h: 800 }

/**
 * Ten parameters per axis. The interior ones carry as much weight as `0` and
 * `1`: a lattice lookup or a nearest-node sampler passes an on-node test and
 * fails these, and the values below 0.5 sit inside the two border cells, where
 * an index-clamped Catmull-Rom loses its linear precision.
 */
const along = [0, 0.05, 0.1, 0.25, 0.37, 0.5, 0.61, 0.83, 0.95, 1]

/** The node at (col, row), as the type contract defines the row-major layout. */
const node = (m: MeshSpec, col: number, row: number): Pt => m.nodes[row * m.cols + col]

describe('meshFromQuad', () => {
  it('lays nodes on the bilinear lattice, row-major', () => {
    // 4x3 rather than 4x4: a square grid cannot catch cols and rows swapped.
    const m = meshFromQuad(q, 4, 3)
    expect(m.cols).toBe(4)
    expect(m.rows).toBe(3)
    expect(m.nodes).toHaveLength(12)
    for (let row = 0; row < m.rows; row += 1) {
      for (let col = 0; col < m.cols; col += 1) {
        expectPt(node(m, col, row), lerp2(q, col / (m.cols - 1), row / (m.rows - 1)), 1e-9)
      }
    }
  })

  it('puts the quad corners on the mesh corners', () => {
    const m = meshFromQuad(q, 3, 5)
    expectPt(node(m, 0, 0), q[0], 1e-9)
    expectPt(node(m, m.cols - 1, 0), q[1], 1e-9)
    expectPt(node(m, m.cols - 1, m.rows - 1), q[2], 1e-9)
    expectPt(node(m, 0, m.rows - 1), q[3], 1e-9)
  })

  it('refuses a grid with no cell to interpolate across', () => {
    // cols or rows of 1 divides by zero and would hand back NaN nodes, which
    // travel silently to a blank render. A RangeError names the mistake.
    expect(() => meshFromQuad(q, 1, 3)).toThrow(RangeError)
    expect(() => meshFromQuad(q, 3, 1)).toThrow(RangeError)
    expect(() => meshFromQuad(q, 2.5, 3)).toThrow(RangeError)
  })
})

describe('meshSampler', () => {
  it('is the identity on an undeformed mesh', () => {
    const s = meshSampler(meshFromQuad(q, 4, 4))
    // On the lattice, between it, and inside both border cells.
    for (const u of along) {
      for (const v of along) expectPt(s(u, v), lerp2(q, u, v), 1e-6)
    }
    expectPt(s(0.5, 0.5), lerp2(q, 0.5, 0.5), 1e-6)
  })

  it('is the identity on a non-square lattice too', () => {
    // cols 5, rows 3: a sampler that transposes its axes passes the square
    // case and fails here.
    const s = meshSampler(meshFromQuad(q, 5, 3))
    for (const u of along) {
      for (const v of along) expectPt(s(u, v), lerp2(q, u, v), 1e-6)
    }
  })

  it('passes through every lattice node, dragged or not', () => {
    const m = meshFromQuad(q, 3, 4)
    m.nodes[1 * m.cols + 2] = { x: 340, y: 210 }
    const s = meshSampler(m)
    for (let row = 0; row < m.rows; row += 1) {
      for (let col = 0; col < m.cols; col += 1) {
        expectPt(s(col / (m.cols - 1), row / (m.rows - 1)), node(m, col, row), 1e-9)
      }
    }
  })

  it('moves exactly with a dragged interior node', () => {
    const m = meshFromQuad(q, 3, 3)
    m.nodes[1 * 3 + 1] = { x: 400, y: 350 }
    expectPt(meshSampler(m)(0.5, 0.5), { x: 400, y: 350 }, 1e-6)
  })

  it('keeps the four corners on their pins when an interior node is dragged', () => {
    const m = meshFromQuad(q, 3, 3)
    m.nodes[1 * 3 + 1] = { x: 400, y: 350 }
    const s = meshSampler(m)
    expectPt(s(0, 0), q[0], 1e-9)
    expectPt(s(1, 0), q[1], 1e-9)
    expectPt(s(1, 1), q[2], 1e-9)
    expectPt(s(0, 1), q[3], 1e-9)
  })

  it('bends the surface between lattice nodes, not only at them', () => {
    // A sampler that looked up whole-numbered lattice points would pass every
    // test above and fail this: at (0.5, 0.25) the surface must leave the
    // undeformed value by real pixels, because the dragged node pulls the
    // tangent at the lattice row above it.
    const dragged = meshFromQuad(q, 3, 3)
    dragged.nodes[1 * 3 + 1] = { x: 400, y: 350 }
    const before = meshSampler(meshFromQuad(q, 3, 3))(0.5, 0.25)
    const after = meshSampler(dragged)(0.5, 0.25)
    expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeGreaterThan(1)
  })

  it('is deterministic and leaves the mesh it was given alone', () => {
    const m = meshFromQuad(q, 3, 3)
    m.nodes[4] = { x: 400, y: 350 }
    const snapshot = m.nodes.map((p) => ({ x: p.x, y: p.y }))
    const s = meshSampler(m)
    const first = s(0.37, 0.61)
    expect(s(0.37, 0.61)).toEqual(first)
    expect(m.nodes).toEqual(snapshot)
  })
})

describe('clampMeshNodes', () => {
  it('cannot be dragged outside the frame', () => {
    const m = meshFromQuad(q, 3, 3)
    m.nodes[0] = { x: -50, y: -50 } // corner: frame clamp is the only constraint
    const c = clampMeshNodes(m, { w: 1000, h: 800 })
    expect(c.nodes[0]).toEqual({ x: 0, y: 0 })
  })

  it('clamps the far frame edges too', () => {
    const m = meshFromQuad(q, 3, 3)
    m.nodes[2] = { x: 1500, y: 900 }
    const c = clampMeshNodes(m, FRAME)
    // x stops at the frame; y stops at the row below it, which is nearer than
    // the frame's bottom edge (the row below sits at y = 410).
    expect(c.nodes[2]).toEqual({ x: 1000, y: 410 })
  })

  it('refuses to let a dragged node cross its neighbours', () => {
    const m = meshFromQuad(q, 3, 3)
    const rowAbove = m.nodes[1].y
    const rowBelow = m.nodes[2 * 3 + 1].y
    m.nodes[4] = { x: -50, y: 9000 } // centre node, pushed past both neighbours
    const c = clampMeshNodes(m, FRAME)
    expect(c.nodes[4].x).toBe(0) // frame clamp on x is unobstructed
    expect(c.nodes[4].y).toBeLessThanOrEqual(FRAME.h)
    expect(c.nodes[4].y).toBeGreaterThanOrEqual(rowAbove) // never above the row above it

    // The row is swept left to right, so the *earlier* neighbour yields rather
    // than the dragged node: it is clamped to 0 as well, and the row reads
    // (0, 0, 890) - a collapsed edge, never a left-to-right fold. The pin the
    // user dropped stays where the user dropped it.
    expect(node(c, 0, 1).x).toBe(0)
    expect(node(c, 0, 1).x).toBeLessThanOrEqual(node(c, 1, 1).x)
    expect(node(c, 1, 1).x).toBeLessThanOrEqual(node(c, 2, 1).x)

    // Downwards the node was swept *before* the row below it, so here the
    // neighbour that wins is the later one: the drag stops at the row below
    // (680), not at the frame's bottom edge (800).
    expect(c.nodes[4].y).toBe(rowBelow)
  })

  it('stops a node dragged rightwards at its right neighbour, not the frame', () => {
    const m = meshFromQuad(q, 3, 3)
    const right = m.nodes[5].x // 890, inside the 1000px frame
    m.nodes[4] = { x: 2000, y: 390 }
    const c = clampMeshNodes(m, FRAME)
    expect(c.nodes[4].x).toBe(right)
    expect(c.nodes[5].x).toBe(right) // the neighbour itself never moves
  })

  it('leaves a valid mesh untouched', () => {
    const m = meshFromQuad(q, 3, 3)
    m.nodes[5] = { x: 640, y: 420 } // legal: every row and column stays ordered
    expect(clampMeshNodes(m, FRAME)).toEqual(m)
  })

  it('allows a collapsed edge without pushing it apart', () => {
    // "May land exactly on a neighbour": a zero-width cell is a degenerate
    // patch and must survive a second clamp unchanged.
    const m = meshFromQuad(q, 3, 3)
    m.nodes[4] = { x: m.nodes[3].x, y: 390 }
    expect(clampMeshNodes(m, FRAME)).toEqual(m)
  })

  it('is idempotent', () => {
    const m = meshFromQuad(q, 4, 4)
    m.nodes[5] = { x: -400, y: 2000 }
    m.nodes[6] = { x: 3000, y: 200 }
    m.nodes[9] = { x: 100, y: -900 }
    const once = clampMeshNodes(m, FRAME)
    // The drags above are violent enough that a single pass has to move several
    // nodes; a second pass must not move any of them again.
    expect(once).not.toEqual(m)
    expect(clampMeshNodes(once, FRAME)).toEqual(once)
  })

  it('leaves every row and column in order, whatever it was given', () => {
    const m = meshFromQuad(q, 5, 5)
    m.nodes[3 * 5 + 2] = { x: 1000, y: -100 } // interior node, both axes crossed
    const c = clampMeshNodes(m, FRAME)
    for (let row = 0; row < c.rows; row += 1) {
      for (let col = 1; col < c.cols; col += 1) {
        expect(node(c, col, row).x).toBeGreaterThanOrEqual(node(c, col - 1, row).x)
      }
    }
    for (let col = 0; col < c.cols; col += 1) {
      for (let row = 1; row < c.rows; row += 1) {
        expect(node(c, col, row).y).toBeGreaterThanOrEqual(node(c, col, row - 1).y)
      }
    }
    for (const p of c.nodes) {
      expect(p.x).toBeGreaterThanOrEqual(0)
      expect(p.x).toBeLessThanOrEqual(FRAME.w)
      expect(p.y).toBeGreaterThanOrEqual(0)
      expect(p.y).toBeLessThanOrEqual(FRAME.h)
    }
  })

  it('does not mutate the mesh it was given', () => {
    const m = meshFromQuad(q, 3, 3)
    m.nodes[4] = { x: -50, y: 9000 }
    const snapshot = m.nodes.map((p) => ({ x: p.x, y: p.y }))
    clampMeshNodes(m, FRAME)
    expect(m.nodes).toEqual(snapshot)
  })
})
