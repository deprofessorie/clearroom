export type ToneParams = {
  black: number
  white: number
  exposure: number
  highlights: number
  shadows: number
}

const NEUTRAL: ToneParams = { black: 0, white: 255, exposure: 0, highlights: 0, shadows: 0 }

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

function smoothstep(u: number): number {
  const t = clamp01(u)
  return t * t * (3 - 2 * t)
}

function sanitize(t: ToneParams): ToneParams {
  // R54: replace non-finite with neutrals, then clamp to documented domains.
  // Domains: black/white 0..255 (8-bit points), exposure -4..4, highlights 0..1, shadows -1..1.
  let black = clamp(finiteOr(t.black, NEUTRAL.black), 0, 255)
  let white = clamp(finiteOr(t.white, NEUTRAL.white), 0, 255)
  if (white <= black) white = Math.min(255, black + 1)
  if (white <= black) black = Math.max(0, white - 1) // handles black==255 edge
  const exposure = clamp(finiteOr(t.exposure, NEUTRAL.exposure), -4, 4)
  const highlights = clamp(finiteOr(t.highlights, NEUTRAL.highlights), 0, 1)
  const shadows = clamp(finiteOr(t.shadows, NEUTRAL.shadows), -1, 1)
  return { black, white, exposure, highlights, shadows }
}

/**
 * The deterministic curve stages, before the monotonicity invariant pass.
 * Steps 1-6: decode -> remap -> exposure -> highlight knee -> shadow lift -> encode.
 */
export function buildRawLut(params: ToneParams): Uint8Array {
  const t = sanitize(params)
  const blackLin = Math.pow(t.black / 255, 2.2)
  const whiteLin = Math.pow(t.white / 255, 2.2)
  const range = whiteLin - blackLin
  const exposureMul = Math.pow(2, t.exposure)

  const K = 0.75
  const CEILING = 0.98
  const S = 0.35

  const lut = new Uint8Array(256)
  for (let i = 0; i < 256; i++) {
    // 1. decode to linear
    const x = Math.pow(i / 255, 2.2)
    // 2. black/white remap in linear
    let v = (x - blackLin) / range
    v = clamp01(v)
    // 3. exposure multiply
    v = v * exposureMul
    v = clamp01(v)
    // 4. highlight rolloff (soft knee above K), blended by highlights amount
    if (v > K) {
      const u = (v - K) / (1 - K) // 0..1 over [K,1]
      const rolled = K + (CEILING - K) * smoothstep(u)
      v = v + (rolled - v) * t.highlights
    }
    // 5. shadow lift below S (leave values >= S unchanged)
    if (v < S) {
      // positive shadows lifts, negative deepens. gamma-shaped curve.
      const gamma = 1 / (1 + t.shadows * 0.8)
      const lifted = Math.pow(Math.max(v, 0), gamma)
      // normalize so that at v==S we get exactly S (continuity at boundary)
      const liftedS = Math.pow(S, gamma)
      const scaled = liftedS > 0 ? (lifted / liftedS) * S : lifted
      // when shadows==0 gamma==1 => scaled==v, identity.
      v = clamp01(scaled)
    }
    // 6. gamma encode back to 8-bit
    const encoded = Math.pow(clamp01(v), 1 / 2.2) * 255
    const out = Math.round(encoded)
    lut[i] = out < 0 ? 0 : out > 255 ? 255 : out
  }

  return lut
}

/** Cumulative-max pass. Currently a no-op in the clamped domain; keeps the contract for stages added later. */
export function enforceMonotonic(lut: Uint8Array): Uint8Array {
  const out = new Uint8Array(lut)
  for (let i = 1; i < 256; i++) {
    if (out[i] < out[i - 1]) out[i] = out[i - 1]
  }
  return out
}

export function buildLut(params: ToneParams): Uint8Array {
  return enforceMonotonic(buildRawLut(params))
}

/** True if LUT is the exact identity i -> i. */
export function isIdentityLut(lut: Uint8Array): boolean {
  for (let i = 0; i < 256; i++) {
    if (lut[i] !== i) return false
  }
  return true
}
