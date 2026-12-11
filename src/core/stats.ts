/**
 * Luma / stats helpers (Rec.709, 0-255 scale).
 * Production oracle; Task 13 imports `percentile` from here.
 */

export function lumaAt(data: Uint8ClampedArray, i: number): number {
  return 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
}

export function meanLuma(data: ImageData): number {
  let sum = 0
  let n = 0
  const d = data.data
  for (let i = 0; i < d.length; i += 4) {
    sum += lumaAt(d, i)
    n++
  }
  return n === 0 ? 0 : sum / n
}

export function stdLuma(data: ImageData): number {
  let sum = 0
  let sumSq = 0
  let n = 0
  const d = data.data
  for (let i = 0; i < d.length; i += 4) {
    const v = lumaAt(d, i)
    sum += v
    sumSq += v * v
    n++
  }
  if (n === 0) return 0
  const mean = sum / n
  return Math.sqrt(Math.max(0, sumSq / n - mean * mean))
}

/**
 * Luma percentile. `p` is 0-1 (clamped). Result is a luma value in 0-255.
 * NOTE: p is 0-1 (NOT 0-100). percentile(img, 20) clamps to 1 and returns 255.
 */
export function percentile(data: ImageData, p: number): number {
  const pp = Math.max(0, Math.min(1, p))
  const hist = new Uint32Array(256)
  let n = 0
  const d = data.data
  for (let i = 0; i < d.length; i += 4) {
    const v = Math.max(0, Math.min(255, Math.round(lumaAt(d, i))))
    hist[v]++
    n++
  }
  if (n === 0) return 0
  const target = pp * n
  let cumulative = 0
  for (let bin = 0; bin < 256; bin++) {
    cumulative += hist[bin]
    if (cumulative >= target) return bin
  }
  return 255
}

/**
 * Clipped-highlight detection: true when >0.5% of pixels have all channels >=254.
 * Calibrated against fixtures: blown.jpg patch is solid 255 (~15% of pixels);
 * receipt.jpg paper maxes at 235, so ordinary white paper never triggers.
 */
export function hasClippedHighlights(data: ImageData): boolean {
  const d = data.data
  const total = data.width * data.height
  if (total <= 0) return false
  let clipped = 0
  for (let i = 0; i < d.length; i += 4) {
    if (d[i] >= 254 && d[i + 1] >= 254 && d[i + 2] >= 254) clipped++
  }
  return clipped / total > 0.005
}
