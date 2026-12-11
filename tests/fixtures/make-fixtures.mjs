// Generates every binary fixture the ingest tests use. Run from `restorer/`:
//
//   node tests/fixtures/make-fixtures.mjs
//
// No dependencies: PNG chunks are hand-assembled with node:zlib, and the JPEGs
// come from a small baseline 4:4:4 encoder below. Keeping the encoder in the
// repo is what makes `exif6.jpg` and `broken.jpg` honest: one is a normal
// landscape JPEG with a real EXIF APP1 segment spliced in, the other is a real
// JPEG cut mid-scan. Provenance is reproducible; no hand-authored binaries.

import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const OUT = dirname(fileURLToPath(import.meta.url))
mkdirSync(OUT, { recursive: true })

/* ------------------------------------------------------------------ PNG ---- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes) {
  let c = 0xffffffff
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function u32(value) {
  return Uint8Array.of((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
}

function chunk(type, data) {
  const typeBytes = new TextEncoder().encode(type)
  const body = new Uint8Array(typeBytes.length + data.length)
  body.set(typeBytes, 0)
  body.set(data, typeBytes.length)
  return Uint8Array.of(...u32(data.length), ...body, ...u32(crc32(body)))
}

function png(width, height, bitDepth, colorType, rawRows, extraChunks = []) {
  const ihdr = new Uint8Array(13)
  ihdr.set(u32(width), 0)
  ihdr.set(u32(height), 4)
  ihdr[8] = bitDepth
  ihdr[9] = colorType
  ihdr[10] = 0 // compression: deflate
  ihdr[11] = 0 // filter method 0
  ihdr[12] = 0 // no interlace
  const parts = [
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk('IHDR', ihdr),
    ...extraChunks,
    chunk('IDAT', new Uint8Array(deflateSync(rawRows, { level: 9 }))),
    chunk('IEND', new Uint8Array(0)),
  ]
  return Buffer.concat(parts.map((p) => Buffer.from(p)))
}

// Rows are prefixed with filter type 0 (none), the simplest valid filter.
function rgbaPng(width, height, pixels) {
  const raw = Buffer.alloc(height * (1 + width * 4))
  for (let y = 0; y < height; y += 1) {
    raw[y * (1 + width * 4)] = 0
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixels[y * width + x]
      const at = y * (1 + width * 4) + 1 + x * 4
      raw[at] = r
      raw[at + 1] = g
      raw[at + 2] = b
      raw[at + 3] = a
    }
  }
  return png(width, height, 8, 6, raw)
}

function greyPng(width, height, values) {
  const raw = Buffer.alloc(height * (1 + width))
  for (let y = 0; y < height; y += 1) {
    raw[y * (1 + width)] = 0
    for (let x = 0; x < width; x += 1) raw[y * (1 + width) + 1 + x] = values[y * width + x]
  }
  return png(width, height, 8, 0, raw)
}

function palettePng(width, height, palette, indices) {
  const plte = Buffer.alloc(palette.length * 3)
  palette.forEach(([r, g, b], i) => {
    plte[i * 3] = r
    plte[i * 3 + 1] = g
    plte[i * 3 + 2] = b
  })
  const raw = Buffer.alloc(height * (1 + width))
  for (let y = 0; y < height; y += 1) {
    raw[y * (1 + width)] = 0
    for (let x = 0; x < width; x += 1) raw[y * (1 + width) + 1 + x] = indices[y * width + x]
  }
  return png(width, height, 8, 3, raw, [chunk('PLTE', new Uint8Array(plte))])
}

/* ------------------------------------------------------------------ JPEG --- */

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
]

const STD_LUMA_Q = [
  16, 11, 10, 16, 24, 40, 51, 61,
  12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77,
  24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
]

const STD_CHROMA_Q = [
  17, 18, 24, 47, 99, 99, 99, 99,
  18, 21, 26, 66, 99, 99, 99, 99,
  24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
]

// Annex K Huffman tables: 16 counts, then the values each count covers.
const DC_LUMA_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0]
const DC_LUMA_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]

const DC_CHROMA_BITS = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0]
const DC_CHROMA_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]

const AC_LUMA_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125]
const AC_LUMA_VALS = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
]

const AC_CHROMA_BITS = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 119]
const AC_CHROMA_VALS = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
  0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
  0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
  0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
  0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
  0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
  0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
  0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
  0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
  0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
]

