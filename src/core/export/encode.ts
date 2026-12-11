/**
 * Encode finished RGBA pixels to downloadable image bytes.
 *
 * Runs in a browser or a Web Worker (OffscreenCanvas only, no DOM globals).
 * JPEG is lossy and composites alpha over black; PNG is lossless and preserves
 * every RGBA byte exactly.
 */

function clampQuality(quality: number): number {
  if (!Number.isFinite(quality)) return 0.92
  return Math.min(1, Math.max(0, quality))
}

function canvasContext(width: number, height: number): {
  canvas: OffscreenCanvas
  ctx: OffscreenCanvasRenderingContext2D
} {
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2D canvas context unavailable')
  return { canvas, ctx }
}

/** Encode as JPEG. Alpha is composited over black; quality is clamped to 0-1 (default 0.92). */
export async function toJpeg(data: ImageData, quality = 0.92): Promise<Blob> {
  const { canvas, ctx } = canvasContext(data.width, data.height)
  // Composite over black so any transparent pixel becomes deterministic in JPEG.
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, data.width, data.height)
  const bitmap = await createImageBitmap(data)
  try {
    ctx.drawImage(bitmap, 0, 0)
  } finally {
    bitmap.close()
  }
  return canvas.convertToBlob({ type: 'image/jpeg', quality: clampQuality(quality) })
}

/** Encode as lossless PNG, preserving every RGBA pixel byte-for-byte. */
export async function toPng(data: ImageData): Promise<Blob> {
  const { canvas, ctx } = canvasContext(data.width, data.height)
  // putImageData writes the exact pixel values (no alpha compositing).
  ctx.putImageData(data, 0, 0)
  return canvas.convertToBlob({ type: 'image/png' })
}
