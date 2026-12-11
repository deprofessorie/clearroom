import { describe, expect, it } from 'vitest'
import { edgesFromQuad } from '../../src/core/geometry/coons'
import { meshFromQuad } from '../../src/core/geometry/mesh'
import { samplerFor } from '../../src/core/geometry/warp'
import type { Quad, WarpModel } from '../../src/core/types'
import { bez, diagonalCrossing, expectPt, lerp2 } from '../helpers'

// A photographed page, clockwise from top-left, at the same pixel scale as the
// homography, Coons and mesh tests. It is deliberately *not* a parallelogram:
// a homography and the bilinear map differ in the interior for every other
// shape, which is what lets the centre test below catch a bilinear corners
// model dressed up as a projective one.
const q: Quad = [
  { x: 100, y: 80 },
  { x: 900, y: 120 },
  { x: 880, y: 700 },
  { x: 60, y: 660 },
]

// The one family of quads on which the homography is affine and therefore
// agrees with `lerp2` everywhere. Used to show that the corner sampler matches
// the bilinear mean when - and only when - the geometry makes the two the same
// map, rather than by accident at every centre.
const parallelogram: Quad = [
  { x: 100, y: 80 },
  { x: 900, y: 120 },
  { x: 860, y: 740 },
  { x: 60, y: 700 },
]

// Four pins dragged onto one straight line: the homography solver refuses this
// quad, so `samplerFor` has to serve a finite image-space fallback instead of
// letting a null matrix turn the render blank.
const flatQuad: Quad = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 20, y: 0 },
  { x: 5, y: 0 },
]

describe('samplerFor', () => {
  it('serves all three models through one sampler, and hits the corners', () => {
    const models: WarpModel[] = [
      { kind: 'corners', quad: q },
      { kind: 'curved', edges: edgesFromQuad(q) },
      { kind: 'grid', mesh: meshFromQuad(q, 4, 4) },
    ]
    // Every model is sampled at all four corners. A loop that only checked one
    // of them, or checked only one model, would pass with the other two stuck
    // at the wrong corner of the unit square.
    for (const m of models) {
      const s = samplerFor(m).sample
      expectPt(s(0, 0), q[0])
      expectPt(s(1, 0), q[1])
      expectPt(s(1, 1), q[2])
      expectPt(s(0, 1), q[3])
    }
  })

  it('puts the projective centre where a homography puts it', () => {
    // The centre of a general quad is NOT the bilinear mean: a homography sends
    // (0.5, 0.5) to the crossing of the diagonals. Asserting the bilinear mean
    // here would pass a bilinear implementation off as a projective one, which
    // is the exact bug this test exists to prevent.
    const s = samplerFor({ kind: 'corners', quad: q }).sample
    const centre = diagonalCrossing(q)

    // The reference has to be far enough from the bilinear mean for a mismatch
    // to be visible above the solver's own error. On this quad the two are
    // ~3.6 px apart, so a bilinear sampler misses by thousands of tolerances.
    const bilinear = lerp2(q, 0.5, 0.5)
    expect(Math.hypot(centre.x - bilinear.x, centre.y - bilinear.y)).toBeGreaterThan(1)

    expectPt(s(0.5, 0.5), centre, 1e-6)

    // On a parallelogram the homography is affine, so here - and only here -
    // the projective centre is also the bilinear mean.
    const p = samplerFor({ kind: 'corners', quad: parallelogram }).sample
    expectPt(p(0.5, 0.5), diagonalCrossing(parallelogram), 1e-6)
    expectPt(p(0.5, 0.5), lerp2(parallelogram, 0.5, 0.5), 1e-6)
  })

  it('falls back to a finite sample over the quad bounding box when the corners are degenerate', () => {
    const { sample, warnings } = samplerFor({ kind: 'corners', quad: flatQuad })
    expect(warnings.map((w) => w.code)).toContain('degenerateQuad')

    // All four corners, not just the centre: the flat quad's box has zero
    // height, and an unguarded division would put NaN or Infinity there.
    const corners = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0.5, 0.5],
    ] as const
    for (const [u, v] of corners) {
      const p = sample(u, v)
      expect(Number.isFinite(p.x), `x at (${u}, ${v})`).toBe(true)
      expect(Number.isFinite(p.y), `y at (${u}, ${v})`).toBe(true)
    }

    // Not a placeholder: the fallback spans the quad's real bounding box
    // (x from 0 to 20, y collapsed to 0).
    expectPt(sample(0, 0), { x: 0, y: 0 })
    expectPt(sample(0.5, 0.5), { x: 10, y: 0 })
    expectPt(sample(1, 1), { x: 20, y: 0 })

    // A quad pinched onto one point has zero extent on both axes; it must
    // still answer with a finite point rather than 0/0.
    const pinch: Quad = [
      { x: 5, y: 5 },
      { x: 5, y: 5 },
      { x: 5, y: 5 },
      { x: 5, y: 5 },
    ]
    expectPt(samplerFor({ kind: 'corners', quad: pinch }).sample(0.37, 0.61), { x: 5, y: 5 })

    // The homography also returns null for a non-finite pin. The fallback may
    // not have a usable box then, but its output still has to be finite.
    const nanQuad: Quad = [q[0], { x: Number.NaN, y: q[1].y }, q[2], q[3]]
    const nanSample = samplerFor({ kind: 'corners', quad: nanQuad }).sample
    for (const [u, v] of corners) {
      const p = nanSample(u, v)
      expect(Number.isFinite(p.x), `x at (${u}, ${v})`).toBe(true)
      expect(Number.isFinite(p.y), `y at (${u}, ${v})`).toBe(true)
    }
  })

  it('creates a fresh warnings array for every call', () => {
    // Two images render concurrently. A warning raised for one must not appear
    // on the other, so the array is owned by the call and never hoisted.
    const degenerate = samplerFor({ kind: 'corners', quad: flatQuad })
    const valid = samplerFor({ kind: 'corners', quad: q })
    expect(degenerate.warnings).not.toBe(valid.warnings)
    expect(valid.warnings).toHaveLength(0)
    expect(degenerate.warnings).toHaveLength(1)
    expect(degenerate.warnings).not.toBe(samplerFor({ kind: 'corners', quad: flatQuad }).warnings)
  })

  it('lets a bowed Coons edge through the curved model', () => {
    // Hitting the corners alone would also pass for a bilinear stand-in; the
    // bowed edge proves the curved model is actually served by the Coons patch.
    const edges = edgesFromQuad(q)
    edges.top[1] = { x: 500, y: 20 }
    const s = samplerFor({ kind: 'curved', edges }).sample
    expectPt(s(0.5, 0), bez(edges.top, 0.5), 1e-6)
    expectPt(s(0.25, 0), bez(edges.top, 0.25), 1e-6)
  })

  it('lets a dragged node through the grid model', () => {
    // Likewise for the mesh: the corner pins are unchanged, so only an
    // interior sample can tell the Catmull-Rom surface from the bilinear lattice.
    const mesh = meshFromQuad(q, 3, 3)
    mesh.nodes[1 * 3 + 1] = { x: 400, y: 350 }
    expectPt(samplerFor({ kind: 'grid', mesh }).sample(0.5, 0.5), { x: 400, y: 350 }, 1e-6)
  })
})
