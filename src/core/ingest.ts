/**
 * Ingest: the first stage that touches real pixels.
 *
 * One dropped `File` goes in; one RGBA bitmap comes out, already rotated to
 * the orientation the user sees, never larger than a bounded working size.
 * Everything downstream can assume an upright, RGBA, sized image.
 *
 * Decoding (`createImageBitmap`) and pixel readback (`OffscreenCanvas`) are the
 * only DOM APIs here. Both exist in a Worker, so this module stays usable off
 * the main thread. No React, no network, no learned models: the same bytes
 * always produce the same bitmap.
 */

/** Default ceiling on the working bitmap: 16 megapixels, about 64 MB of RGBA. */
export const MAX_WORKING_PIXELS = 16_000_000

/** Why a file could not become a bitmap. Mapped to sentences in `src/strings`. */
export type IngestErrorCode = 'heic' | 'corrupt' | 'unsupported'

/**
 * A typed ingest failure. User-visible sentences live in `src/strings/en.ts`;
 * this class carries a code, never prose. Oversized-but-readable images are not
 * errors: they are downscaled and flagged (`Ingested.guarded`), never thrown.
 */
export class IngestError extends Error {
  readonly code: IngestErrorCode

  constructor(code: IngestErrorCode) {
    super(code)
    this.name = 'IngestError'
    this.code = code
  }
}

/** A decoded, oriented, optionally downscaled working image. */
export type Ingested = {
  bitmap: ImageBitmap
  width: number
  height: number
  guarded: boolean
}

const HEIC_TYPES: ReadonlySet<string> = new Set(['image/heic', 'image/heif'])

/**
 * Decodes `file` to an upright `ImageBitmap`.
 *
 * - HEIC/HEIF is refused before decoding, with `code: 'heic'`.
 * - EXIF orientation is applied through `imageOrientation: 'from-image'`, so
 *   `width`/`height` describe the image as displayed, not as stored.
 * - Images above `maxPixels` are downscaled in one step with the same scale
 *   factor on both axes, so the aspect ratio holds, and `guarded` is set.
 */
export async function ingest(
  file: File,
  opts: { maxPixels?: number } = {},
): Promise<Ingested> {
  if (HEIC_TYPES.has(file.type.toLowerCase())) throw new IngestError('heic')

  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new IngestError('corrupt')
  }

  if (bitmap.width <= 0 || bitmap.height <= 0) {
    bitmap.close()
    throw new IngestError('unsupported')
  }

  const maxPixels = Math.max(1, opts.maxPixels ?? MAX_WORKING_PIXELS)
  if (bitmap.width * bitmap.height <= maxPixels) {
    return { bitmap, width: bitmap.width, height: bitmap.height, guarded: false }
  }

  const scale = Math.sqrt(maxPixels / (bitmap.width * bitmap.height))
  const resizeWidth = Math.max(1, Math.floor(bitmap.width * scale))
  const resizeHeight = Math.max(1, Math.floor(bitmap.height * scale))

  let resized: ImageBitmap
  try {
    resized = await createImageBitmap(bitmap, {
      resizeWidth,
      resizeHeight,
      resizeQuality: 'high',
    })
  } catch {
    bitmap.close()
    throw new IngestError('unsupported')
  }
  bitmap.close()

  return { bitmap: resized, width: resized.width, height: resized.height, guarded: true }
}

/**
 * Reads a bitmap back as RGBA pixels, flattened onto white.
 *
 * Drawing onto an opaque white canvas is the single place two normalisations
 * happen: alpha is composited over white, and greyscale/palette/indexed sources
 * are expanded to three equal or real channels. `getImageData` then returns
 * straight RGBA, so no other module repeats this work.
 */
export function toImageData(src: ImageBitmap): ImageData {
  const canvas = new OffscreenCanvas(src.width, src.height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable')

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(src, 0, 0)

  return ctx.getImageData(0, 0, canvas.width, canvas.height)
}
