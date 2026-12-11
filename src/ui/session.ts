import type { DocJob } from '../core/types'

/** One multi-image editing session. */
export type Session = {
  jobs: DocJob[]
  activeId: string | null
}

/** Creates an empty session with no jobs and no active job. */
export function createSession(): Session {
  return { jobs: [], activeId: null }
}

/**
 * Appends jobs to the session. An empty jobs array returns the session unchanged.
 * When jobs are added, the active job becomes the first appended job only when
 * there was no active job; otherwise the existing active job is preserved.
 */
export function addJobs(s: Session, jobs: DocJob[]): Session {
  if (jobs.length === 0) return s
  return {
    jobs: [...s.jobs, ...jobs],
    activeId: s.activeId ?? jobs[0].id,
  }
}

/** Switches the active job. An unknown or already-active id returns the session unchanged. */
export function setActive(s: Session, id: string): Session {
  if (id === s.activeId) return s
  if (!s.jobs.some((job) => job.id === id)) return s
  return { ...s, activeId: id }
}

/**
 * Removes a job by id. An unknown id returns the session unchanged. When the
 * removed job was active, the next job becomes active; if there is no next job,
 * the previous job becomes active; if none remain, activeId becomes null.
 */
export function removeJob(s: Session, id: string): Session {
  const idx = s.jobs.findIndex((job) => job.id === id)
  if (idx === -1) return s
  const jobs = s.jobs.filter((job) => job.id !== id)
  if (s.activeId !== id) return { jobs, activeId: s.activeId }
  const activeId = jobs[idx]?.id ?? jobs[idx - 1]?.id ?? null
  return { jobs, activeId }
}

/**
 * Patches one job by id. An unknown id returns the session unchanged. The
 * changed job is a fresh object; other job objects keep the same references.
 */
export function updateJob(s: Session, id: string, patch: Partial<DocJob>): Session {
  const idx = s.jobs.findIndex((job) => job.id === id)
  if (idx === -1) return s
  const jobs = s.jobs.map((job, i) => (i === idx ? { ...job, ...patch } : job))
  return { jobs, activeId: s.activeId }
}