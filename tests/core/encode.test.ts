import { describe, expect, it } from 'vitest'
import { toJpeg, toPng } from '../../src/core/export/encode'
import { keepMetadata, stripMetadata } from '../../src/core/export/exif'
import { containsExifMarker, decodeToData, fixture, noiseData, opaqueData } from '../helpers'

describe('export encode', () => {
  it('encodes a lossy JPEG, and higher quality is not smaller, on noisy content', async () => {
    const noisy = noiseData(256, 256) // flat content does not grow with quality - noise does
    const b92 = await toJpeg(noisy, 0.92)
    const b60 = await toJpeg(noisy, 0.6)
    expect(b92.type).toBe('image/jpeg')
    expect(b92.size).toBeGreaterThan(b60.size)
  })

  it('encodes lossless PNG preserving every pixel', async () => {
    // alpha must be 255 throughout: drawImage premultiplies, so a translucent
    // source would fail this comparison for reasons unrelated to encoding
    const opaque = opaqueData(64, 64)
    const back = await decodeToData(await toPng(opaque))
    expect(back.data).toEqual(opaque.data)
  })

  it('strips a real EXIF segment rather than merely failing to add one', async () => {
    const withExif = await (await fixture('exif6.jpg')).arrayBuffer()
    expect(containsExifMarker(new Uint8Array(withExif))).toBe(true) // the fixture is the control
    const stripped = new Uint8Array(
      await (await stripMetadata(new Blob([withExif], { type: 'image/jpeg' }))).arrayBuffer(),
    )
    expect(containsExifMarker(stripped)).toBe(false)
  })

  it('keeps metadata only via the explicit bypass; strip and keep differ on a real EXIF fixture', async () => {
    const withExif = await (await fixture('exif6.jpg')).arrayBuffer()
    const original = new Blob([withExif], { type: 'image/jpeg' })
    expect(containsExifMarker(new Uint8Array(withExif))).toBe(true) // control: fixture carries EXIF

    const kept = new Uint8Array(await (await keepMetadata(original)).arrayBuffer())
    const stripped = new Uint8Array(await (await stripMetadata(original)).arrayBuffer())

    expect(containsExifMarker(kept)).toBe(true)
    expect(containsExifMarker(stripped)).toBe(false)
  })
})
