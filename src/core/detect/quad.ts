import type { Quad } from '../types'
import { detectEdges, type EdgeResult } from './edges'

export type DetectResult = { quad: Quad; confidence: number }

type P = { x: number; y: number }

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))

function sub(a: P, b: P): P {
  return { x: a.x - b.x, y: a.y - b.y }
}

function dot(a: P, b: P): number {
  return a.x * b.x + a.y * b.y
}

function cross(a: P, b: P): number {
  return a.x * b.y - a.y * b.x
}

function len(a: P): number {
  return Math.hypot(a.x, a.y)
}

function dist(a: P, b: P): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function polygonArea(points: readonly P[]): number {
  let area = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    area += a.x * b.y - b.x * a.y
  }
  return Math.abs(area) / 2
}

function perimeter(points: readonly P[]): number {
  let p = 0
  for (let i = 0; i < points.length; i++) p += dist(points[i], points[(i + 1) % points.length])
  return p
}

function isDegenerateData(data: ImageData): boolean {
  return !data || data.width <= 0 || data.height <= 0 || data.data.length === 0
}

// Moore-neighbor boundary tracing. Returns ordered boundary points in image coords (pixel centers).
function traceBoundary(labels: Int32Array, w: number, h: number, label: number): P[] {
  let start = -1
  for (let y = 0; y < h && start === -1; y++) {
    for (let x = 0; x < w; x++) {
      if (labels[y * w + x] === label) {
        start = y * w + x
        break
      }
    }
  }
  if (start === -1) return []

  // 8-neighborhood in clockwise order starting from "west" backtrack for a left-to-right scan hit.
  // Directions: E, SE, S, SW, W, NW, N, NE
  const dx = [1, 1, 0, -1, -1, -1, 0, 1]
  const dy = [0, 1, 1, 1, 0, -1, -1, -1]

  const sx = start % w
  const sy = Math.floor(start / w)
  const boundary: P[] = []
  let cx = sx
  let cy = sy
  // backtrack direction: we came from west (entered while scanning right)
  let dir = 4 // index of W in the dirs above

  const maxSteps = w * h * 4
  for (let step = 0; step < maxSteps; step++) {
    boundary.push({ x: cx, y: cy })
    // search neighbors clockwise starting from backtrack+1
    let found = false
    const startDir = (dir + 1) % 8
    for (let i = 0; i < 8; i++) {
      const d = (startDir + i) % 8
      const nx = cx + dx[d]
      const ny = cy + dy[d]
      if (nx >= 0 && nx < w && ny >= 0 && ny < h && labels[ny * w + nx] === label) {
        // backtrack is opposite of d
        cx = nx
        cy = ny
        dir = (d + 4) % 8
        found = true
        break
      }
    }
    if (!found) break // isolated pixel
    if (cx === sx && cy === sy) break
    if (boundary.length > 1 && cx === boundary[0].x && cy === boundary[0].y) {
      // closed
      break
    }
  }

  return boundary
}

function perpendicularDistance(p: P, a: P, b: P): number {
  const ab = sub(b, a)
  const denom = len(ab)
  if (denom < 1e-9) return dist(p, a)
  return Math.abs(cross(ab, sub(p, a))) / denom
}

function rdp(points: readonly P[], epsilon: number): P[] {
  if (points.length < 3) return points.slice()
  // find point with max distance
  let maxD = 0
  let index = 0
  const end = points.length - 1
  for (let i = 1; i < end; i++) {
    const d = perpendicularDistance(points[i], points[0], points[end])
    if (d > maxD) {
      maxD = d
      index = i
    }
  }
  if (maxD > epsilon) {
    const left = rdp(points.slice(0, index + 1), epsilon)
    const right = rdp(points.slice(index), epsilon)
    return left.slice(0, -1).concat(right)
  }
  return [points[0], points[end]]
}

