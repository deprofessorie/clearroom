import { useState } from 'react'
import type { DocJob, Pt, WarpModel } from '../core/types'
import { resolveOutputSize } from '../core/geometry/aspect'
import { toJpeg, toPng } from '../core/export/encode'
import { buildPdf } from '../core/export/pdf'
import { renderAsync } from './useRenderer'
import { strings } from '../strings/en'
import './ExportBar.css'

type Dims = { w: number; h: number }
export type ExportSize = { outW: number; outH: number; widthMm: number; heightMm: number }

function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function cornersOf(warp: WarpModel): [Pt, Pt, Pt, Pt] {
  if (warp.kind === 'corners') return warp.quad
  if (warp.kind === 'curved') {
    const e = warp.edges
    return [e.top[0], e.top[2], e.bottom[0], e.bottom[2]]
  }
  const { nodes, cols, rows } = warp.mesh
  return [nodes[0], nodes[cols - 1], nodes[(rows - 1) * cols + (cols - 1)], nodes[(rows - 1) * cols]]
}

export function pinAspectOf(warp: WarpModel): number {
  const q = cornersOf(warp)
  const horiz = (dist(q[0], q[1]) + dist(q[3], q[2])) / 2
  const vert = (dist(q[0], q[3]) + dist(q[1], q[2])) / 2
  return horiz / vert
}

export function exportSizeFor(job: DocJob, dims: Dims): ExportSize {
  const mm300 = (px: number) => (px / 300) * 25.4
  if (job.mode !== 'document' || !job.warp) {
    return { outW: dims.w, outH: dims.h, widthMm: mm300(dims.w), heightMm: mm300(dims.h) }
  }
  const p = pinAspectOf(job.warp)
  if (job.aspect === 'auto') {
    const long = Math.max(dims.w, dims.h)
    let outW: number
    let outH: number
    if (Number.isFinite(p) && p >= 1) {
      outW = long
      outH = Math.max(1, Math.round(long / p))
    } else if (Number.isFinite(p) && p > 0) {
      outH = long
      outW = Math.max(1, Math.round(long * p))
    } else {
      outW = dims.w
      outH = dims.h
    }
    return { outW, outH, widthMm: mm300(outW), heightMm: mm300(outH) }
  }
  const r = resolveOutputSize(job.aspect, p, { snap: job.snapToPaper, dpi: 300, receiptMaxMm: 508 })
  return { outW: r.width, outH: r.height, widthMm: r.widthMm, heightMm: r.heightMm }
}

async function renderJob(job: DocJob, dims: Dims): Promise<{ res: { data: ImageData }; size: ExportSize }> {
  const size = exportSizeFor(job, dims)
  const res = await renderAsync({
    mode: 'export',
    file: job.file,
    warp: job.mode === 'document' ? job.warp : null,
    ops: job.ops,
    outW: size.outW,
    outH: size.outH,
  })
  return { res, size }
}

export async function exportCurrent(job: DocJob, dims: Dims, format: 'jpeg' | 'png'): Promise<Blob> {
  const { res } = await renderJob(job, dims)
  return format === 'jpeg' ? toJpeg(res.data) : toPng(res.data)
}

export async function exportAllAsPdf(
  jobs: DocJob[],
  dimsOf: (id: string) => Dims | undefined,
): Promise<Blob> {
  const pages: { jpeg: Blob; widthMm: number; heightMm: number }[] = []
  for (const job of jobs) {
    const dims = dimsOf(job.id)
    if (!dims) throw new Error('missing bitmap dims for job')
    const { res, size } = await renderJob(job, dims)
    pages.push({ jpeg: await toJpeg(res.data), widthMm: size.widthMm, heightMm: size.heightMm })
  }
  return buildPdf(pages)
}

function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function baseName(file: File): string {
  return file.name.replace(/\.[^.]+$/, '') || 'export'
}

function formatMp(size: ExportSize): string {
  const mp = (size.outW * size.outH) / 1e6
  return mp >= 10 ? `${Math.round(mp)} MP` : `${mp.toFixed(1)} MP`
}

export function ExportBar(props: { jobs: DocJob[]; activeId: string | null; dims: Readonly<Record<string, Dims>> }) {
  const { jobs, activeId, dims } = props
  const active = jobs.find((j) => j.id === activeId) ?? null
  const activeDims = active ? dims[active.id] : undefined
  const activeSize = active && activeDims ? exportSizeFor(active, activeDims) : null
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  const run = async (kind: string, fn: () => Promise<void>) => {
    setBusy(kind)
    setFailed(false)
    try {
      await fn()
    } catch {
      setFailed(true)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="export-bar">
      <button
        type="button"
        disabled={!active || !activeDims || busy !== null}
        onClick={() => {
          if (!active || !activeDims) return
          void run('jpg', async () => {
            downloadBlob(await exportCurrent(active, activeDims, 'jpeg'), `${baseName(active.file)}.jpg`)
          })
        }}
      >
        {activeSize ? `${strings.exportJpg} (${formatMp(activeSize)})` : strings.exportJpg}
      </button>
      <button
        type="button"
        disabled={!active || !activeDims || busy !== null}
        onClick={() => {
          if (!active || !activeDims) return
          void run('png', async () => {
            downloadBlob(await exportCurrent(active, activeDims, 'png'), `${baseName(active.file)}.png`)
          })
        }}
      >
        {activeSize ? `${strings.exportPng} (${formatMp(activeSize)})` : strings.exportPng}
      </button>
      <button
        type="button"
        disabled={jobs.length === 0 || busy !== null}
        onClick={() => {
          void run('pdf', async () => {
            downloadBlob(await exportAllAsPdf(jobs, (id) => dims[id]), 'clearroom.pdf')
          })
        }}
      >
        {strings.pdfAll}
      </button>
      {failed ? <span role="status">{strings.exportFailed}</span> : null}
    </div>
  )
}