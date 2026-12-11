import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { OpList } from '../../src/core/types'
import { clearHistory, pushHistory, undoHistory } from '../../src/ui/undo'

function ops(sharpen: number): OpList {
  return [{ op: 'detail', denoise: 0, sharpen }]
}

describe('undo history', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    clearHistory('a')
    clearHistory('b')
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('pushes and undoes a single entry', () => {
    pushHistory('a', ops(0))
    expect(undoHistory('a')).toEqual(ops(0))
    expect(undoHistory('a')).toBeNull()
  })

  it('collapses two changes 40 ms apart into one entry', () => {
    pushHistory('a', ops(0))
    vi.advanceTimersByTime(40)
    pushHistory('a', ops(0.4))
    expect(undoHistory('a')).toEqual(ops(0))
    expect(undoHistory('a')).toBeNull()
  })

  it('keeps a sliding drag as one entry', () => {
    pushHistory('a', ops(0))
    vi.advanceTimersByTime(300)
    pushHistory('a', ops(0.3))
    vi.advanceTimersByTime(300)
    pushHistory('a', ops(0.6))
    expect(undoHistory('a')).toEqual(ops(0))
    expect(undoHistory('a')).toBeNull()
  })

  it('commits the prior pending entry after the window expires', () => {
    pushHistory('a', ops(0))
    vi.advanceTimersByTime(401)
    pushHistory('a', ops(0.5))
    expect(undoHistory('a')).toEqual(ops(0.5))
    expect(undoHistory('a')).toEqual(ops(0))
    expect(undoHistory('a')).toBeNull()
  })

  it('isolates histories per id', () => {
    pushHistory('a', ops(0.1))
    pushHistory('b', ops(0.2))
    expect(undoHistory('a')).toEqual(ops(0.1))
    expect(undoHistory('b')).toEqual(ops(0.2))
  })

  it('clones snapshots so later mutation does not leak', () => {
    const original = ops(0.1)
    pushHistory('a', original)
    original[0] = { op: 'detail', denoise: 1, sharpen: 1 }

    const undone = undoHistory('a')
    expect(undone).toEqual(ops(0.1))
    if (!undone) throw new Error('expected undo entry')
    undone[0] = { op: 'detail', denoise: 0.9, sharpen: 0.9 }

    pushHistory('a', ops(0.2))
    expect(undoHistory('a')).toEqual(ops(0.2))
  })

  it('clearHistory removes the entry', () => {
    pushHistory('a', ops(0))
    clearHistory('a')
    expect(undoHistory('a')).toBeNull()
  })
})