function closedRdp(points: readonly P[], epsilon: number): P[] {
  if (points.length < 4) return points.slice()
  // For a closed contour, split at the two farthest-apart points to avoid missing a corner at the seam.
  let maxDist = -1
  let splitA = 0
  let splitB = Math.floor(points.length / 2)
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const d = dist(points[i], points[j])
      if (d > maxDist) {
        maxDist = d
        splitA = i
        splitB = j
      }
    }
  }

  const chain1: P[] = []
  for (let i = splitA; i <= splitB; i++) chain1.push(points[i])
  const chain2: P[] = []
  for (let i = splitB; i < points.length; i++) chain2.push(points[i])
  for (let i = 0; i <= splitA; i++) chain2.push(points[i])

  const simp1 = rdp(chain1, epsilon)
  const simp2 = rdp(chain2, epsilon)
  const merged = simp1.slice(0, -1).concat(simp2.slice(0, -1))

  // Remove near-duplicate adjacent points (can happen at split seam)
  const cleaned: P[] = []
  for (const p of merged) {
    if (cleaned.length === 0 || dist(cleaned[cleaned.length - 1], p) > 1e-3) cleaned.push(p)
  }
  if (cleaned.length > 1 && dist(cleaned[0], cleaned[cleaned.length - 1]) < 1e-3) cleaned.pop()
  return cleaned
}

function isConvex(quad: readonly P[]): boolean {
  if (quad.length !== 4) return false
  let sign = 0
  for (let i = 0; i < 4; i++) {
    const a = quad[i]
    const b = quad[(i + 1) % 4]
    const c = quad[(i + 2) % 4]
    const z = cross(sub(b, a), sub(c, b))
    if (Math.abs(z) < 1e-9) return false
    const s = z > 0 ? 1 : -1
    if (sign === 0) sign = s
    else if (s !== sign) return false
  }
  return true
}

function interiorAngle(prev: P, cur: P, next: P): number {
  const v1 = sub(prev, cur)
  const v2 = sub(next, cur)
  const d = len(v1) * len(v2)
  if (d < 1e-9) return 0
  const c = Math.max(-1, Math.min(1, dot(v1, v2) / d))
  return (Math.acos(c) * 180) / Math.PI
}

function anglesOk(quad: readonly P[]): boolean {
  for (let i = 0; i < 4; i++) {
    const prev = quad[(i + 3) % 4]
    const cur = quad[i]
    const next = quad[(i + 1) % 4]
    const a = interiorAngle(prev, cur, next)
    if (a < 30 || a > 150) return false
  }
  return true
}

function ensureClockwise(points: P[]): P[] {
  // positive signed area in screen coords = clockwise
  let area = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    area += a.x * b.y - b.x * a.y
  }
  if (area < 0) return points.slice().reverse()
  return points.slice()
}

function normalizeFromOrigin(points: P[]): P[] {
  let best = 0
  let bestD = Infinity
  for (let i = 0; i < points.length; i++) {
    const d = points[i].x * points[i].x + points[i].y * points[i].y
    if (d < bestD) {
      bestD = d
      best = i
    }
  }
  return points.slice(best).concat(points.slice(0, best))
}

function fitLineLeastSquares(points: readonly P[]): { a: number; b: number; c: number } | null {
  // Fit ax + by + c = 0 with (a,b) unit. Use PCA.
  if (points.length < 2) return null
  let mx = 0
  let my = 0
  for (const p of points) {
    mx += p.x
    my += p.y
  }
  mx /= points.length
  my /= points.length
  let sxx = 0
  let syy = 0
  let sxy = 0
  for (const p of points) {
    const dx = p.x - mx
    const dy = p.y - my
    sxx += dx * dx
    syy += dy * dy
    sxy += dx * dy
  }
  // smallest eigenvector of covariance [[sxx,sxy],[sxy,syy]]
  // angle of principal axis
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy)
  // principal direction (cos theta, sin theta), normal is perpendicular
  const nx = -Math.sin(theta)
  const ny = Math.cos(theta)
  // normal equation: nx*x + ny*y - (nx*mx + ny*my) = 0
  const c = -(nx * mx + ny * my)
  return { a: nx, b: ny, c }
}

