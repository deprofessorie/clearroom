import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent } from 'react'
import { IngestError, ingest } from '../core/ingest'
import { opDefaults } from '../core/types'
import type { DocJob, Op, OpList, Warning, WarpModel } from '../core/types'
import { hasClippedHighlights } from '../core/stats'
import { resolveOutputSize } from '../core/geometry/aspect'
import { applyPreset } from '../core/presets'
import type { PresetName } from '../core/presets'
import { strings } from '../strings/en'
import { Canvas } from './Canvas'
import { PinLayer } from './PinLayer'
import { AdjustPanel } from './AdjustPanel'
import { Strip } from './Strip'
import { ExportBar, pinAspectOf } from './ExportBar'
import { Warnings } from './Warnings'
import { renderAsync } from './useRenderer'
import { addJobs, createSession, removeJob, setActive, updateJob, type Session } from './session'
import { clearHistory } from './undo'
import { useViewport } from './useViewport'
import './App.css'

function documentDefaults(): OpList {
  return (Object.keys(opDefaults) as Op['op'][]).map((k) => {
    const cloned = JSON.parse(JSON.stringify(opDefaults[k])) as Op
    if (cloned.op === 'flatten') return { ...cloned, on: true, strength: 0.6 }
    return cloned
  })
}

function baselineOf(job: DocJob): string {
  return JSON.stringify({
    ops: job.ops,
    warp: job.warp,
    mode: job.mode,
    aspect: job.aspect,
    snapToPaper: job.snapToPaper,
  })
}

function mergeWarnings(base: Warning[], extra: Warning[]): Warning[] {
  const seen = new Set<string>()
  const out: Warning[] = []
  for (const w of [...base, ...extra]) {
    if (seen.has(w.code)) continue
    seen.add(w.code)
    out.push(w)
  }
  return out
}

async function makeThumb(bitmap: ImageBitmap): Promise<string | null> {
  try {
    const width = 160
    const height = Math.max(1, Math.round((bitmap.height / bitmap.width) * width))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(bitmap, 0, 0, width, height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve))
    if (!blob) return null
    return URL.createObjectURL(blob)
  } catch {
    return null
  }
}

