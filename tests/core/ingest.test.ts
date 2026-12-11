import { describe, expect, it } from 'vitest'
import { IngestError, ingest, toImageData } from '../../src/core/ingest'
import { fixture } from '../helpers'

/** Reads a JPEG's stored SOF dimensions and EXIF orientation tag directly. */
function jpegFacts(bytes: ArrayBuffer): { width: number; height: number; orientation: number } {
  const view = new DataView(bytes)
  let offset = 2 // skip SOI
  let width = 0
  let height = 0
  let orientation = 0

  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) break
    const marker = view.getUint8(offset + 1)
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    const length = view.getUint16(offset + 2)
    if (marker === 0xe1 && view.getUint32(offset + 4) === 0x45786966) {
      const tiff = offset + 10
      const little = view.getUint16(tiff) === 0x4949
      const ifd = tiff + view.getUint32(tiff + 4, little)
      const count = view.getUint16(ifd, little)
      for (let i = 0; i < count; i += 1) {
        const entry = ifd + 2 + i * 12
        if (view.getUint16(entry, little) === 0x0112) {
          orientation = view.getUint16(entry + 8, little)
        }
      }
    }
    if (marker === 0xc0) {
      height = view.getUint16(offset + 5)
      width = view.getUint16(offset + 7)
    }
    offset += 2 + length
  }
  return { width, height, orientation }
}

describe('ingest', () => {
  it('flattens a transparent PNG onto white', async () => {
    const d = toImageData((await ingest(await fixture('alpha.png'))).bitmap)
    expect([d.data[0], d.data[1], d.data[2], d.data[3]]).toEqual([255, 255, 255, 255])
    // The next pixel is opaque red, so a blank white canvas cannot pass above.
    expect([d.data[4], d.data[5], d.data[6], d.data[7]]).toEqual([255, 32, 32, 255])
  })

  it('normalises greyscale to 3 equal channels', async () => {
    const d = toImageData((await ingest(await fixture('grey.png'))).bitmap)
    expect(d.data[0]).toBe(d.data[1])
    expect(d.data[1]).toBe(d.data[2])
    // The fixture's first sample is 64; equal channels alone would also pass
    // for an all-black canvas.
    expect(d.data[0]).toBe(64)
  })

  it('expands a palette-indexed PNG to real colour, not black', async () => {
    const d = toImageData((await ingest(await fixture('palette.png'))).bitmap)
    expect(d.data[3]).toBe(255)
    expect([d.data[0], d.data[1], d.data[2]]).not.toEqual([0, 0, 0])
    expect([d.data[0], d.data[1], d.data[2]]).toEqual([220, 40, 40])
  })

  it('guards oversized images without throwing', async () => {
    const r = await ingest(await fixture('huge.jpg'), { maxPixels: 1_000_000 })
    expect(r.guarded).toBe(true)
    expect(r.width * r.height).toBeLessThanOrEqual(1_000_000)
    // Downscale must preserve the 1600x1000 aspect ratio, not squash it.
    expect(Math.abs(r.width / r.height - 1600 / 1000)).toBeLessThan(0.01)
    expect(r.bitmap.width).toBe(r.width)
    expect(r.bitmap.height).toBe(r.height)
  })

  it('rejects a truncated JPEG with a typed error', async () => {
    const file = await fixture('broken.jpg')
    const bytes = new Uint8Array(await file.arrayBuffer())
    // A real JPEG (SOI present) whose scan was cut off (no EOI marker).
    expect([bytes[0], bytes[1]]).toEqual([0xff, 0xd8])
    expect([bytes[bytes.length - 2], bytes[bytes.length - 1]]).not.toEqual([0xff, 0xd9])

    await expect(ingest(file)).rejects.toBeInstanceOf(IngestError)
    await expect(ingest(file)).rejects.toMatchObject({ code: 'corrupt' })
  })

  it('applies EXIF orientation before reporting dimensions', async () => {
    const file = await fixture('exif6.jpg')
    const stored = jpegFacts(await file.arrayBuffer())
    // Stored as landscape pixels carrying Orientation 6...
    expect([stored.width, stored.height]).toEqual([120, 80])
    expect(stored.orientation).toBe(6)

    const r = await ingest(file)
    // ...and ingest reports the geometry the user actually sees.
    expect(r.width).toBeLessThan(r.height)
    expect([r.width, r.height]).toEqual([80, 120])
    expect(r.guarded).toBe(false)
  })

  it('classifies HEIC by MIME type before attempting a decode', async () => {
    const file = new File([new Uint8Array(4)], 'photo.heic', { type: 'image/heic' })
    await expect(ingest(file)).rejects.toBeInstanceOf(IngestError)
    await expect(ingest(file)).rejects.toMatchObject({ code: 'heic' })
  })
})
