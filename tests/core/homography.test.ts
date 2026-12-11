import { describe, expect, it } from 'vitest'
import { applyH, homographyFromUnitSquare, invertH } from '../../src/core/geometry/homography'
import type { Mat3, Quad } from '../../src/core/types'
import { expectPt } from '../helpers'

// A real photographed-page quad, clockwise from top-left, at pixel
// coordinates around 1000. The 1e-3 px corner tolerance is tight in absolute
// terms, but it is a correctness check, not a conditioning check: a
// normalised and an unnormalised solve of this quad both land within ~1e-13 px
// of the corners, so this test passes either way. Normalisation is still the
// required construction and is what keeps the solver's absolute pivot floor
// dimensionless; see the module header.
const q: Quad = [
  { x: 100, y: 80 },
  { x: 900, y: 120 },
  { x: 880, y: 700 },
  { x: 60, y: 660 },
]

describe('homographyFromUnitSquare', () => {
  it('maps the unit square onto the quad', () => {
    const h = homographyFromUnitSquare(q)!
    expectPt(applyH(h, 0, 0), q[0])
    expectPt(applyH(h, 1, 0), q[1])
    expectPt(applyH(h, 1, 1), q[2])
    expectPt(applyH(h, 0, 1), q[3])
  })

  it('round-trips through its inverse within 1e-6', () => {
    const h = homographyFromUnitSquare(q)!
    const p = applyH(h, 0.37, 0.62)
    const back = applyH(invertH(h)!, p.x, p.y)
    expect(back.x).toBeCloseTo(0.37, 6)
    expect(back.y).toBeCloseTo(0.62, 6)
  })

  it('returns null for a degenerate quad instead of NaN', () => {
    const flat: Quad = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
      { x: 5, y: 0 },
    ]
    expect(homographyFromUnitSquare(flat)).toBeNull()
  })

  it('returns null when two pins are dragged onto each other', () => {
    // The eight corner equations still have a unique solution here — the
    // system does not lose a rank — but that solution is a singular matrix
    // which folds the whole square onto one point. Only an invertibility check
    // can see this; the corner equations cannot.
    const pinched: Quad = [q[0], q[0], q[2], q[3]]
    expect(homographyFromUnitSquare(pinched)).toBeNull()
  })

  it('returns null for a NaN corner instead of a NaN matrix', () => {
    // A coordinate that came out of a division by zero upstream must be
    // refused here, not turned into a matrix of NaN.
    const nanCorner: Quad = [q[0], { x: Number.NaN, y: q[1].y }, q[2], q[3]]
    expect(homographyFromUnitSquare(nanCorner)).toBeNull()
  })

  it('accepts a thin receipt-shaped quad rather than calling it degenerate', () => {
    // 800 px wide and 2 px tall: an extreme but real aspect (`receipt`), and
    // the counterexample class for the invertibility requirement. A guard that
    // rejected this would break genuine receipts.
    const strip: Quad = [
      { x: 100, y: 100 },
      { x: 900, y: 100 },
      { x: 900, y: 102 },
      { x: 100, y: 102 },
    ]
    const h = homographyFromUnitSquare(strip)
    expect(h).not.toBeNull()
    expectPt(applyH(h!, 0, 0), strip[0])
    expectPt(applyH(h!, 1, 1), strip[2])
  })
})

/** The same page quad at `s` times its size, so one shape is exercised at many scales. */
const scaled = (s: number): Quad => [
  { x: 100 * s, y: 80 * s },
  { x: 900 * s, y: 120 * s },
  { x: 880 * s, y: 700 * s },
  { x: 60 * s, y: 660 * s },
]

describe('invertH', () => {
  it('returns null for a singular matrix instead of an infinity-filled one', () => {
    // Third row is three times the first, so the determinant is exactly 0.
    const singular: Mat3 = [1, 2, 3, 4, 5, 6, 3, 6, 9]
    expect(invertH(singular)).toBeNull()
  })

  it('returns null for the all-zero matrix', () => {
    const zero: Mat3 = [0, 0, 0, 0, 0, 0, 0, 0, 0]
    expect(invertH(zero)).toBeNull()
  })

  it('returns null for a matrix containing NaN or Infinity', () => {
    const withNaN: Mat3 = [1, 0, 0, 0, Number.NaN, 0, 0, 0, 1]
    const withInfinity: Mat3 = [1, 0, 0, 0, Number.POSITIVE_INFINITY, 0, 0, 0, 1]
    expect(invertH(withNaN)).toBeNull()
    expect(invertH(withInfinity)).toBeNull()
  })

  it('inverts a valid homography at 10 px and at 5000 px', () => {
    // The same page shape at two very different image scales — s = 0.01 gives
    // a ~10 px page, s = 5 a ~5000 px page — so the threshold must not be
    // tuned to one size. Both must invert *and* round-trip, so a non-null
    // return alone cannot carry the test.
    for (const s of [0.01, 5]) {
      const h = homographyFromUnitSquare(scaled(s))
      expect(h, `homography at scale ${s}`).not.toBeNull()
      const inv = invertH(h!)
      expect(inv, `inverse at scale ${s}`).not.toBeNull()

      const p = applyH(h!, 0.37, 0.62)
      const back = applyH(inv!, p.x, p.y)
      expect(back.x, `x at scale ${s}`).toBeCloseTo(0.37, 6)
      expect(back.y, `y at scale ${s}`).toBeCloseTo(0.62, 6)
    }
  })
})
