import { describe, expect, it } from 'vitest'
import { detectQuad } from '../../src/core/detect/quad'
import type { Pt, Quad } from '../../src/core/types'
import { expectPt } from '../helpers'

// Pinned fixture: 800x600, quad covering ~50% of the frame, clockwise from
// the corner nearest the origin.
const KNOWN: Quad = [
  { x: 120, y: 90 },
  { x: 700, y: 110 },
  { x: 680, y: 520 },
  { x: 100, y: 500 },
]

function centreOf(quad: readonly Pt[]): Pt {
  let sx = 0
  let sy = 0
  for (const p of quad) {
    sx += p.x
    sy += p.y
  }
  return { x: sx / quad.length, y: sy / quad.length }
}

function rotateAbout(p: Pt, centre: Pt, degrees: number): Pt {
  const a = (degrees * Math.PI) / 180
  const cos = Math.cos(a)
  const sin = Math.sin(a)
  const dx = p.x - centre.x
  const dy = p.y - centre.y
  return { x: centre.x + dx * cos - dy * sin, y: centre.y + dx * sin + dy * cos }
}

function flatGrey(w: number, h: number): ImageData {
  const out = new ImageData(w, h)
  for (let i = 0; i < out.data.length; i += 4) {
    out.data[i] = 128
    out.data[i + 1] = 128
    out.data[i + 2] = 128
    out.data[i + 3] = 255
  }
  return out
}

function syntheticDoc(opts: { corners: readonly [Pt, Pt, Pt, Pt]; w?: number; h?: number }): ImageData {
  const w = opts.w ?? 800
  const h = opts.h ?? 600
  const canvas = new OffscreenCanvas(w, h)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2D canvas context unavailable')
  // Dark background (~40)
  ctx.fillStyle = 'rgb(40,40,40)'
  ctx.fillRect(0, 0, w, h)
  // Bright document quad (~225) with 1px antialiased edges from canvas rasterization.
  const [p0, p1, p2, p3] = opts.corners
  ctx.fillStyle = 'rgb(225,225,225)'
  ctx.beginPath()
  ctx.moveTo(p0.x, p0.y)
  ctx.lineTo(p1.x, p1.y)
  ctx.lineTo(p2.x, p2.y)
  ctx.lineTo(p3.x, p3.y)
  ctx.closePath()
  ctx.fill()
  return ctx.getImageData(0, 0, w, h)
}

const fullFrameDocument = syntheticDoc({
  corners: [
    { x: 0, y: 0 },
    { x: 800, y: 0 },
    { x: 800, y: 600 },
    { x: 0, y: 600 },
  ],
})

describe('detectQuad', () => {
  it('finds a document on a contrasting background within 3 px', () => {
    const r = detectQuad(syntheticDoc({ corners: KNOWN }))!
    expect(r.confidence).toBeGreaterThan(0.6)
    // The quad is normalised clockwise from the corner nearest (0,0), so index
    // order is part of the contract. KNOWN is ordered the same way; at 12° the
    // top-left corner remains nearest the origin, which is why the index mapping
    // survives rotation.
    KNOWN.forEach((p, i) => expectPt(r.quad[i], p, 3))
  })

  it('returns null rather than guessing on a textureless frame', () => {
    expect(detectQuad(flatGrey(800, 600))).toBeNull()
  })

  it('returns null when the document covers the entire frame', () => {
    expect(detectQuad(fullFrameDocument)).toBeNull() // ~100 % coverage, above the 95 % ceiling
  })

  it('returns null on degenerate frames instead of throwing', () => {
    const make = (w: number, h: number): ImageData => {
      try {
        return new ImageData(w, h)
      } catch {
        // Chromium rejects 0-dimension ImageData construction; the contract is
        // that detectQuad returns null (never throws) for degenerate frames.
        return { width: w, height: h, data: new Uint8ClampedArray(0), colorSpace: 'srgb' } as unknown as ImageData
      }
    }
    expect(detectQuad(make(1, 1))).toBeNull()
    expect(detectQuad(make(0, 0))).toBeNull()
    expect(detectQuad(make(800, 0))).toBeNull()
  })

  it('is unaffected by modest rotation', () => {
    const rotated: Quad = KNOWN.map((p) => rotateAbout(p, centreOf(KNOWN), 12)) as Quad
    const r = detectQuad(syntheticDoc({ corners: rotated }))!
    rotated.forEach((p, i) => expectPt(r.quad[i], p, 4)) // not merely non-null
  })
})