const COS = Array.from({ length: 8 }, (_, u) =>
  Array.from({ length: 8 }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / 16)),
)

function quantTable(base, quality) {
  const scale = quality < 50 ? Math.floor(5000 / quality) : 200 - quality * 2
  return base.map((v) => Math.max(1, Math.min(255, Math.floor((v * scale + 50) / 100))))
}

// Scaled DCT-II, separable: rows then columns.
function fdct(block) {
  const tmp = new Float64Array(64)
  const out = new Float64Array(64)
  for (let y = 0; y < 8; y += 1) {
    for (let u = 0; u < 8; u += 1) {
      let sum = 0
      for (let x = 0; x < 8; x += 1) sum += block[y * 8 + x] * COS[u][x]
      tmp[y * 8 + u] = sum * (u === 0 ? Math.SQRT1_2 : 1)
    }
  }
  for (let u = 0; u < 8; u += 1) {
    for (let v = 0; v < 8; v += 1) {
      let sum = 0
      for (let y = 0; y < 8; y += 1) sum += tmp[y * 8 + u] * COS[v][y]
      out[v * 8 + u] = sum * (v === 0 ? Math.SQRT1_2 : 1) * 0.25
    }
  }
  return out
}

function buildHuffman(bits, values) {
  const table = new Map()
  let code = 0
  let k = 0
  for (let length = 1; length <= 16; length += 1) {
    for (let i = 0; i < bits[length - 1]; i += 1) {
      table.set(values[k], { code, length })
      k += 1
      code += 1
    }
    code <<= 1
  }
  return table
}

class BitWriter {
  constructor() {
    this.bytes = []
    this.acc = 0
    this.count = 0
  }

  emit(byte) {
    this.bytes.push(byte)
    if (byte === 0xff) this.bytes.push(0x00)
  }

  write(code, length) {
    for (let i = length - 1; i >= 0; i -= 1) {
      this.acc = (this.acc << 1) | ((code >> i) & 1)
      this.count += 1
      if (this.count === 8) {
        this.emit(this.acc)
        this.acc = 0
        this.count = 0
      }
    }
  }

  finish() {
    if (this.count > 0) {
      const pad = 8 - this.count
      this.emit((this.acc << pad) | ((1 << pad) - 1))
      this.acc = 0
      this.count = 0
    }
    return Buffer.from(this.bytes)
  }
}

function magnitude(value) {
  if (value === 0) return 0
  return Math.floor(Math.log2(Math.abs(value))) + 1
}

function bitValue(value, size) {
  return value >= 0 ? value : value + (1 << size) - 1
}

function encodeBlock(writer, quantized, previousDC, dcTable, acTable) {
  const zz = new Array(64)
  for (let i = 0; i < 64; i += 1) zz[i] = quantized[ZIGZAG[i]]

  const diff = zz[0] - previousDC
  const dcSize = magnitude(diff)
  const dcCode = dcTable.get(dcSize)
  writer.write(dcCode.code, dcCode.length)
  if (dcSize > 0) writer.write(bitValue(diff, dcSize), dcSize)

  let run = 0
  for (let i = 1; i < 64; i += 1) {
    if (zz[i] === 0) {
      run += 1
      continue
    }
    while (run > 15) {
      const zrl = acTable.get(0xf0)
      writer.write(zrl.code, zrl.length)
      run -= 16
    }
    const size = magnitude(zz[i])
    const symbol = (run << 4) | size
    const entry = acTable.get(symbol)
    writer.write(entry.code, entry.length)
    writer.write(bitValue(zz[i], size), size)
    run = 0
  }
  if (run > 0) {
    const eob = acTable.get(0x00)
    writer.write(eob.code, eob.length)
  }
  return zz[0]
}

function marker(code, payload) {
  const length = payload.length + 2
  return Buffer.from([0xff, code, (length >> 8) & 0xff, length & 0xff, ...payload])
}

function dqtPayload(table, id) {
  const out = [id]
  for (let i = 0; i < 64; i += 1) out.push(table[ZIGZAG[i]])
  return out
}

function dhtPayload(tableClass, id, bits, values) {
  return [(tableClass << 4) | id, ...bits, ...values]
}

