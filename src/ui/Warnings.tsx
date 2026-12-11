import type { Warning, WarningCode } from '../core/types'
import { strings } from '../strings/en'
import './Warnings.css'

const TEXT: Record<WarningCode, string> = {
  clipped: strings.warnClipped,
  lowConfidenceCorners: strings.warnLowConfidence,
  letterboxed: strings.warnLetterboxed,
  guardedResolution: strings.warnGuardedResolution,
  heic: strings.warnHeic,
  noWebGL: strings.warnNoWebGL,
  receiptScaled: strings.warnReceiptScaled,
  degenerateQuad: strings.warnDegenerateQuad,
}

export function Warnings({ warnings }: { warnings: Warning[] }) {
  const seen = new Set<WarningCode>()
  const unique: Warning[] = []
  for (const w of warnings) {
    if (seen.has(w.code)) continue
    seen.add(w.code)
    unique.push(w)
  }
  return (
    <div role="status" className="warnings">
      {unique.map((w) => (
        <p key={w.code} className="warnings__item">
          {TEXT[w.code]}
        </p>
      ))}
    </div>
  )
}
