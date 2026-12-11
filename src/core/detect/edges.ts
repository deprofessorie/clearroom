export type GreyImage = {
  w: number
  h: number
  data: Uint8Array
  scale: number
  origW: number
  origH: number
}

export type Component = {
  label: number
  area: number
}

export type EdgeResult = {
  grey: GreyImage
  binary: Uint8Array
  labels: Int32Array
  components: Component[]
  width: number
  height: number
}

const luma = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b

export function downscaleToGrey(src: ImageData, maxEdge = 400): GreyImage {
  const origW = src.width
  const origH = src.height
  const long = Math.max(origW, origH)
  const scale = long > maxEdge ? maxEdge / long : 1
  const w = Math.max(1, Math.round(origW * scale))
  const h = Math.max(1, Math.round(origH * scale))
  const out = new Uint8Array(w * h)
  const sd = src.data

  for (let y = 0; y < h; y++) {
    const sy0 = Math.min(origH - 1, Math.floor((y * origH) / h))
    const sy1 = Math.min(origH, Math.max(sy0 + 1, Math.floor(((y + 1) * origH) / h)))
    for (let x = 0; x < w; x++) {
      const sx0 = Math.min(origW - 1, Math.floor((x * origW) / w))
      const sx1 = Math.min(origW, Math.max(sx0 + 1, Math.floor(((x + 1) * origW) / w)))
      let sum = 0
      let n = 0
      for (let yy = sy0; yy < sy1; yy++) {
        for (let xx = sx0; xx < sx1; xx++) {
          const i = (yy * origW + xx) * 4
          sum += luma(sd[i], sd[i + 1], sd[i + 2])
          n++
        }
      }
      out[y * w + x] = Math.round(sum / (n || 1))
    }
  }

  return { w, h, data: out, scale: w / origW || 1, origW, origH }
}

export function gaussianBlur3(grey: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h)
  // kernel [1,2,1;2,4,2;1,2,1] / 16
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0
      let weight = 0
      for (let ky = -1; ky <= 1; ky++) {
        const yy = y + ky
        if (yy < 0 || yy >= h) continue
        const wy = ky === 0 ? 2 : 1
        for (let kx = -1; kx <= 1; kx++) {
          const xx = x + kx
          if (xx < 0 || xx >= w) continue
          const wx = kx === 0 ? 2 : 1
          const k = wx * wy
          sum += grey[yy * w + xx] * k
          weight += k
        }
      }
      out[y * w + x] = Math.round(sum / (weight || 1))
    }
  }
  return out
}

export function sobelMagnitude(src: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h)
  const at = (x: number, y: number): number => {
    const cx = Math.max(0, Math.min(w - 1, x))
    const cy = Math.max(0, Math.min(h - 1, y))
    return src[cy * w + cx]
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p00 = at(x - 1, y - 1)
      const p10 = at(x, y - 1)
      const p20 = at(x + 1, y - 1)
      const p01 = at(x - 1, y)
      const p21 = at(x + 1, y)
      const p02 = at(x - 1, y + 1)
      const p12 = at(x, y + 1)
      const p22 = at(x + 1, y + 1)
      const gx = -p00 + p20 - 2 * p01 + 2 * p21 - p02 + p22
      const gy = -p00 - 2 * p10 - p20 + p02 + 2 * p12 + p22
      const mag = Math.sqrt(gx * gx + gy * gy)
      out[y * w + x] = Math.max(0, Math.min(255, Math.round(mag)))
    }
  }
  return out
}

export function otsuThreshold(mag: Uint8Array): number {
  const hist = new Uint32Array(256)
  let total = 0
  for (let i = 0; i < mag.length; i++) {
    hist[mag[i]]++
    total++
  }
  if (total === 0) return 0

  let sum = 0
  for (let i = 0; i < 256; i++) sum += i * hist[i]

  let sumB = 0
  let wB = 0
  let best = 0
  let bestVar = -1

  for (let t = 0; t < 256; t++) {
    wB += hist[t]
    if (wB === 0) continue
    const wF = total - wB
    if (wF === 0) break
    sumB += t * hist[t]
    const mB = sumB / wB
    const mF = (sum - sumB) / wF
    const between = wB * wF * (mB - mF) * (mB - mF)
    if (between > bestVar) {
      bestVar = between
      best = t
    }
  }
  return best
}

export function binarize(mag: Uint8Array, threshold: number): Uint8Array {
  const out = new Uint8Array(mag.length)
  for (let i = 0; i < mag.length; i++) out[i] = mag[i] > threshold ? 255 : 0
  return out
}

function dilate3(bin: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(bin.length)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let on = 0
      for (let ky = -1; ky <= 1 && !on; ky++) {
        const yy = y + ky
        if (yy < 0 || yy >= h) continue
        for (let kx = -1; kx <= 1; kx++) {
          const xx = x + kx
          if (xx < 0 || xx >= w) continue
          if (bin[yy * w + xx]) {
            on = 255
            break
          }
        }
      }
      out[y * w + x] = on
    }
  }
  return out
}

function erode3(bin: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(bin.length)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let on = 255
      for (let ky = -1; ky <= 1 && on; ky++) {
        const yy = y + ky
        if (yy < 0 || yy >= h) {
          on = 0
          break
        }
        for (let kx = -1; kx <= 1; kx++) {
          const xx = x + kx
          if (xx < 0 || xx >= w) {
            on = 0
            break
          }
          if (!bin[yy * w + xx]) {
            on = 0
            break
          }
        }
      }
      out[y * w + x] = on
    }
  }
  return out
}

export function morphClose(bin: Uint8Array, w: number, h: number): Uint8Array {
  return erode3(dilate3(bin, w, h), w, h)
}

export function connectedComponents(bin: Uint8Array, w: number, h: number): { labels: Int32Array; components: Component[] } {
  const labels = new Int32Array(w * h).fill(-1)
  const components: Component[] = []
  const queue: number[] = []
  // 8-connected
  const dirs = [-1, 0, 1]

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x
      if (!bin[idx] || labels[idx] !== -1) continue
      const label = components.length
      let area = 0
      labels[idx] = label
      queue.length = 0
      queue.push(idx)
      for (let head = 0; head < queue.length; head++) {
        const cur = queue[head]
        area++
        const cy = Math.floor(cur / w)
        const cx = cur % w
        for (const dy of dirs) {
          for (const dx of dirs) {
            if (dx === 0 && dy === 0) continue
            const ny = cy + dy
            const nx = cx + dx
            if (ny < 0 || ny >= h || nx < 0 || nx >= w) continue
            const ni = ny * w + nx
            if (!bin[ni] || labels[ni] !== -1) continue
            labels[ni] = label
            queue.push(ni)
          }
        }
      }
      components.push({ label, area })
    }
  }
  return { labels, components }
}

export function detectEdges(src: ImageData): EdgeResult {
  const grey = downscaleToGrey(src, 400)
  const { w, h, data } = grey
  const blurred = gaussianBlur3(data, w, h)
  const mag = sobelMagnitude(blurred, w, h)
  const threshold = otsuThreshold(mag)
  const bin = binarize(mag, threshold)
  const closed = morphClose(bin, w, h)
  const { labels, components } = connectedComponents(closed, w, h)
  return { grey, binary: closed, labels, components, width: w, height: h }
}