// A baseline, 4:4:4, three-component JPEG. Dimensions must be multiples of 8,
// which lets the encoder skip edge padding without changing fixture meaning.
function encodeJpeg(width, height, pixelAt, quality = 90) {
  if (width % 8 !== 0 || height % 8 !== 0) throw new Error('JPEG fixture dimensions must be multiples of 8')

  const lumaQ = quantTable(STD_LUMA_Q, quality)
  const chromaQ = quantTable(STD_CHROMA_Q, quality)

  const yPlane = new Uint8Array(width * height)
  const cbPlane = new Uint8Array(width * height)
  const crPlane = new Uint8Array(width * height)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixelAt(x, y)
      const at = y * width + x
      yPlane[at] = clampByte(0.299 * r + 0.587 * g + 0.114 * b)
      cbPlane[at] = clampByte(-0.168736 * r - 0.331264 * g + 0.5 * b + 128)
      crPlane[at] = clampByte(0.5 * r - 0.418688 * g - 0.081312 * b + 128)
    }
  }

  const dcLuma = buildHuffman(DC_LUMA_BITS, DC_LUMA_VALS)
  const dcChroma = buildHuffman(DC_CHROMA_BITS, DC_CHROMA_VALS)
  const acLuma = buildHuffman(AC_LUMA_BITS, AC_LUMA_VALS)
  const acChroma = buildHuffman(AC_CHROMA_BITS, AC_CHROMA_VALS)

  const writer = new BitWriter()
  const previous = [0, 0, 0]

  const blockOf = (plane, bx, by) => {
    const block = new Float64Array(64)
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        block[y * 8 + x] = plane[(by * 8 + y) * width + (bx * 8 + x)] - 128
      }
    }
    return block
  }

  const quantize = (block, q) => {
    const freq = fdct(block)
    const out = new Float64Array(64)
    for (let i = 0; i < 64; i += 1) out[i] = Math.round(freq[i] / q[i])
    return out
  }

  for (let by = 0; by < height / 8; by += 1) {
    for (let bx = 0; bx < width / 8; bx += 1) {
      previous[0] = encodeBlock(writer, quantize(blockOf(yPlane, bx, by), lumaQ), previous[0], dcLuma, acLuma)
      previous[1] = encodeBlock(writer, quantize(blockOf(cbPlane, bx, by), chromaQ), previous[1], dcChroma, acChroma)
      previous[2] = encodeBlock(writer, quantize(blockOf(crPlane, bx, by), chromaQ), previous[2], dcChroma, acChroma)
    }
  }

  const header = [
    Buffer.from([0xff, 0xd8]), // SOI
    marker(0xdb, [...dqtPayload(lumaQ, 0), ...dqtPayload(chromaQ, 1)]), // DQT
    marker(0xc0, [
      8,
      (height >> 8) & 0xff,
      height & 0xff,
      (width >> 8) & 0xff,
      width & 0xff,
      3,
      1, 0x11, 0, // Y, 1x1, table 0
      2, 0x11, 1, // Cb
      3, 0x11, 1, // Cr
    ]), // SOF0
    marker(0xc4, [
      ...dhtPayload(0, 0, DC_LUMA_BITS, DC_LUMA_VALS),
      ...dhtPayload(1, 0, AC_LUMA_BITS, AC_LUMA_VALS),
      ...dhtPayload(0, 1, DC_CHROMA_BITS, DC_CHROMA_VALS),
      ...dhtPayload(1, 1, AC_CHROMA_BITS, AC_CHROMA_VALS),
    ]), // DHT
    marker(0xda, [
      3,
      1, 0x00,
      2, 0x11,
      3, 0x11,
      0, 63, 0,
    ]), // SOS
  ]

  return {
    bytes: Buffer.concat([...header, writer.finish(), Buffer.from([0xff, 0xd9])]),
    scanStart: header.reduce((sum, part) => sum + part.length, 0),
  }
}

function clampByte(value) {
  return Math.max(0, Math.min(255, Math.round(value)))
}

function withExifOrientation(jpeg, orientation) {
  const tiff = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, // little-endian TIFF
    0x08, 0x00, 0x00, 0x00, // IFD0 at offset 8
    0x01, 0x00, // one entry
    0x12, 0x01, // tag 0x0112 Orientation
    0x03, 0x00, // type SHORT
    0x01, 0x00, 0x00, 0x00, // count 1
    orientation, 0x00, 0x00, 0x00, // value
    0x00, 0x00, 0x00, 0x00, // no next IFD
  ])
  const exif = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])
  const app1 = marker(0xe1, [...exif])
  // Splice after SOI (the first two bytes).
  return Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)])
}

/* --------------------------------------------------------------- outputs -- */

