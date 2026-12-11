import { describe, expect, it } from 'vitest'
import type { DocJob } from '../../src/core/types'
import { addJobs, createSession, removeJob, setActive, updateJob } from '../../src/ui/session'

function makeJob(id: string): DocJob {
  return {
    id,
    file: new File(['x'], `${id}.png`, { type: 'image/png' }),
    mode: 'document',
    warp: null,
    ops: [],
    aspect: 'auto',
    snapToPaper: true,
  }
}

describe('session', () => {
  it('createSession is empty', () => {
    expect(createSession()).toEqual({ jobs: [], activeId: null })
  })

  it('addJobs to empty activates first', () => {
    const a = makeJob('a')
    const b = makeJob('b')
    const next = addJobs(createSession(), [a, b])
    expect(next.jobs).toEqual([a, b])
    expect(next.activeId).toBe('a')
  })

  it('addJobs preserves existing active', () => {
    const a = makeJob('a')
    const b = makeJob('b')
    const c = makeJob('c')
    const s = addJobs(createSession(), [a, b])
    const next = addJobs(s, [c])
    expect(next.activeId).toBe('a')
    expect(next.jobs.map((j) => j.id)).toEqual(['a', 'b', 'c'])
  })

  it('addJobs empty unchanged', () => {
    const s = addJobs(createSession(), [makeJob('a')])
    expect(addJobs(s, [])).toBe(s)
  })

  it('setActive known/unknown', () => {
    const a = makeJob('a')
    const b = makeJob('b')
    const s = addJobs(createSession(), [a, b])
    const next = setActive(s, 'b')
    expect(next.activeId).toBe('b')
    expect(setActive(s, 'missing')).toBe(s)
    expect(setActive(next, 'b')).toBe(next)
  })

  it('removeJob non-active keeps active', () => {
    const a = makeJob('a')
    const b = makeJob('b')
    const s = addJobs(createSession(), [a, b])
    const next = removeJob(s, 'b')
    expect(next.activeId).toBe('a')
    expect(next.jobs.map((j) => j.id)).toEqual(['a'])
  })

  it('remove active middle -> next', () => {
    const a = makeJob('a')
    const b = makeJob('b')
    const c = makeJob('c')
    const s = setActive(addJobs(createSession(), [a, b, c]), 'b')
    const next = removeJob(s, 'b')
    expect(next.activeId).toBe('c')
    expect(next.jobs.map((j) => j.id)).toEqual(['a', 'c'])
  })

  it('remove active last -> previous', () => {
    const a = makeJob('a')
    const b = makeJob('b')
    const s = setActive(addJobs(createSession(), [a, b]), 'b')
    const next = removeJob(s, 'b')
    expect(next.activeId).toBe('a')
  })

  it('remove only -> {jobs:[],activeId:null}', () => {
    const a = makeJob('a')
    const s = addJobs(createSession(), [a])
    expect(removeJob(s, 'a')).toEqual({ jobs: [], activeId: null })
  })

  it('remove unknown unchanged', () => {
    const s = addJobs(createSession(), [makeJob('a')])
    expect(removeJob(s, 'missing')).toBe(s)
  })

  it('updateJob patch-only-target + other refs toBe original + original session untouched', () => {
    const a = makeJob('a')
    const b = makeJob('b')
    const s = addJobs(createSession(), [a, b])
    const next = updateJob(s, 'a', { mode: 'photo' })
    expect(next).not.toBe(s)
    expect(next.jobs[0]).not.toBe(a)
    expect(next.jobs[0].mode).toBe('photo')
    expect(next.jobs[0].id).toBe('a')
    expect(next.jobs[1]).toBe(b)
    expect(s.jobs[0].mode).toBe('document')
    expect(s.jobs[0]).toBe(a)
  })
})