function intersectLines(
  l1: { a: number; b: number; c: number },
  l2: { a: number; b: number; c: number },
): P | null {
  const det = l1.a * l2.b - l2.a * l1.b
  if (Math.abs(det) < 1e-8) return null
  return {
    x: (l1.b * l2.c - l2.b * l1.c) / det,
    y: (l2.a * l1.c - l1.a * l2.c) / det,
  }
}

function refineCorners(corners: P[], boundary: P[], radius: number): P[] {
  if (boundary.length < 20) return corners
  // For each corner find nearest boundary index
  const cornerIdxs = corners.map((c) => {
    let best = 0
    let bestD = Infinity
    for (let i = 0; i < boundary.length; i++) {
      const d = dist(c, boundary[i])
      if (d < bestD) {
        bestD = d
        best = i
      }
    }
    return best
  })

  const refined: P[] = []
  for (let i = 0; i < 4; i++) {
    const cur = corners[i]
    const idx = cornerIdxs[i]
    const prevIdx = cornerIdxs[(i + 3) % 4]
    const nextIdx = cornerIdxs[(i + 1) % 4]

    // collect points on boundary within radius of corner, on the "incoming" side and "outgoing" side
    const incoming: P[] = []
    const outgoing: P[] = []

    // walk backward from idx toward prevIdx
    const n = boundary.length
    for (let step = 0; step < n; step++) {
      const j = (idx - step + n * 2) % n
      const p = boundary[j]
      if (dist(p, cur) <= radius) {
        // make sure we are not past the prev corner's neighborhood
        if (step > 0 && j === prevIdx) break
        incoming.push(p)
      } else if (step > 2) break
      // if we've crossed into previous corner region, stop
      if (step > 5 && dist(p, corners[(i + 3) % 4]) < dist(p, cur)) break
    }

    // walk forward from idx toward nextIdx
    for (let step = 0; step < n; step++) {
      const j = (idx + step) % n
      const p = boundary[j]
      if (dist(p, cur) <= radius) {
        if (step > 0 && j === nextIdx) break
        outgoing.push(p)
      } else if (step > 2) break
      if (step > 5 && dist(p, corners[(i + 1) % 4]) < dist(p, cur)) break
    }

    const l1 = fitLineLeastSquares(incoming)
    const l2 = fitLineLeastSquares(outgoing)
    if (l1 && l2) {
      const inter = intersectLines(l1, l2)
      if (inter && dist(inter, cur) < radius * 2) {
        refined.push(inter)
        continue
      }
    }
    refined.push(cur)
  }
  return refined
}

function edgeSupport(boundary: readonly P[], quad: readonly P[]): number {
  // fraction of boundary points that lie close to some quad edge
  if (boundary.length === 0) return 0
  const quadPerim = perimeter(quad)
  const tol = Math.max(2, quadPerim * 0.015)
  let good = 0
  for (const p of boundary) {
    let best = Infinity
    for (let i = 0; i < 4; i++) {
      const a = quad[i]
      const b = quad[(i + 1) % 4]
      best = Math.min(best, perpendicularDistance(p, a, b))
    }
    if (best <= tol) good++
  }
  return good / boundary.length
}

function angleRegularity(quad: readonly P[]): number {
  let sum = 0
  for (let i = 0; i < 4; i++) {
    const prev = quad[(i + 3) % 4]
    const cur = quad[i]
    const next = quad[(i + 1) % 4]
    const a = interiorAngle(prev, cur, next)
    sum += Math.abs(a - 90)
  }
  const meanDev = sum / 4
  return clamp01(1 - meanDev / 60)
}

function coverageScore(coverage: number): number {
  // coverage is 0..1. Sweet spot around 0.2-0.8; penalize near edges of allowed range.
  if (coverage < 0.2 || coverage > 0.95) return 0
  // peak at 0.5, gentle falloff
  const d = Math.abs(coverage - 0.5)
  return clamp01(1 - d * 0.4)
}

