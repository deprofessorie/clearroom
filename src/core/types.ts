/**
 * The Clearroom core contract: `ImageData -> OpList -> ImageData`.
 *
 * This module is types plus one data object. It has no React, no DOM access
 * (the `ImageData` and `File` references are type-only), no globals and no
 * state, so the same contract is used unchanged by the browser, a Web Worker,
 * Node, a future server and a future Windows host.
 *
 * Determinism is architectural: every op below describes a fixed arithmetic
 * pixel operation. There is no learned model, no seed, no randomness and no
 * network call anywhere in this contract.
 */

/** A point in image space, in pixels. */
export type Pt = { x: number; y: number }

/** Four corners, clockwise from top-left: TL, TR, BR, BL. */
export type Quad = [Pt, Pt, Pt, Pt]

/**
 * A row-major 3x3 matrix as nine numbers:
 * `[a, b, c, d, e, f, g, h, i]`.
 */
export type Mat3 = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
]

/**
 * A quadratic Bezier edge as start, control and end points.
 * Each edge runs clockwise around the paper.
 */
export type CurvedEdges = {
  top: [Pt, Pt, Pt]
  right: [Pt, Pt, Pt]
  bottom: [Pt, Pt, Pt]
  left: [Pt, Pt, Pt]
}

/** A row-major node lattice. The node at (col, row) is `nodes[row * cols + col]`. */
export type MeshSpec = { cols: number; rows: number; nodes: Pt[] }

/**
 * The three warp models from the spec. All three reduce to a dense grid of
 * source positions, so one renderer and one exporter serve all of them.
 */
export type WarpModel =
  | { kind: 'corners'; quad: Quad }
  | { kind: 'curved'; edges: CurvedEdges }
  | { kind: 'grid'; mesh: MeshSpec }

/** Light-source presets for manual white balance. */
export type LightSource = 'daylight' | 'fluorescent' | 'mixed' | 'warm'

/** How white balance is driven: automatically, from a tapped point, or from a preset. */
export type WhiteBalanceMode = 'auto' | 'point' | 'preset'

/** Straighten by a signed angle in degrees. Neutral angle is 0. */
export type RotateOp = { op: 'rotate'; angle: number }

/** Illumination flattening. `strength` is 0-1; 0 is the identity. */
export type FlattenOp = { op: 'flatten'; on: boolean; strength: number }

/** Paper neutralisation: push the measured paper white to neutral without touching ink. */
export type PaperOp = { op: 'paper'; on: boolean; strength: number }

/** White balance. Neutral is `on: false` in the default `auto` mode. */
export type WhiteBalanceOp = {
  op: 'whiteBalance'
  on: boolean
  mode: WhiteBalanceMode
  point: Pt | null
  preset: LightSource | null
}

/** Tone curve parameters, applied as one monotonic 256-entry LUT. */
export type ToneOp = {
  op: 'tone'
  black: number
  white: number
  exposure: number
  highlights: number
  shadows: number
}

/** Soft Sauvola clean-scan. `strength` is 0-1; 0 is the identity. */
export type ScanOp = { op: 'scan'; on: boolean; strength: number }

/** Local contrast. `amount` is 0-1; 0 is the identity. */
export type ClarityOp = { op: 'clarity'; amount: number }

/** Saturation weighted by existing saturation. `amount` is 0-1; 0 is the identity. */
export type VibranceOp = { op: 'vibrance'; amount: number }

/** Lens vignette correction. `amount` is 0-1; 0 is the identity. */
export type VignetteFixOp = { op: 'vignetteFix'; amount: number }

/** Bilateral denoise and luminance unsharp mask. Both are 0-1; 0 is the identity. */
export type DetailOp = { op: 'detail'; denoise: number; sharpen: number }

/**
 * Every adjustment the pipeline can apply. Position in an `OpList` never
 * matters: the pipeline applies a fixed, documented order.
 */
export type Op =
  | RotateOp
  | FlattenOp
  | PaperOp
  | WhiteBalanceOp
  | ToneOp
  | ScanOp
  | ClarityOp
  | VibranceOp
  | VignetteFixOp
  | DetailOp

/** An adjustment list. Serialisable as JSON and replayable on any host. */
export type OpList = Op[]

/** Output geometry: auto from the pins, or a named paper shape. */
export type AspectPreset = 'auto' | 'a4' | 'a5' | 'id1' | 'receipt'

/** Exactly the warning codes the UI maps to plain sentences. */
export type WarningCode =
  | 'clipped'
  | 'lowConfidenceCorners'
  | 'letterboxed'
  | 'guardedResolution'
  | 'heic'
  | 'noWebGL'
  | 'receiptScaled'
  | 'degenerateQuad'

/**
 * A warning is a code, never a message: user-visible text lives in
 * `src/strings/en.ts`. Warnings are reported, not thrown.
 */
export type Warning = { code: WarningCode }

/** One image in the session, with everything needed to reproduce its export. */
export type DocJob = {
  id: string
  file: File
  mode: 'document' | 'photo'
  /**
   * Null on purpose, in two cases: a job exists from the moment its file is
   * dropped, before any pin has been placed, and photo-mode jobs never carry a
   * warp at all. A run with `warp: null` passes the image through at its own
   * geometry, so callers never have to invent a fake warp.
   */
  warp: WarpModel | null
  ops: OpList
  aspect: AspectPreset
  snapToPaper: boolean
}

/** A single deterministic pipeline run. `warp: null` skips geometry. */
export type PipelineInput = {
  data: ImageData
  warp: WarpModel | null
  outW: number
  outH: number
  ops: OpList
}

/** The resulting pixels plus every warning raised along the way. */
export type PipelineOutput = {
  data: ImageData
  warnings: Warning[]
}

/** Maps each op kind to its own variant, so each default is checked against the right shape. */
type DefaultsByKind = { [K in Op['op']]: Extract<Op, { op: K }> }

/**
 * Each op's neutral value: applying it leaves every pixel unchanged. The
 * pipeline skips any op equal to its default, which is what makes neutral
 * settings free and lets "Reset" be data rather than code.
 *
 * Neutral choices that deserve a note:
 * - `rotate` 0 degrees, `tone` black 0 / white 255 / no exposure, rolloff or
 *   shadow lift, and every `amount`/`strength` 0 are mathematical identities.
 * - `flatten`, `paper` and `scan` are gated by `on: false`; their strength is
 *   held at 0 so a reset is unambiguous.
 * - `whiteBalance` sits in `auto` mode but `on: false`, because no automatic
 *   balance is an identity on an already-cast image. Enabling it opts in to
 *   the shades-of-grey estimate.
 */
export const opDefaults = {
  clarity: { op: 'clarity', amount: 0 },
  detail: { op: 'detail', denoise: 0, sharpen: 0 },
  flatten: { op: 'flatten', on: false, strength: 0 },
  paper: { op: 'paper', on: false, strength: 0 },
  rotate: { op: 'rotate', angle: 0 },
  scan: { op: 'scan', on: false, strength: 0 },
  tone: {
    op: 'tone',
    black: 0,
    white: 255,
    exposure: 0,
    highlights: 0,
    shadows: 0,
  },
  vignetteFix: { op: 'vignetteFix', amount: 0 },
  vibrance: { op: 'vibrance', amount: 0 },
  whiteBalance: {
    op: 'whiteBalance',
    on: false,
    mode: 'auto',
    point: null,
    preset: null,
  },
} as const satisfies DefaultsByKind
