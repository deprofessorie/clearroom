import { useCallback, useEffect, useRef } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import type { Pt } from '../core/types'
import type { useViewport } from './useViewport'

type Viewport = ReturnType<typeof useViewport>

type Props = {
  bitmap: ImageBitmap | null
  viewport: Viewport
  children?: ReactNode
  preview?: ImageData | null
}

function localPoint(clientX: number, clientY: number, el: HTMLDivElement): Pt {
  const rect = el.getBoundingClientRect()
  return { x: clientX - rect.left, y: clientY - rect.top }
}

function midpoint(a: Pt, b: Pt): Pt {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

function distance(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

export function Canvas({ bitmap, viewport, children, preview }: Props) {
  const localRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const pointersRef = useRef(new Map<number, Pt>())
  const lastPanRef = useRef<Pt | null>(null)
  const lastPinchRef = useRef<{ mid: Pt; dist: number } | null>(null)

  const setRef = useCallback(
    (node: HTMLDivElement | null) => {
      localRef.current = node
      viewport.ref(node)
    },
    [viewport.ref],
  )

  useEffect(() => {
    if (!bitmap || !canvasRef.current) return
    const ctx = canvasRef.current.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, bitmap.width, bitmap.height)
    if (preview) {
      const tmp = document.createElement('canvas')
      tmp.width = preview.width
      tmp.height = preview.height
      const tctx = tmp.getContext('2d')
      if (tctx) {
        tctx.putImageData(preview, 0, 0)
        // Blit preview anchored to the source frame; canvas element stays source-sized for viewport/pin mapping.
        ctx.drawImage(tmp, 0, 0, bitmap.width, bitmap.height)
        return
      }
    }
    ctx.drawImage(bitmap, 0, 0)
  }, [bitmap, preview])

  useEffect(() => {
    const el = localRef.current
    if (!el) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const point = localPoint(event.clientX, event.clientY, el)
      const factor = Math.pow(2, -event.deltaY / 480)
      viewport.zoomAt(point, factor)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', onWheel)
    }
  }, [viewport.zoomAt])

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    const el = localRef.current
    if (!el) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const point = localPoint(event.clientX, event.clientY, el)
    pointersRef.current.set(event.pointerId, point)
    if (pointersRef.current.size === 1) {
      lastPanRef.current = point
      lastPinchRef.current = null
    } else if (pointersRef.current.size === 2) {
      const [a, b] = Array.from(pointersRef.current.values())
      lastPinchRef.current = { mid: midpoint(a, b), dist: distance(a, b) }
      lastPanRef.current = null
    }
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const el = localRef.current
    if (!el) return
    if (!pointersRef.current.has(event.pointerId)) return
    const point = localPoint(event.clientX, event.clientY, el)
    pointersRef.current.set(event.pointerId, point)

    if (pointersRef.current.size === 1) {
      const last = lastPanRef.current
      if (!last) {
        lastPanRef.current = point
        return
      }
      viewport.panBy(point.x - last.x, point.y - last.y)
      lastPanRef.current = point
      return
    }

    if (pointersRef.current.size >= 2) {
      const [a, b] = Array.from(pointersRef.current.values())
      const mid = midpoint(a, b)
      const dist = distance(a, b)
      const last = lastPinchRef.current
      if (last) {
        viewport.panBy(mid.x - last.mid.x, mid.y - last.mid.y)
        if (last.dist > 0 && dist > 0) {
          viewport.zoomAt(mid, dist / last.dist)
        }
      }
      lastPinchRef.current = { mid, dist }
    }
  }

  function endPointer(event: ReactPointerEvent<HTMLDivElement>) {
    pointersRef.current.delete(event.pointerId)
    if (pointersRef.current.size === 0) {
      lastPanRef.current = null
      lastPinchRef.current = null
      return
    }
    if (pointersRef.current.size === 1) {
      const [remaining] = Array.from(pointersRef.current.values())
      lastPanRef.current = remaining
      lastPinchRef.current = null
      return
    }
    const [a, b] = Array.from(pointersRef.current.values())
    lastPinchRef.current = { mid: midpoint(a, b), dist: distance(a, b) }
  }

  function handleDoubleClick() {
    viewport.refit()
  }

  return (
    <div
      ref={setRef}
      data-testid="viewport"
      data-scale={viewport.scale.toFixed(6)}
      data-tx={viewport.tx.toFixed(6)}
      data-ty={viewport.ty.toFixed(6)}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endPointer}
      onPointerCancel={endPointer}
      onDoubleClick={handleDoubleClick}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        touchAction: 'none',
      }}
    >
      {bitmap ? (
        <canvas
          ref={canvasRef}
          width={bitmap.width}
          height={bitmap.height}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            transform: `translate(${viewport.tx}px, ${viewport.ty}px) scale(${viewport.scale})`,
            transformOrigin: '0 0',
            pointerEvents: 'none',
          }}
        />
      ) : null}
      {children}
    </div>
  )
}
