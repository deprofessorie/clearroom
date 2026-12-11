/**
 * Homography: four pinned corners to one projective transform.
 *
 * `homographyFromUnitSquare` solves for the 3x3 matrix that maps the unit
 * square onto a quad, pinning `H[8] = 1`: eight equations, eight unknowns.
 *
 * Two decisions carry the weight here:
 *
 * - **Normalisation.** Both point sets are translated to their centroid and
 *   scaled to mean distance `sqrt(2)` before solving, and the result is
 *   denormalised afterwards. The brief requires it, and it is what lets the
 *   pivot floor below be read as a dimensionless number: every entry fed to
 *   the elimination is O(1) whatever the image scale. Measured on the test
 *   quad, an unnormalised solve of this unit-square-to-pixels system is
 *   already accurate to ~1e-13 px (the domain is the unit square, so half the
 *   normalisation is built in), and the two agree to within a factor of two;
 *   the split only becomes visible at coordinates beyond about 1e13 px, which
 *   no real image reaches. The guarantee therefore rests on normalisation,
 *   not on the test that happens to pass either way. With it the corners land
 *   inside the 1e-3 px tolerance with room to spare.
 *
 * - **`null`, never `NaN`.** A collinear or coincident quad leaves the system
 *   singular; it is refused because the *pivots vanish*, not because a shape
 *   was special-cased. `NaN` is checked at the exit too, so no caller ever
 *   receives a matrix it would propagate to a blank render.
 *
 * Pure arithmetic, no globals, no DOM: the same quad always yields the same
 * matrix, bit for bit, so two images can be rendered concurrently.
 */

import type { Mat3, Pt, Quad } from '../types'

/**
 * Floor for a pivot or for a normalised determinant. Both are compared against
 * quantities made dimensionless first: the 8x8 system is solved in normalised
 * coordinates whose entries are O(1), and `invertH` divides the determinant by
 * `||M||^3`. An absolute floor on a raw pixel-space quantity would mean a
 * different thing at every image scale.
 */
const EPSILON = 1e-12

/** The corners of the domain square, clockwise from top-left. */
const UNIT_SQUARE: Quad = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
]

/**
 * A similarity that maps a point set to centroid-at-origin, mean-distance
 * `sqrt(2)`: `[scale, 0, -scale*cx, 0, scale, -scale*cy, 0, 0, 1]`.
 */
type Similarity = { scale: number; cx: number; cy: number }

/** Hartley normalisation parameters for one point set. */
function similarityOf(points: readonly Pt[]): Similarity {
  let cx = 0
  let cy = 0
  for (const p of points) {
    cx += p.x
    cy += p.y
  }
  cx /= points.length
  cy /= points.length

  let meanDistance = 0
  for (const p of points) meanDistance += Math.hypot(p.x - cx, p.y - cy)
  meanDistance /= points.length

  // A coincident cluster has mean distance 0; the resulting infinity then
  // makes the pivots non-finite, so the solver refuses it on its own terms.
  return { scale: Math.SQRT2 / meanDistance, cx, cy }
}

function toMatrix({ scale, cx, cy }: Similarity): Mat3 {
  return [scale, 0, -scale * cx, 0, scale, -scale * cy, 0, 0, 1]
}

/** Applies a similarity to one point, without going through a 3x3 product. */
function normalisePoint({ scale, cx, cy }: Similarity, p: Pt): Pt {
  return { x: scale * (p.x - cx), y: scale * (p.y - cy) }
}

/** Exact inverse of a similarity: `[1/scale, 0, cx, 0, 1/scale, cy, 0, 0, 1]`. */
function invertSimilarity({ scale, cx, cy }: Similarity): Mat3 {
  const inverse = 1 / scale
  return [inverse, 0, cx, 0, inverse, cy, 0, 0, 1]
}

/** Row-major product `a * b`. */
function mul3(a: Mat3, b: Mat3): Mat3 {
  const out: Mat3 = [0, 0, 0, 0, 0, 0, 0, 0, 0]
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 3; c += 1) {
      out[r * 3 + c] =
        a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]
    }
  }
  return out
}

/** True only when all nine entries are real, finite numbers. */
function isFiniteMat(m: Mat3): boolean {
  for (const value of m) if (!Number.isFinite(value)) return false
  return true
}

/**
 * Applies a matrix to a point in homogeneous coordinates, dividing out `w`.
 *
 * For a non-degenerate quad the vanishing line `w = 0` lies outside the
 * photographed page, so any `(u, v)` inside the unit square has a non-zero
 * denominator and lands at a finite point.
 */
export function applyH(m: Mat3, u: number, v: number): Pt {
  const w = m[6] * u + m[7] * v + m[8]
  return {
    x: (m[0] * u + m[1] * v + m[2]) / w,
    y: (m[3] * u + m[4] * v + m[5]) / w,
  }
}

