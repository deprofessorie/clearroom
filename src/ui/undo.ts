import type { OpList } from '../core/types'

type Entry = { stack: OpList[]; pending: OpList | null; pendingAt: number }

const histories = new Map<string, Entry>()

function clone(ops: OpList): OpList {
  return JSON.parse(JSON.stringify(ops)) as OpList
}

function entryFor(id: string): Entry {
  let e = histories.get(id)
  if (!e) {
    e = { stack: [], pending: null, pendingAt: 0 }
    histories.set(id, e)
  }
  return e
}

/**
 * Records the ops list that existed before a change so it can be restored by undo.
 *
 * Coalescing: consecutive pushes within 400 ms keep the original pending snapshot and
 * only refresh the timestamp (a sliding window), so a continuous drag or two rapid
 * changes collapse into one undo step. When the window expires, the pending snapshot
 * is committed to the stack (capped at 100 entries, oldest dropped) and the new
 * snapshot becomes pending.
 */
export function pushHistory(id: string, opsBefore: OpList): void {
  const e = entryFor(id)
  const now = Date.now()
  if (e.pending !== null && now - e.pendingAt < 400) {
    e.pendingAt = now
    return
  }
  if (e.pending !== null) {
    e.stack.push(clone(e.pending))
    while (e.stack.length > 100) e.stack.shift()
  }
  e.pending = clone(opsBefore)
  e.pendingAt = now
}

/**
 * Returns the ops list to restore, or null when there is nothing to undo.
 *
 * Flush-then-pop: a pending (not-yet-committed) snapshot is returned first and
 * cleared; otherwise the most recent committed snapshot is popped.
 */
export function undoHistory(id: string): OpList | null {
  const e = histories.get(id)
  if (!e) return null
  if (e.pending !== null) {
    const p = e.pending
    e.pending = null
    return clone(p)
  }
  const prev = e.stack.pop()
  return prev ? clone(prev) : null
}

/** Drops all undo state for a job (e.g. when a new image is loaded). */
export function clearHistory(id: string): void {
  histories.delete(id)
}