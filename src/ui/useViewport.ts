import { useCallback, useRef, useState } from 'react'
import type { Pt } from '../core/types'

const MIN_SCALE = 0.1
const MAX_SCALE = 8

function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))
}

export type Viewport = {
  scale: number
  tx: number
  ty: number
  toScreen: (p: Pt) => Pt
  toImage: (p: Pt) => Pt
  fit: (w: number, h: number) => void
  ref: (node: HTMLDivElement | null) => void
  panBy: (dx: number, dy: number) => void
  zoomAt: (screen: Pt, factor: number) => void
  refit: () => void
}

export function useViewport(): Viewport {
  const nodeRef = useRef<HTMLDivElement | null>(null)
  const observerRef = useRef<ResizeObserver | null>(null)
  const containerRef = useRef({ width: 0, height: 0 })
  const lastFitSizeRef = useRef<{ w: number; h: number } | null>(null)
  const pendingFitRef = useRef<{ w: number; h: number } | null>(null)
  const [transform, setTransform] = useState({ scale: 1, tx: 0, ty: 0 })
  const transformRef = useRef(transform)
  transformRef.current = transform

  const applyFit = useCallback((w: number, h: number) => {
    const { width: cw, height: ch } = containerRef.current
    if (cw <= 0 || ch <= 0 || w <= 0 || h <= 0) return false
    const scale = clampScale(Math.min(cw / w, ch / h))
    const tx = (cw - w * scale) / 2
    const ty = (ch - h * scale) / 2
    setTransform({ scale, tx, ty })
    return true
  }, [])

  const applyPending = useCallback(() => {
    const pending = pendingFitRef.current
    if (!pending) return
    if (applyFit(pending.w, pending.h)) {
      pendingFitRef.current = null
    }
  }, [applyFit])

  const fit = useCallback(
    (w: number, h: number) => {
      if (w <= 0 || h <= 0) return
      lastFitSizeRef.current = { w, h }
      if (!applyFit(w, h)) {
        pendingFitRef.current = { w, h }
      } else {
        pendingFitRef.current = null
      }
    },
    [applyFit],
  )

  const refit = useCallback(() => {
    const size = lastFitSizeRef.current
    if (size) fit(size.w, size.h)
  }, [fit])

  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      if (observerRef.current) {
        observerRef.current.disconnect()
        observerRef.current = null
      }
      nodeRef.current = node
      if (!node) return

      const rect = node.getBoundingClientRect()
      containerRef.current = { width: rect.width, height: rect.height }

      const ro = new ResizeObserver((entries) => {
        const entry = entries[0]
        if (!entry) return
        const { width, height } = entry.contentRect
        containerRef.current = { width, height }
        applyPending()
      })
      ro.observe(node)
      observerRef.current = ro

      applyPending()
    },
    [applyPending],
  )

  const panBy = useCallback((dx: number, dy: number) => {
    setTransform((t) => ({ ...t, tx: t.tx + dx, ty: t.ty + dy }))
  }, [])

  const zoomAt = useCallback((screen: Pt, factor: number) => {
    setTransform((t) => {
      const nextScale = clampScale(t.scale * factor)
      if (nextScale === t.scale) return t
      const ratio = nextScale / t.scale
      const tx = screen.x - (screen.x - t.tx) * ratio
      const ty = screen.y - (screen.y - t.ty) * ratio
      return { scale: nextScale, tx, ty }
    })
  }, [])

  const toScreen = useCallback((p: Pt): Pt => {
    const t = transformRef.current
    return { x: p.x * t.scale + t.tx, y: p.y * t.scale + t.ty }
  }, [])

  const toImage = useCallback((p: Pt): Pt => {
    const t = transformRef.current
    return { x: (p.x - t.tx) / t.scale, y: (p.y - t.ty) / t.scale }
  }, [])

  return { scale: transform.scale, tx: transform.tx, ty: transform.ty, toScreen, toImage, fit, ref, panBy, zoomAt, refit }
}
