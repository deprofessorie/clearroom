/**
 * Metadata stripping by re-encoding through a canvas.
 *
 * A canvas-encoded image carries no EXIF/GPS/XMP from the source, so this is
 * the default export path. ("Keep metadata" bypasses it via keepMetadata.) Runs
 * in a browser or a Web Worker (OffscreenCanvas only).
 */

const DEFAULT_STRIP_QUALITY = 0.92

function outputType(inputType: string): 'image/jpeg' | 'image/png' | 'image/webp' {
  if (inputType === 'image/jpeg' || inputType === 'image/png' || inputType === 'image/webp') {
    return inputType
  }
  // Default to PNG to avoid lossy surprises for unknown types.
  return 'image/png'
}

function clampQuality(quality: number): number {
  if (!Number.isFinite(quality)) return DEFAULT_STRIP_QUALITY
  return Math.min(1, Math.max(0, quality))
}

/**
 * Re-encode `blob` through a canvas so source metadata (EXIF, GPS, etc.) is dropped.
 *
 * Lossy by design: stripping metadata necessarily re-encodes the pixels, so JPEG/WEBP
 * output is recompressed (PNG stays lossless). The caller chooses `quality` (clamped
 * 0-1, default 0.92; use 0.95 for text-heavy documents) to control that tradeoff.
 */
export async function stripMetadata(blob: Blob, quality = DEFAULT_STRIP_QUALITY): Promise<Blob> {
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2D canvas context unavailable')
    // Draw the decoded pixels; the canvas buffer holds no source metadata.
    ctx.drawImage(bitmap, 0, 0)
    const type = outputType(blob.type)
    const options: ImageEncodeOptions =
      type === 'image/png' ? { type } : { type, quality: clampQuality(quality) }
    return await canvas.convertToBlob(options)
  } finally {
    bitmap.close()
  }
}

/**
 * Keep the original file bytes (and all embedded metadata such as EXIF/GPS) exactly
 * as-is. This is the explicit "keep metadata" bypass of {@link stripMetadata} — a
 * documented passthrough, not a re-encode.
 */
export async function keepMetadata(blob: Blob): Promise<Blob> {
  return blob
}
