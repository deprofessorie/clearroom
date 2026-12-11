import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { CurvedEdges, MeshSpec, Pt, Quad, WarpModel } from '../core/types'
import { detectQuad } from '../core/detect/quad'
import { edgesFromQuad, setEdgeControl } from '../core/geometry/coons'
import { clampMeshNodes, meshFromQuad, meshSampler } from '../core/geometry/mesh'
import { toImageData } from '../core/ingest'
import { strings } from '../strings/en'
import type { useViewport } from './useViewport'
import './PinLayer.css'

type Viewport = ReturnType<typeof useViewport>

type Props = {
  bitmap: ImageBitmap | null
  warp: WarpModel | null
  onWarpChange: (w: WarpModel) => void
  viewport: Viewport
}

type EdgeName = 'top' | 'right' | 'bottom' | 'left'
type Preserved = { corners?: Quad; curved?: CurvedEdges; grid?: MeshSpec }

const LOW_CONFIDENCE_THRESHOLD = 0.6

const CORNERS = [
  { index: 0 as const, corner: 'top-left' as const, testId: 'pin-top-left', label: strings.pinTopLeft },
  { index: 1 as const, corner: 'top-right' as const, testId: 'pin-top-right', label: strings.pinTopRight },
  { index: 2 as const, corner: 'bottom-right' as const, testId: 'pin-bottom-right', label: strings.pinBottomRight },
  { index: 3 as const, corner: 'bottom-left' as const, testId: 'pin-bottom-left', label: strings.pinBottomLeft },
]

const EDGES: { edge: EdgeName; label: string }[] = [
  { edge: 'top', label: strings.edgeTop },
  { edge: 'right', label: strings.edgeRight },
  { edge: 'bottom', label: strings.edgeBottom },
  { edge: 'left', label: strings.edgeLeft },
]

const GRID_DENSITIES: { n: number; label: string }[] = [
  { n: 2, label: strings.gridDensity2 },
  { n: 3, label: strings.gridDensity3 },
  { n: 4, label: strings.gridDensity4 },
  { n: 6, label: strings.gridDensity6 },
  { n: 8, label: strings.gridDensity8 },
]

function clampPt(p: Pt, w: number, h: number): Pt {
  return {
    x: Math.min(w, Math.max(0, p.x)),
    y: Math.min(h, Math.max(0, p.y)),
  }
}

function clonePt(p: Pt): Pt {
  return { x: p.x, y: p.y }
}

function cloneQuad(q: Quad): Quad {
  return [clonePt(q[0]), clonePt(q[1]), clonePt(q[2]), clonePt(q[3])]
}

function cloneEdges(e: CurvedEdges): CurvedEdges {
  return {
    top: [clonePt(e.top[0]), clonePt(e.top[1]), clonePt(e.top[2])],
    right: [clonePt(e.right[0]), clonePt(e.right[1]), clonePt(e.right[2])],
    bottom: [clonePt(e.bottom[0]), clonePt(e.bottom[1]), clonePt(e.bottom[2])],
    left: [clonePt(e.left[0]), clonePt(e.left[1]), clonePt(e.left[2])],
  }
}

function cloneMesh(m: MeshSpec): MeshSpec {
  return { cols: m.cols, rows: m.rows, nodes: m.nodes.map(clonePt) }
}

function quadFromWarp(w: WarpModel): Quad {
  if (w.kind === 'corners') return cloneQuad(w.quad)
  if (w.kind === 'curved') {
    const { top, bottom } = w.edges
    // top[0]=TL(q0), top[2]=TR(q1), bottom[0]=BR(q2), bottom[2]=BL(q3)
    return [clonePt(top[0]), clonePt(top[2]), clonePt(bottom[0]), clonePt(bottom[2])]
  }
  const { cols, rows, nodes } = w.mesh
  const tl = nodes[0]
  const tr = nodes[cols - 1]
  const bl = nodes[(rows - 1) * cols]
  const br = nodes[(rows - 1) * cols + cols - 1]
  return [clonePt(tl), clonePt(tr), clonePt(br), clonePt(bl)]
}

function curveMid(edge: [Pt, Pt, Pt]): Pt {
  const [s, c, e] = edge
  return {
    x: 0.25 * s.x + 0.5 * c.x + 0.25 * e.x,
    y: 0.25 * s.y + 0.5 * c.y + 0.25 * e.y,
  }
}

function chordMid(edge: [Pt, Pt, Pt]): Pt {
  return { x: (edge[0].x + edge[2].x) / 2, y: (edge[0].y + edge[2].y) / 2 }
}