const ALPHA_W = 4
const ALPHA_H = 4
const alphaPixels = []
for (let i = 0; i < ALPHA_W * ALPHA_H; i += 1) {
  alphaPixels.push(i === 0 ? [0, 0, 0, 0] : [255, 32, 32, 255])
}
writeFileSync(join(OUT, 'alpha.png'), rgbaPng(ALPHA_W, ALPHA_H, alphaPixels))

const GREY_W = 4
const GREY_H = 4
const greyValues = []
for (let i = 0; i < GREY_W * GREY_H; i += 1) greyValues.push(64 + i * 8)
writeFileSync(join(OUT, 'grey.png'), greyPng(GREY_W, GREY_H, greyValues))

const PALETTE_W = 4
const PALETTE_H = 4
const palette = [
  [220, 40, 40],
  [40, 160, 220],
  [30, 200, 90],
  [250, 220, 30],
]
const paletteIndices = []
for (let i = 0; i < PALETTE_W * PALETTE_H; i += 1) paletteIndices.push(i % palette.length)
writeFileSync(join(OUT, 'palette.png'), palettePng(PALETTE_W, PALETTE_H, palette, paletteIndices))

// Landscape pixels, portrait once EXIF Orientation 6 is applied.
const exifJpeg = encodeJpeg(120, 80, (x, y) => [
  40 + (x / 120) * 180,
  60 + (y / 80) * 120,
  200 - (x / 120) * 120,
])
writeFileSync(join(OUT, 'exif6.jpg'), withExifOrientation(exifJpeg.bytes, 6))

// A real JPEG cut inside the entropy-coded scan, past the SOS header.
const brokenJpeg = encodeJpeg(200, 152, (x, y) => [
  (x * 255) / 200,
  (y * 255) / 152,
  ((x + y) * 255) / 352,
])
const cut = Math.floor(brokenJpeg.bytes.length * 0.55)
if (cut <= brokenJpeg.scanStart) throw new Error('truncation point landed in the header, not the scan')
writeFileSync(join(OUT, 'broken.jpg'), brokenJpeg.bytes.subarray(0, cut))

// 1600 x 1000 = 1,600,000 pixels: comfortably above one megapixel, flat
// colour, so it compresses small while still needing the guard.
writeFileSync(join(OUT, 'huge.jpg'), encodeJpeg(1600, 1000, () => [210, 190, 165]).bytes)

// Narrow "receipt" (portrait paper) for worker equality tests and e2e drop flows.
// 480x1600, multiples of 8. Pale paper with a few dark text-like marks.
writeFileSync(
  join(OUT, 'receipt.jpg'),
  encodeJpeg(480, 1600, (x, y) => {
    const paper = [235 - (x % 20), 230 - (y % 15), 220]
    const inMargin = x > 48 && x < 432
    const line = (n) => y >= n && y < n + 8
    const textLike =
      inMargin && (line(120) || line(160) || line(200) || line(260) || line(320) || (line(380) && x < 320))
    return textLike ? [45, 40, 38] : paper
  }).bytes,
)

// 640x480 with a genuinely clipped solid-white patch surrounded by midtones.
writeFileSync(
  join(OUT, 'blown.jpg'),
  encodeJpeg(640, 480, (x, y) => {
    const inWhitePatch = x >= 200 && x < 440 && y >= 140 && y < 340
    if (inWhitePatch) return [255, 255, 255]
    return [145 + ((x / 640) * 30), 130 + ((y / 480) * 25), 115]
  }).bytes,
)

// 4000 x 3000 = 12,000,000 px flat RGBA PNG. Deflates to KBs (uniform rows).
// Used by the worker/preview tests; never go through the JS JPEG encoder at 12 MP.
const TWELVE_W = 4000
const TWELVE_H = 3000
{
  const row = Buffer.alloc(1 + TWELVE_W * 4)
  row[0] = 0
  for (let x = 0; x < TWELVE_W; x += 1) {
    const at = 1 + x * 4
    row[at] = 210
    row[at + 1] = 190
    row[at + 2] = 165
    row[at + 3] = 255
  }
  const raw = Buffer.alloc(TWELVE_H * row.length)
  for (let y = 0; y < TWELVE_H; y += 1) row.copy(raw, y * row.length)
  writeFileSync(join(OUT, 'twelve-mp.png'), png(TWELVE_W, TWELVE_H, 8, 6, raw))
}

console.log('wrote fixtures to', OUT)