/**
 * Solves an 8x8 system by Gaussian elimination with partial pivoting.
 *
 * `rows` holds eight rows of eight coefficients plus the right-hand side.
 * Returns `null` as soon as a pivot falls below `EPSILON` — that is the one
 * test for singularity, and the reason a collinear quad is rejected: its
 * equations are linearly dependent, so an elimination column has nothing left
 * to pivot on.
 */
function solve8(rows: number[][]): Mat3 | null {
  for (let col = 0; col < 8; col += 1) {
    let pivotRow = col
    for (let row = col + 1; row < 8; row += 1) {
      if (Math.abs(rows[row][col]) > Math.abs(rows[pivotRow][col])) pivotRow = row
    }

    // Written as a negated `>` so that a NaN pivot also fails here.
    if (!(Math.abs(rows[pivotRow][col]) > EPSILON)) return null

    if (pivotRow !== col) {
      const swap = rows[col]
      rows[col] = rows[pivotRow]
      rows[pivotRow] = swap
    }

    const pivot = rows[col][col]
    for (let row = col + 1; row < 8; row += 1) {
      const factor = rows[row][col] / pivot
      if (factor === 0) continue
      for (let c = col; c < 9; c += 1) rows[row][c] -= factor * rows[col][c]
    }
  }

  const solution = [0, 0, 0, 0, 0, 0, 0, 0]
  for (let row = 7; row >= 0; row -= 1) {
    let sum = rows[row][8]
    for (let c = row + 1; c < 8; c += 1) sum -= rows[row][c] * solution[c]
    solution[row] = sum / rows[row][row]
  }

  return [
    solution[0],
    solution[1],
    solution[2],
    solution[3],
    solution[4],
    solution[5],
    solution[6],
    solution[7],
    1,
  ]
}

/**
 * The homography taking `(0,0) -> q[0]`, `(1,0) -> q[1]`, `(1,1) -> q[2]`,
 * `(0,1) -> q[3]`, or `null` when the quad is degenerate.
 */
export function homographyFromUnitSquare(q: Quad): Mat3 | null {
  const source = similarityOf(UNIT_SQUARE)
  const target = similarityOf(q)
  const fromSource = toMatrix(source)

  const normalised = q.map((p) => normalisePoint(target, p))
  const square = UNIT_SQUARE.map((p) => normalisePoint(source, p))

  // Each correspondence (u,v) -> (x,y) gives two rows, with the unknowns
  // ordered [a, b, c, d, e, f, g, h] and i fixed at 1:
  //   a*u + b*v + c            - g*u*x - h*v*x = x
  //             d*u + e*v + f  - g*u*y - h*v*y = y
  const rows: number[][] = []
  for (let k = 0; k < 4; k += 1) {
    const { x: u, y: v } = square[k]
    const { x, y } = normalised[k]
    rows.push([u, v, 1, 0, 0, 0, -u * x, -v * x, x])
    rows.push([0, 0, 0, u, v, 1, -u * y, -v * y, y])
  }

  const solved = solve8(rows)
  if (solved === null) return null

  // Undo both normalisations. The last entry stays exactly 1 because all
  // three factors of the product have a bottom-right entry of 1.
  const h = mul3(mul3(invertSimilarity(target), solved), fromSource)
  if (!isFiniteMat(h)) return null

  // A quad with two pins on the same spot still satisfies all eight corner
  // equations, but only with a singular matrix: the edge between those pins
  // collapses to a point and the whole square folds onto it. The corner
  // equations cannot see that, so the map is required to be invertible, and
  // `invertH` is the single place that threshold is defined.
  return invertH(h) === null ? null : h
}

/**
 * The inverse of `m` via its adjugate, or `null` when `m` is too close to
 * singular to invert.
 *
 * The guard is applied to the determinant *relative* to `||M||^3` (Frobenius
 * norm), which is scale-free. A raw determinant is not a usable test here: a
 * unit-square-to-pixels homography has `|det| ~ 1e6`, so a bare `|det| < 1e-12`
 * would only ever catch an exactly zero determinant.
 */
export function invertH(m: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, h, i] = m

  const cofactorA = e * i - f * h
  const cofactorB = -(d * i - f * g)
  const cofactorC = d * h - e * g
  const determinant = a * cofactorA + b * cofactorB + c * cofactorC

  const norm = Math.sqrt(
    a * a + b * b + c * c + d * d + e * e + f * f + g * g + h * h + i * i,
  )
  // Negated `>` so a NaN or infinite determinant is refused as well.
  if (!(Math.abs(determinant) > EPSILON * norm * norm * norm)) return null

  const adjugate: Mat3 = [
    cofactorA,
    c * h - b * i,
    b * f - c * e,
    cofactorB,
    a * i - c * g,
    c * d - a * f,
    cofactorC,
    b * g - a * h,
    a * e - b * d,
  ]

  const inverse: Mat3 = [0, 0, 0, 0, 0, 0, 0, 0, 0]
  for (let k = 0; k < 9; k += 1) inverse[k] = adjugate[k] / determinant

  return isFiniteMat(inverse) ? inverse : null
}
