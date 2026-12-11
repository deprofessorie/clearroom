import { renderCore } from '../worker/renderCore'
import type { RenderMode, RenderRequest, RenderResponse } from '../worker/renderCore'
import type { OpList, Warning, WarpModel } from '../core/types'

export type RenderAsyncRequest = {
  mode: RenderMode
  file: File
  warp: WarpModel | null
  ops: OpList
  outW?: number
  outH?: number
  maxPixels?: number
  /** Forces the no-worker path. Exists for the fallback test and for hosts without Worker. */
  inline?: boolean
}

export type RenderAsyncResult = {
  data: ImageData
  warnings: Warning[]
  width: number
  height: number
}

type Waiter = {
  resolve: (r: RenderAsyncResult) => void
  reject: (e: unknown) => void
}

type Batch = { req: RenderAsyncRequest; waiters: Waiter[] }
type LaneState = {
  scheduled?: Batch
  active?: Batch
  queued?: Batch
  microtaskScheduled?: boolean
}

const WORKER_FALLBACK = Symbol('worker-fallback')

function makeWorkerFallbackError(): Error {
  const err = new Error('worker unavailable; fallback inline')
  ;(err as Error & { [WORKER_FALLBACK]?: true })[WORKER_FALLBACK] = true
  return err
}

function isWorkerFallbackError(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as Record<symbol, unknown>)[WORKER_FALLBACK] === true
}

let worker: Worker | null = null
let workerFailed = false
let nextId = 1
let renderCount = 0
const pendingWorker = new Map<number, Waiter>()

let nextFileId = 1
const fileIds = new WeakMap<File, number>()
function fileId(file: File): number {
  let id = fileIds.get(file)
  if (id === undefined) {
    id = nextFileId++
    fileIds.set(file, id)
  }
  return id
}

function laneKey(req: RenderAsyncRequest): string {
  // Ops deliberately NOT in key (newest ops win within a lane).
  return JSON.stringify([
    fileId(req.file),
    req.mode,
    !!req.inline,
    req.maxPixels ?? null,
    req.outW ?? null,
    req.outH ?? null,
    JSON.stringify(req.warp),
  ])
}

const lanes = new Map<string, LaneState>()

/** Number of actual renders executed (not coalesced callers). Test/diagnostic hook. */
export function getRenderCount(): number {
  return renderCount
}

/** Resets the render counter. Test/diagnostic hook. */
export function resetRenderCount(): void {
  renderCount = 0
}

function getWorker(): Worker | null {
  if (workerFailed) return null
  if (worker) return worker
  try {
    const w = new Worker(new URL('../worker/pipeline.worker.ts', import.meta.url), {
      type: 'module',
    })
    w.onmessage = (ev: MessageEvent<RenderResponse>) => {
      const msg = ev.data
      const waiter = pendingWorker.get(msg.id)
      if (!waiter) return
      pendingWorker.delete(msg.id)
      if (msg.error) {
        waiter.reject(new Error(msg.error))
      } else {
        waiter.resolve({
          data: msg.data as ImageData,
          warnings: msg.warnings as Warning[],
          width: msg.width as number,
          height: msg.height as number,
        })
      }
    }
    w.onerror = () => {
      // Runtime worker failure: mark unusable and fail pending worker requests with
      // a sentinel so doRender can retry them inline.
      workerFailed = true
      worker = null
      const err = makeWorkerFallbackError()
      for (const [id, waiter] of pendingWorker) {
        pendingWorker.delete(id)
        waiter.reject(err)
      }
    }
    worker = w
    return w
  } catch {
    workerFailed = true
    worker = null
    return null
  }
}

async function doRender(req: RenderAsyncRequest): Promise<RenderAsyncResult> {
  renderCount += 1
  if (req.inline) {
    return renderCore(req)
  }
  const w = getWorker()
  if (!w) {
    return renderCore(req)
  }
  const id = nextId++
  const msg: RenderRequest = {
    id,
    mode: req.mode,
    file: req.file,
    warp: req.warp,
    ops: req.ops,
    outW: req.outW,
    outH: req.outH,
    maxPixels: req.maxPixels,
  }
  try {
    return await new Promise<RenderAsyncResult>((resolve, reject) => {
      pendingWorker.set(id, { resolve, reject })
      try {
        w.postMessage(msg)
      } catch {
        pendingWorker.delete(id)
        // Synchronous postMessage failure: treat as worker loss and retry inline.
        workerFailed = true
        worker = null
        reject(makeWorkerFallbackError())
      }
    })
  } catch (err) {
    if (isWorkerFallbackError(err)) {
      return renderCore(req)
    }
    throw err
  }
}

function finishLane(key: string, lane: LaneState, batch: Batch, outcome: { ok: true; res: RenderAsyncResult } | { ok: false; err: unknown }): void {
  // Resolve/reject only waiters still attached to this batch (transferred ones were moved out).
  if (outcome.ok) {
    for (const w of batch.waiters) w.resolve(outcome.res)
  } else {
    for (const w of batch.waiters) w.reject(outcome.err)
  }
  batch.waiters.length = 0

  if (lane.queued) {
    const next = lane.queued
    lane.queued = undefined
    lane.active = next
    void runActive(key, lane, next)
  } else {
    lane.active = undefined
    if (!lane.scheduled && !lane.microtaskScheduled) {
      lanes.delete(key)
    }
  }
}

async function runActive(key: string, lane: LaneState, batch: Batch): Promise<void> {
  try {
    const res = await doRender(batch.req)
    // If lane was removed/replaced unexpectedly, still resolve remaining waiters.
    finishLane(key, lane, batch, { ok: true, res })
  } catch (err) {
    finishLane(key, lane, batch, { ok: false, err })
  }
}

function scheduleLane(key: string, lane: LaneState): void {
  if (lane.microtaskScheduled) return
  lane.microtaskScheduled = true
  queueMicrotask(() => {
    lane.microtaskScheduled = false
    const batch = lane.scheduled
    lane.scheduled = undefined
    if (!batch) {
      if (!lane.active && !lane.queued) lanes.delete(key)
      return
    }
    lane.active = batch
    void runActive(key, lane, batch)
  })
}

/**
 * Renders a preview or export. Coalesces overlapping calls per lane (file identity,
 * mode, inline, size, warp) so at most one render is in-flight per lane: same-lane
 * callers during an in-flight render all resolve to the newest result. Same-tick
 * same-lane calls collapse into a single render (newest wins). Different lanes run
 * independently.
 */
export function renderAsync(req: RenderAsyncRequest): Promise<RenderAsyncResult> {
  return new Promise<RenderAsyncResult>((resolve, reject) => {
    const waiter = { resolve, reject }
    const key = laneKey(req)
    let lane = lanes.get(key)
    if (!lane) {
      lane = {}
      lanes.set(key, lane)
    }

    if (lane.active) {
      // Active render in flight for this lane: newest queued request wins.
      if (!lane.queued) {
        lane.queued = { req, waiters: [waiter] }
      } else {
        lane.queued.req = req
        lane.queued.waiters.push(waiter)
      }
      // Transfer active waiters so already-dispatched same-lane callers resolve with the newest result.
      if (lane.active.waiters.length > 0) {
        lane.queued.waiters.push(...lane.active.waiters)
        lane.active.waiters.length = 0
      }
      return
    }

    // No active render: coalesce into scheduled pre-microtask batch.
    if (!lane.scheduled) {
      lane.scheduled = { req, waiters: [waiter] }
      scheduleLane(key, lane)
    } else {
      lane.scheduled.req = req
      lane.scheduled.waiters.push(waiter)
    }
  })
}