export function App() {
  const [session, setSession] = useState<Session>(createSession)
  const [bitmaps, setBitmaps] = useState<Map<string, ImageBitmap>>(() => new Map())
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [baselines, setBaselines] = useState<Map<string, string>>(() => new Map())
  const [fallbackOps] = useState<OpList>(() => documentDefaults())
  const [stripOpen, setStripOpen] = useState(false)
  const [warnings, setWarnings] = useState<Warning[]>([])
  const [preview, setPreview] = useState<{ jobId: string; data: ImageData } | null>(null)
  const dropSeqRef = useRef(0)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const jobSeqRef = useRef(0)
  const sessionRef = useRef(session)
  const bitmapsRef = useRef(bitmaps)
  const thumbsRef = useRef(thumbs)
  const baselinesRef = useRef(baselines)
  const clippedCache = useRef<Map<string, boolean>>(new Map())
  const viewport = useViewport()

  sessionRef.current = session
  bitmapsRef.current = bitmaps
  thumbsRef.current = thumbs
  baselinesRef.current = baselines

  useEffect(() => {
    return () => {
      dropSeqRef.current += 1
      for (const bitmap of bitmapsRef.current.values()) bitmap.close()
      bitmapsRef.current = new Map()
      for (const url of Object.values(thumbsRef.current)) URL.revokeObjectURL(url)
      thumbsRef.current = {}
    }
  }, [])

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
  }

  async function addFiles(files: File[]) {
    if (files.length === 0) return
    const seq = ++dropSeqRef.current
    const created: { job: DocJob; bitmap: ImageBitmap; thumb: string | null }[] = []

    for (const file of files) {
      let ingested
      try {
        ingested = await ingest(file)
      } catch (err) {
        if (err instanceof IngestError && err.code === 'heic') setWarnings((prev) => mergeWarnings(prev, [{ code: 'heic' }]))
        continue
      }
      if (seq !== dropSeqRef.current) {
        ingested.bitmap.close()
        for (const item of created) {
          item.bitmap.close()
          if (item.thumb) URL.revokeObjectURL(item.thumb)
        }
        return
      }
      const id = globalThis.crypto?.randomUUID?.() ?? `job-${++jobSeqRef.current}`
      const job: DocJob = {
        id,
        file,
        mode: 'document',
        warp: {
          kind: 'corners',
          quad: [
            { x: 0, y: 0 },
            { x: ingested.bitmap.width, y: 0 },
            { x: ingested.bitmap.width, y: ingested.bitmap.height },
            { x: 0, y: ingested.bitmap.height },
          ],
        },
        ops: documentDefaults(),
        aspect: 'auto',
        snapToPaper: true,
      }
      const thumb = await makeThumb(ingested.bitmap)
      if (seq !== dropSeqRef.current) {
        ingested.bitmap.close()
        if (thumb) URL.revokeObjectURL(thumb)
        for (const item of created) {
          item.bitmap.close()
          if (item.thumb) URL.revokeObjectURL(item.thumb)
        }
        return
      }
      created.push({ job, bitmap: ingested.bitmap, thumb })
    }

    if (created.length === 0) return
    const wasActiveNull = sessionRef.current.activeId === null

    const nextBitmaps = new Map(bitmapsRef.current)
    const nextThumbs = { ...thumbsRef.current }
    const nextBaselines = new Map(baselinesRef.current)
    for (const item of created) {
      nextBitmaps.set(item.job.id, item.bitmap)
      if (item.thumb) nextThumbs[item.job.id] = item.thumb
      nextBaselines.set(item.job.id, baselineOf(item.job))
    }
    bitmapsRef.current = nextBitmaps
    thumbsRef.current = nextThumbs
    baselinesRef.current = nextBaselines
    setBitmaps(nextBitmaps)
    setThumbs(nextThumbs)
    setBaselines(nextBaselines)

    const nextSession = addJobs(
      sessionRef.current,
      created.map((item) => item.job),
    )
    sessionRef.current = nextSession
    setSession(nextSession)

    if (wasActiveNull) {
      const first = created[0]
      viewport.fit(first.bitmap.width, first.bitmap.height)
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    void addFiles(Array.from(event.dataTransfer.files))
  }

  function handleChoose(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? [])
    // Reset so choosing the same file twice still fires onChange.
    event.currentTarget.value = ''
    void addFiles(files)
  }

  function handleSelect(id: string) {
    const next = setActive(sessionRef.current, id)
    if (next === sessionRef.current) return
    sessionRef.current = next
    setSession(next)
    const bitmap = bitmapsRef.current.get(id)
    if (bitmap) viewport.fit(bitmap.width, bitmap.height)
  }

  function handleRemove(id: string) {
    if (!sessionRef.current.jobs.some((job) => job.id === id)) return
    const wasActive = sessionRef.current.activeId === id

    const bitmap = bitmapsRef.current.get(id)
    if (bitmap) bitmap.close()
    const nextBitmaps = new Map(bitmapsRef.current)
    nextBitmaps.delete(id)

    const thumb = thumbsRef.current[id]
    if (thumb) URL.revokeObjectURL(thumb)
    const nextThumbs = { ...thumbsRef.current }
    delete nextThumbs[id]

    const nextBaselines = new Map(baselinesRef.current)
    nextBaselines.delete(id)
    clearHistory(id)
    clippedCache.current.delete(id)

    bitmapsRef.current = nextBitmaps
    thumbsRef.current = nextThumbs
    baselinesRef.current = nextBaselines
    setBitmaps(nextBitmaps)
    setThumbs(nextThumbs)
    setBaselines(nextBaselines)

    const next = removeJob(sessionRef.current, id)
    sessionRef.current = next
    setSession(next)

    if (wasActive) {
      const newActiveBitmap = next.activeId ? bitmapsRef.current.get(next.activeId) : undefined
      if (newActiveBitmap) viewport.fit(newActiveBitmap.width, newActiveBitmap.height)
    }
  }

  function updateActive(patch: Partial<DocJob>) {
    const active = sessionRef.current.jobs.find((job) => job.id === sessionRef.current.activeId)
    if (!active) return
    const next = updateJob(sessionRef.current, active.id, patch)
    sessionRef.current = next
    setSession(next)
  }

  function handleApplyPreset(id: PresetName) {
    const active = sessionRef.current.jobs.find((job) => job.id === sessionRef.current.activeId)
    if (!active) return
    const next = applyPreset(active, id)
    // Honor full returned fields (warp preserved by applyPreset).
    updateActive({ ops: next.ops, aspect: next.aspect, snapToPaper: next.snapToPaper, mode: next.mode })
  }

  const activeJob = session.activeId
    ? session.jobs.find((job) => job.id === session.activeId)
    : undefined
  const activeBitmap = activeJob ? bitmaps.get(activeJob.id) ?? null : null

  useEffect(() => {
    if (!activeJob) {
      setWarnings([])
      return
    }
    let cancelled = false
    const job = activeJob
    void (async () => {
      try {
        const res = await renderAsync({ mode: 'preview', file: job.file, warp: job.mode === 'document' ? job.warp : null, ops: job.ops })
        if (cancelled) return
        const out: Warning[] = [...res.warnings]
        let clipped = hasClippedHighlights(res.data)
        if (!clipped) {
          // Source-clipped is file-intrinsic: compute once per job id from the oriented sidecar bitmap (no re-decode).
          let sourceClipped = clippedCache.current.get(job.id)
          if (sourceClipped === undefined) {
            const srcBmp = bitmapsRef.current.get(job.id)
            if (srcBmp) {
              const c = new OffscreenCanvas(srcBmp.width, srcBmp.height)
              const ctx = c.getContext('2d')
              if (ctx) {
                ctx.drawImage(srcBmp, 0, 0)
                sourceClipped = hasClippedHighlights(ctx.getImageData(0, 0, srcBmp.width, srcBmp.height))
              } else {
                sourceClipped = false
              }
            } else {
              // Sidecar bitmap unavailable: skip source check (primary res.data check still applies).
              sourceClipped = false
            }
            clippedCache.current.set(job.id, sourceClipped)
          }
          clipped = sourceClipped
        }
        if (clipped) out.push({ code: 'clipped' })
        if (job.mode === 'document' && job.warp && job.aspect !== 'auto') {
          const r = resolveOutputSize(job.aspect, pinAspectOf(job.warp), { snap: job.snapToPaper, dpi: 300, receiptMaxMm: 508 })
          if (r.scaled) out.push({ code: 'receiptScaled' })
          if (r.letterbox) out.push({ code: 'letterboxed' })
        }
        // No await between this cancelled check and state commits; bitmap scan above is synchronous.
        if (cancelled) return
        // Preview pixels are drawn by Canvas (jobId-keyed); warnings are merged separately.
        setPreview({ jobId: job.id, data: res.data })
        // Preserve HEIC (drop-time) warning across preview recomputes.
        setWarnings((prev) => mergeWarnings(prev.filter((w) => w.code === 'heic'), out))
      } catch {
        /* keep previous warnings */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [activeJob])

  const dirtyIds = new Set(
    session.jobs.filter((job) => baselines.get(job.id) !== baselineOf(job)).map((job) => job.id),
  )
  const dimsById: Record<string, { w: number; h: number }> = {}
  for (const [id, b] of bitmaps) dimsById[id] = { w: b.width, h: b.height }

  return (
    <div
      className="app"
      data-testid="dropzone"
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <div className="app__topbar">
        <span className="app__name">{strings.appName}</span>
        <div className="app__topbar-actions">
          <button
            type="button"
            className="app__choose"
            onClick={() => fileInputRef.current?.click()}
          >
            {strings.chooseFiles}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            data-testid="file-input"
            onChange={handleChoose}
          />
          <button
            type="button"
            className="app__strip-toggle"
            aria-expanded={stripOpen}
            aria-controls="photo-strip"
            onClick={() => setStripOpen((open) => !open)}
          >
            {strings.toggleStrip}
          </button>
        </div>
      </div>
      <div className="app__body">
        <section
          id="photo-strip"
          aria-label={strings.strip}
          className={stripOpen ? 'app__strip app__strip--open' : 'app__strip'}
        >
          <Strip
            jobs={session.jobs}
            activeId={session.activeId}
            thumbs={thumbs}
            dirtyIds={dirtyIds}
            onSelect={handleSelect}
            onRemove={handleRemove}
          />
        </section>
        <section aria-label={strings.canvas} className="app__canvas">
          {activeBitmap ? null : <p className="app__empty">{strings.emptyHint}</p>}
          <Canvas
            bitmap={activeBitmap}
            viewport={viewport}
            preview={preview && preview.jobId === activeJob?.id ? preview.data : null}
          >
            <PinLayer
              bitmap={activeBitmap}
              warp={activeJob?.mode === 'document' ? activeJob.warp : null}
              onWarpChange={(warp: WarpModel) => updateActive({ warp })}
              viewport={viewport}
            />
          </Canvas>
        </section>
        <aside aria-label={strings.panel} className="app__panel">
          {activeJob ? (
            <AdjustPanel
              ops={activeJob.ops}
              mode={activeJob.mode}
              jobId={activeJob.id}
              onOpsChange={(ops: OpList) => updateActive({ ops })}
              onModeChange={(mode) => updateActive({ mode })}
              aspect={activeJob.aspect}
              snapToPaper={activeJob.snapToPaper}
              onApplyPreset={handleApplyPreset}
              onAspectChange={(aspect) => updateActive({ aspect })}
              onSnapChange={(snapToPaper) => updateActive({ snapToPaper })}
            />
          ) : (
            <AdjustPanel
              ops={fallbackOps}
              mode="document"
              jobId="none"
              onOpsChange={() => {}}
              onModeChange={() => {}}
            />
          )}
        </aside>
      </div>
      <footer aria-label={strings.footer} className="app__footer">
        <Warnings warnings={warnings} />
        <ExportBar jobs={session.jobs} activeId={session.activeId} dims={dimsById} />
      </footer>
    </div>
  )
}