/** Wraps already-fresh curved edges as a warp model (caller owns freshness). */
export function draftCurved(edges: CurvedEdges): WarpModel {
  return { kind: 'curved', edges }
}

export function PinLayer({ bitmap, warp, onWarpChange, viewport }: Props) {
  const [statusText, setStatusText] = useState('')
  const activeCornerRef = useRef<number | null>(null)
  const activeEdgeRef = useRef<EdgeName | null>(null)
  const activeNodeRef = useRef<string | null>(null)
  const warpRef = useRef(warp)
  warpRef.current = warp
  const bitmapRef = useRef(bitmap)
  bitmapRef.current = bitmap
  const preservedRef = useRef<Preserved>({})

  useEffect(() => {
    setStatusText('')
    preservedRef.current = {}
  }, [bitmap])

  function syncPreservedFrom(w: WarpModel) {
    const p = preservedRef.current
    if (w.kind === 'corners') p.corners = cloneQuad(w.quad)
    else if (w.kind === 'curved') p.curved = cloneEdges(w.edges)
    else p.grid = cloneMesh(w.mesh)

    const q = quadFromWarp(w)
    p.corners = cloneQuad(q)

    if (p.curved && w.kind !== 'curved') {
      const e = p.curved
      p.curved = {
        top: [clonePt(q[0]), clonePt(e.top[1]), clonePt(q[1])],
        right: [clonePt(q[1]), clonePt(e.right[1]), clonePt(q[2])],
        bottom: [clonePt(q[2]), clonePt(e.bottom[1]), clonePt(q[3])],
        left: [clonePt(q[3]), clonePt(e.left[1]), clonePt(q[0])],
      }
    }
    if (p.grid && w.kind !== 'grid') {
      const g = p.grid
      const nodes = g.nodes.map(clonePt)
      nodes[0] = clonePt(q[0]) // TL
      nodes[g.cols - 1] = clonePt(q[1]) // TR
      nodes[(g.rows - 1) * g.cols + g.cols - 1] = clonePt(q[2]) // BR
      nodes[(g.rows - 1) * g.cols] = clonePt(q[3]) // BL
      p.grid = { cols: g.cols, rows: g.rows, nodes }
    }
  }

  function switchMode(target: 'corners' | 'curved' | 'grid') {
    const current = warpRef.current
    if (!current || current.kind === target) return
    syncPreservedFrom(current)
    const p = preservedRef.current
    let next: WarpModel
    if (target === 'corners' && p.corners) {
      next = { kind: 'corners', quad: cloneQuad(p.corners) }
    } else if (target === 'curved' && p.curved) {
      next = { kind: 'curved', edges: cloneEdges(p.curved) }
    } else if (target === 'grid' && p.grid) {
      next = { kind: 'grid', mesh: cloneMesh(p.grid) }
    } else {
      const q = quadFromWarp(current)
      if (target === 'corners') next = { kind: 'corners', quad: q }
      else if (target === 'curved') next = { kind: 'curved', edges: edgesFromQuad(q) }
      else next = { kind: 'grid', mesh: meshFromQuad(q, 3, 3) }
    }
    onWarpChange(next)
  }

  function handleAutoDetect() {
    const currentBitmap = bitmapRef.current
    if (!currentBitmap) return
    try {
      const result = detectQuad(toImageData(currentBitmap))
      if (result === null) {
        setStatusText(strings.warnLowConfidence)
        return
      }
      preservedRef.current = {}
      onWarpChange({ kind: 'corners', quad: result.quad })
      setStatusText(result.confidence < LOW_CONFIDENCE_THRESHOLD ? strings.warnLowConfidence : '')
    } catch {
      setStatusText(strings.warnLowConfidence)
    }
  }

  function updateCorner(index: number, nextPoint: Pt) {
    const currentBitmap = bitmapRef.current
    const currentWarp = warpRef.current
    if (!currentBitmap || !currentWarp) return
    if (currentWarp.kind !== 'corners' && currentWarp.kind !== 'curved') return
    const clamped = clampPt(nextPoint, currentBitmap.width, currentBitmap.height)

    if (currentWarp.kind === 'corners') {
      const next: Quad = [...currentWarp.quad] as Quad
      next[index] = clamped
      onWarpChange({ kind: 'corners', quad: next })
      return
    }

    const e = cloneEdges(currentWarp.edges)
    const p = clonePt(clamped)
    const p2 = clonePt(clamped)
    switch (index) {
      case 0: // TL: top[0], left[2]
        e.top[0] = p
        e.left[2] = p2
        break
      case 1: // TR: top[2], right[0]
        e.top[2] = p
        e.right[0] = p2
        break
      case 2: // BR: right[2], bottom[0]
        e.right[2] = p
        e.bottom[0] = p2
        break
      case 3: // BL: bottom[2], left[0]
        e.bottom[2] = p
        e.left[0] = p2
        break
      default:
        return
    }
    onWarpChange(draftCurved(e))
  }

  function localFromEvent(event: ReactPointerEvent<HTMLButtonElement>): Pt | null {
    const viewportEl = event.currentTarget.closest('[data-testid="viewport"]')
    if (!(viewportEl instanceof HTMLElement)) return null
    const rect = viewportEl.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  function handlePointerDown(index: number, event: ReactPointerEvent<HTMLButtonElement>) {
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    activeCornerRef.current = index
  }

  function handlePointerMove(index: number, event: ReactPointerEvent<HTMLButtonElement>) {
    event.stopPropagation()
    if (activeCornerRef.current !== index) return
    const local = localFromEvent(event)
    if (!local) return
    const img = viewport.toImage(local)
    updateCorner(index, img)
  }

  function handlePointerEnd(index: number, event: ReactPointerEvent<HTMLButtonElement>) {
    event.stopPropagation()
    if (activeCornerRef.current === index) {
      activeCornerRef.current = null
    }
  }

  function handleKeyDown(index: number, event: ReactKeyboardEvent<HTMLButtonElement>) {
    const currentBitmap = bitmapRef.current
    const currentWarp = warpRef.current
    if (!currentBitmap || !currentWarp) return
    if (currentWarp.kind !== 'corners' && currentWarp.kind !== 'curved') return
    const currentQuad = currentWarp.kind === 'corners'
      ? currentWarp.quad
      : quadFromWarp(currentWarp)
    const step = event.shiftKey ? 10 : 1
    const current = currentQuad[index]
    let next: Pt | null = null
    switch (event.key) {
      case 'ArrowLeft':
        next = { x: current.x - step, y: current.y }
        break
      case 'ArrowRight':
        next = { x: current.x + step, y: current.y }
        break
      case 'ArrowUp':
        next = { x: current.x, y: current.y - step }
        break
      case 'ArrowDown':
        next = { x: current.x, y: current.y + step }
        break
      default:
        return
    }
    event.preventDefault()
    updateCorner(index, next)
  }

  function handleEdgePointerDown(edge: EdgeName, event: ReactPointerEvent<HTMLButtonElement>) {
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    activeEdgeRef.current = edge
  }

  function handleEdgePointerMove(edge: EdgeName, event: ReactPointerEvent<HTMLButtonElement>) {
    event.stopPropagation()
    if (activeEdgeRef.current !== edge) return
    const currentWarp = warpRef.current
    if (!currentWarp || currentWarp.kind !== 'curved') return
    const local = localFromEvent(event)
    if (!local) return
    const img = viewport.toImage(local) // UNCLAMPED
    const cm = chordMid(currentWarp.edges[edge])
    const control = { x: 2 * img.x - cm.x, y: 2 * img.y - cm.y }
    onWarpChange(draftCurved(setEdgeControl(currentWarp.edges, edge, control)))
  }

  function handleEdgePointerEnd(edge: EdgeName, event: ReactPointerEvent<HTMLButtonElement>) {
    event.stopPropagation()
    if (activeEdgeRef.current === edge) {
      activeEdgeRef.current = null
    }
  }

  function handleEdgeKeyDown(edge: EdgeName, event: ReactKeyboardEvent<HTMLButtonElement>) {
    const currentWarp = warpRef.current
    if (!currentWarp || currentWarp.kind !== 'curved') return
    const step = event.shiftKey ? 10 : 1
    const currentMid = curveMid(currentWarp.edges[edge])
    let nextMid: Pt | null = null
    switch (event.key) {
      case 'ArrowLeft':
        nextMid = { x: currentMid.x - step, y: currentMid.y }
        break
      case 'ArrowRight':
        nextMid = { x: currentMid.x + step, y: currentMid.y }
        break
      case 'ArrowUp':
        nextMid = { x: currentMid.x, y: currentMid.y - step }
        break
      case 'ArrowDown':
        nextMid = { x: currentMid.x, y: currentMid.y + step }
        break
      default:
        return
    }
    event.preventDefault()
    const cm = chordMid(currentWarp.edges[edge])
    const control = { x: 2 * nextMid.x - cm.x, y: 2 * nextMid.y - cm.y }
    onWarpChange(draftCurved(setEdgeControl(currentWarp.edges, edge, control)))
  }

  function updateNode(col: number, row: number, point: Pt) {
    const currentBitmap = bitmapRef.current
    const currentWarp = warpRef.current
    if (!currentBitmap || !currentWarp || currentWarp.kind !== 'grid') return
    const mesh = cloneMesh(currentWarp.mesh)
    mesh.nodes[row * mesh.cols + col] = { ...point }
    const clamped = clampMeshNodes(mesh, { w: currentBitmap.width, h: currentBitmap.height })
    onWarpChange({ kind: 'grid', mesh: clamped })
  }

  function handleNodePointerDown(col: number, row: number, event: ReactPointerEvent<HTMLButtonElement>) {
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    activeNodeRef.current = `${col}-${row}`
  }

  function handleNodePointerMove(col: number, row: number, event: ReactPointerEvent<HTMLButtonElement>) {
    event.stopPropagation()
    if (activeNodeRef.current !== `${col}-${row}`) return
    const local = localFromEvent(event)
    if (!local) return
    const img = viewport.toImage(local)
    updateNode(col, row, img)
  }

  function handleNodePointerEnd(col: number, row: number, event: ReactPointerEvent<HTMLButtonElement>) {
    event.stopPropagation()
    if (activeNodeRef.current === `${col}-${row}`) {
      activeNodeRef.current = null
    }
  }

  function handleNodeKeyDown(col: number, row: number, event: ReactKeyboardEvent<HTMLButtonElement>) {
    const currentWarp = warpRef.current
    if (!currentWarp || currentWarp.kind !== 'grid') return
    const step = event.shiftKey ? 10 : 1
    const current = currentWarp.mesh.nodes[row * currentWarp.mesh.cols + col]
    let next: Pt | null = null
    switch (event.key) {
      case 'ArrowLeft':
        next = { x: current.x - step, y: current.y }
        break
      case 'ArrowRight':
        next = { x: current.x + step, y: current.y }
        break
      case 'ArrowUp':
        next = { x: current.x, y: current.y - step }
        break
      case 'ArrowDown':
        next = { x: current.x, y: current.y + step }
        break
      default:
        return
    }
    event.preventDefault()
    updateNode(col, row, next)
  }

  function changeDensity(n: number) {
    const currentBitmap = bitmapRef.current
    const currentWarp = warpRef.current
    if (!currentBitmap || !currentWarp || currentWarp.kind !== 'grid') return
    const mesh = currentWarp.mesh
    if (mesh.cols === n && mesh.rows === n) return
    const old = meshSampler(mesh)
    const nodes: Pt[] = []
    for (let row = 0; row < n; row += 1) {
      for (let col = 0; col < n; col += 1) {
        nodes.push(old(col / (n - 1), row / (n - 1)))
      }
    }
    const clamped = clampMeshNodes({ cols: n, rows: n, nodes }, { w: currentBitmap.width, h: currentBitmap.height })
    onWarpChange({ kind: 'grid', mesh: clamped })
  }

  const showPins = bitmap && (warp?.kind === 'corners' || warp?.kind === 'curved')
  const showEdges = bitmap && warp?.kind === 'curved'
  const displayQuad: Quad | null = !warp
    ? null
    : warp.kind === 'corners'
      ? warp.quad
      : warp.kind === 'curved'
        ? [warp.edges.top[0], warp.edges.top[2], warp.edges.bottom[0], warp.edges.bottom[2]]
        : null

  return (
    <div className="pin-layer" data-warp-kind={warp?.kind ?? 'none'}>
      <button
        type="button"
        className="pin-layer__auto"
        disabled={!bitmap}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={handleAutoDetect}
      >
        {strings.autoDetect}
      </button>
      <div
        className="pin-layer__modes"
        role="group"
        aria-label={strings.warpMode}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <label>
          <input
            type="radio"
            name="warp-mode"
            checked={warp?.kind === 'corners'}
            disabled={!bitmap}
            onChange={() => switchMode('corners')}
          />
          {strings.warpCorners}
        </label>
        <label>
          <input
            type="radio"
            name="warp-mode"
            checked={warp?.kind === 'curved'}
            disabled={!bitmap}
            onChange={() => switchMode('curved')}
          />
          {strings.warpCurved}
        </label>
        <label>
          <input
            type="radio"
            name="warp-mode"
            checked={warp?.kind === 'grid'}
            disabled={!bitmap}
            onChange={() => switchMode('grid')}
          />
          {strings.warpGrid}
        </label>
      </div>
      {bitmap && warp?.kind === 'grid' ? (
        <div
          className="pin-layer__density"
          role="group"
          aria-label={strings.gridDensity}
          onPointerDown={(event) => event.stopPropagation()}
        >
          {GRID_DENSITIES.map(({ n, label }) => (
            <button
              key={n}
              type="button"
              aria-pressed={warp.mesh.cols === n}
              onClick={() => changeDensity(n)}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      <div
        role="status"
        className={statusText ? 'pin-layer__status pin-layer__status--on' : 'pin-layer__status'}
      >
        {statusText}
      </div>
      {showPins && displayQuad
        ? CORNERS.map(({ index, testId, label }) => {
            const p = displayQuad[index]
            const s = viewport.toScreen(p)
            return (
              <button
                key={testId}
                type="button"
                role="slider"
                data-testid={testId}
                data-x={p.x.toFixed(6)}
                data-y={p.y.toFixed(6)}
                aria-label={label}
                aria-valuemin={0}
                aria-valuemax={bitmap.width}
                aria-valuenow={Math.round(p.x)}
                aria-valuetext={`${Math.round(p.x)}, ${Math.round(p.y)}`}
                className="pin-btn"
                style={{ left: s.x, top: s.y }}
                onPointerDown={(event) => handlePointerDown(index, event)}
                onPointerMove={(event) => handlePointerMove(index, event)}
                onPointerUp={(event) => handlePointerEnd(index, event)}
                onPointerCancel={(event) => handlePointerEnd(index, event)}
                onKeyDown={(event) => handleKeyDown(index, event)}
              >
                <span className="pin-btn__dot" />
              </button>
            )
          })
        : null}
      {showEdges && warp?.kind === 'curved'
        ? EDGES.map(({ edge, label }) => {
            const edgePts = warp.edges[edge]
            const mid = curveMid(edgePts)
            const screen = viewport.toScreen(mid)
            const axisIsY = edge === 'top' || edge === 'bottom'
            const valuemax = axisIsY ? bitmap.height : bitmap.width
            const axisValue = axisIsY ? mid.y : mid.x
            return (
              <button
                key={`edge-${edge}`}
                type="button"
                role="slider"
                data-testid={`edge-${edge}`}
                data-x={mid.x.toFixed(6)}
                data-y={mid.y.toFixed(6)}
                data-start-x={edgePts[0].x.toFixed(6)}
                data-start-y={edgePts[0].y.toFixed(6)}
                data-end-x={edgePts[2].x.toFixed(6)}
                data-end-y={edgePts[2].y.toFixed(6)}
                aria-label={label}
                aria-valuemin={0}
                aria-valuemax={valuemax}
                aria-valuenow={Math.round(axisValue)}
                aria-valuetext={`${Math.round(mid.x)}, ${Math.round(mid.y)}`}
                className="pin-btn pin-btn--edge"
                style={{ left: screen.x, top: screen.y }}
                onPointerDown={(event) => handleEdgePointerDown(edge, event)}
                onPointerMove={(event) => handleEdgePointerMove(edge, event)}
                onPointerUp={(event) => handleEdgePointerEnd(edge, event)}
                onPointerCancel={(event) => handleEdgePointerEnd(edge, event)}
                onKeyDown={(event) => handleEdgeKeyDown(edge, event)}
              >
                <span className="pin-btn__dot" />
              </button>
            )
          })
        : null}
      {bitmap && warp?.kind === 'grid'
        ? warp.mesh.nodes.map((node, idx) => {
            const col = idx % warp.mesh.cols
            const row = Math.floor(idx / warp.mesh.cols)
            const screen = viewport.toScreen(node)
            return (
              <button
                key={`grid-node-${col}-${row}`}
                type="button"
                role="slider"
                data-testid={`grid-node-${col}-${row}`}
                data-x={node.x.toFixed(6)}
                data-y={node.y.toFixed(6)}
                aria-label={`${strings.gridNode} ${col + 1}, ${row + 1}`}
                aria-valuemin={0}
                aria-valuemax={bitmap.width}
                aria-valuenow={Math.round(node.x)}
                aria-valuetext={`${Math.round(node.x)}, ${Math.round(node.y)}`}
                className="pin-btn pin-btn--grid"
                style={{ left: screen.x, top: screen.y }}
                onPointerDown={(event) => handleNodePointerDown(col, row, event)}
                onPointerMove={(event) => handleNodePointerMove(col, row, event)}
                onPointerUp={(event) => handleNodePointerEnd(col, row, event)}
                onPointerCancel={(event) => handleNodePointerEnd(col, row, event)}
                onKeyDown={(event) => handleNodeKeyDown(col, row, event)}
              >
                <span className="pin-btn__dot" />
              </button>
            )
          })
        : null}
    </div>
  )
}