function computeConfidence(coverage: number, straightness: number, angles: number): number {
  const c = 0.35 * coverageScore(coverage) + 0.4 * straightness + 0.25 * angles
  return clamp01(c)
}

function insetQuad(quad: P[], amount: number): P[] {
  const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4
  const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4
  return quad.map((p) => {
    const dx = cx - p.x
    const dy = cy - p.y
    const d = Math.hypot(dx, dy)
    if (d < 1e-6) return p
    return { x: p.x + (dx / d) * amount, y: p.y + (dy / d) * amount }
  })
}

function selectBestComponent(result: EdgeResult): { boundary: P[]; enclosedArea: number } | null {
  const { labels, components, width, height } = result
  const frameArea = width * height
  let best: { boundary: P[]; enclosedArea: number; score: number } | null = null

  // Sort by pixel area desc to try promising ones first
  const sorted = components.slice().sort((a, b) => b.area - a.area)
  for (const comp of sorted) {
    if (comp.area < 20) continue
    const boundary = traceBoundary(labels, width, height, comp.label)
    if (boundary.length < 20) continue
    const enclosed = polygonArea(boundary)
    const coverage = enclosed / frameArea
    if (coverage < 0.2 || coverage > 0.95) continue
    const score = enclosed
    if (!best || score > best.score) {
      best = { boundary, enclosedArea: enclosed, score }
    }
  }
  return best ? { boundary: best.boundary, enclosedArea: best.enclosedArea } : null
}

function dedupeConsecutive(points: readonly P[], eps = 0.5): P[] {
  if (points.length === 0) return []
  const out: P[] = [points[0]]
  for (let i = 1; i < points.length; i++) {
    if (dist(points[i], out[out.length - 1]) > eps) out.push(points[i])
  }
  while (out.length > 1 && dist(out[0], out[out.length - 1]) <= eps) out.pop()
  return out
}

export function detectQuad(data: ImageData): DetectResult | null {
  try {
    if (isDegenerateData(data)) return null

    const edges = detectEdges(data)
    const frameArea = edges.width * edges.height
    if (frameArea <= 0) return null

    const picked = selectBestComponent(edges)
    if (!picked) return null

    const boundary = dedupeConsecutive(picked.boundary)
    if (boundary.length < 4) return null

    const perim = perimeter(boundary)
    if (perim < 10) return null

    const epsilon = 0.02 * perim
    const simplified = dedupeConsecutive(closedRdp(boundary, epsilon))
    if (simplified.length !== 4) return null

    let corners = ensureClockwise(simplified)

    if (!isConvex(corners)) return null
    if (!anglesOk(corners)) return null

    // Refine corners by intersecting least-squares fitted lines
    corners = refineCorners(corners, boundary, 40)
    corners = ensureClockwise(corners)

    if (!isConvex(corners)) return null
    if (!anglesOk(corners)) return null

    // The traced boundary follows the outer edge of the edge-pixel band (~1px in
    // downscaled space). Nudge corners inward by 1 downscaled px to land on the
    // geometric edge rather than the band exterior.
    corners = insetQuad(corners, 1.0)
    corners = ensureClockwise(corners)
    if (!isConvex(corners)) return null
    if (!anglesOk(corners)) return null

    corners = normalizeFromOrigin(corners)

    // Map back to original coordinates
    const scale = edges.grey.scale || 1
    const quad: Quad = corners.map((p) => ({ x: p.x / scale, y: p.y / scale })) as unknown as Quad

    // Validate mapped quad is sane
    for (const p of quad) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null
    }

    const enclosed = picked.enclosedArea
    const coverage = enclosed / frameArea
    const straightness = edgeSupport(boundary, corners)
    const ang = angleRegularity(corners)
    const confidence = computeConfidence(coverage, straightness, ang)

    return { quad, confidence }
  } catch {
    // Detection is an accelerator, never a contract: return null rather than throw.
    return null
  }
}
