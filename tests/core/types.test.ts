import { describe, expect, it } from 'vitest'
import { opDefaults } from '../../src/core/types'
import type { DocJob, OpList, PipelineInput } from '../../src/core/types'

const OP_KINDS = [
  'clarity',
  'detail',
  'flatten',
  'paper',
  'rotate',
  'scan',
  'tone',
  'vignetteFix',
  'vibrance',
  'whiteBalance',
] as const

describe('core contract', () => {
  it('describes a document job with a corners warp', () => {
    const job: DocJob = {
      id: 'a',
      file: new File([], 'x.jpg'),
      mode: 'document',
      warp: {
        kind: 'corners',
        quad: [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
          { x: 0, y: 1 },
        ],
      },
      ops: [],
      aspect: 'auto',
      snapToPaper: true,
    }

    expect(job.warp).toBeTruthy()
    expect(job.mode).toBe('document')
    expect(job.aspect).toBe('auto')
    expect(job.snapToPaper).toBe(true)
    expect(job.ops).toEqual([])
  })

  it('allows a job with no warp until pins are placed', () => {
    // A document job exists from the moment its file is dropped, before any
    // pin has been placed. A photo-mode job never carries a warp at all.
    const document: DocJob = {
      id: 'b',
      file: new File([], 'unpinned.jpg'),
      mode: 'document',
      warp: null,
      ops: [],
      aspect: 'auto',
      snapToPaper: true,
    }
    const photo: DocJob = {
      id: 'c',
      file: new File([], 'portrait.jpg'),
      mode: 'photo',
      warp: null,
      ops: [],
      aspect: 'auto',
      snapToPaper: false,
    }

    expect(document.warp).toBeNull()
    expect(photo.warp).toBeNull()

    // The null warp flows unchanged into the pipeline's shape. ImageData cannot
    // be constructed in Node (Vitest moves to browser mode in Task 3) and
    // runPipeline lands in Task 10, so the pixel-level no-warp assertion belongs
    // there; this pins the contract and is typechecked by the strict tsc run.
    const input: Omit<PipelineInput, 'data'> = {
      warp: document.warp,
      outW: 1200,
      outH: 800,
      ops: document.ops,
    }
    expect(input.warp).toBeNull()
    expect(input.outW).toBe(1200)
    expect(input.outH).toBe(800)
  })

  it('provides a default entry for every op kind', () => {
    expect(Object.keys(opDefaults).sort()).toEqual([
      'clarity',
      'detail',
      'flatten',
      'paper',
      'rotate',
      'scan',
      'tone',
      'vibrance',
      'vignetteFix',
      'whiteBalance',
    ])
  })

  it('tags each default with the op kind it belongs to', () => {
    for (const kind of OP_KINDS) {
      expect(opDefaults[kind].op).toBe(kind)
    }
  })

  it('uses genuinely neutral values, so applying a default changes nothing', () => {
    expect(opDefaults.clarity).toEqual({ op: 'clarity', amount: 0 })
    expect(opDefaults.detail).toEqual({ op: 'detail', denoise: 0, sharpen: 0 })
    expect(opDefaults.flatten).toEqual({ op: 'flatten', on: false, strength: 0 })
    expect(opDefaults.paper).toEqual({ op: 'paper', on: false, strength: 0 })
    expect(opDefaults.rotate).toEqual({ op: 'rotate', angle: 0 })
    expect(opDefaults.scan).toEqual({ op: 'scan', on: false, strength: 0 })
    expect(opDefaults.tone).toEqual({
      op: 'tone',
      black: 0,
      white: 255,
      exposure: 0,
      highlights: 0,
      shadows: 0,
    })
    expect(opDefaults.vibrance).toEqual({ op: 'vibrance', amount: 0 })
    expect(opDefaults.vignetteFix).toEqual({ op: 'vignetteFix', amount: 0 })
    expect(opDefaults.whiteBalance).toEqual({
      op: 'whiteBalance',
      on: false,
      mode: 'auto',
      point: null,
      preset: null,
    })
  })

  it('builds an OpList holding all ten kinds', () => {
    const ops: OpList = OP_KINDS.map((kind) => ({ ...opDefaults[kind] }))
    expect(ops).toHaveLength(10)
  })
})
