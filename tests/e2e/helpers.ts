// Shared end-to-end utilities. This is the single home for them: a later task
// that needs another helper appends it here, never a second copy or a local
// variant.
//
// These helpers read the small DOM contract below. A component that owns one of
// these hooks must expose it, so the e2e specs stay independent of markup:
//
//   [data-testid="dropzone"]        element that accepts a dropped image
//   [data-testid="viewport"]        canvas viewport, data-scale/tx/ty attributes
//   [data-testid="pin-<corner>"]    corner pin, data-x/data-y in image pixels
//   [data-testid="grid-node-<u>-<v>"] mesh node, data-x/data-y in image pixels
//
// Sliders are addressed by their accessible name, which always comes from
// src/strings/en.ts.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { meshSampler } from '../../src/core/geometry/mesh'
import type { MeshSpec, Pt } from '../../src/core/types'

const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url))

const MIME: Readonly<Record<string, string>> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
}

type DropPayload = { name: string; type: string; base64: string }

function payload(name: string): DropPayload {
  const bytes = readFileSync(join(FIXTURES, name))
  const dot = name.lastIndexOf('.')
  const ext = dot === -1 ? '' : name.slice(dot).toLowerCase()
  return {
    name,
    type: MIME[ext] ?? 'application/octet-stream',
    base64: bytes.toString('base64'),
  }
}

async function drop(page: Page, files: DropPayload[]): Promise<void> {
  await page.evaluate((payloads) => {
    const transfer = new DataTransfer()
    for (const file of payloads) {
      const binary = atob(file.base64)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      transfer.items.add(new File([bytes], file.name, { type: file.type }))
    }
    const target = document.querySelector('[data-testid="dropzone"]')
    if (!target) throw new Error('dropzone not found: expected [data-testid="dropzone"]')
    for (const type of ['dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }))
    }
  }, files)
}

/** Drops one fixture image onto the app's drop zone. */
export async function dropImage(page: Page, name: string): Promise<void> {
  await drop(page, [payload(name)])
}

/** Drops several fixture images in one gesture. */
export async function dropFiles(page: Page, names: readonly string[]): Promise<void> {
  await drop(page, names.map(payload))
}

const viewport = (page: Page) => page.locator('[data-testid="viewport"]')

async function readXY(locator: Locator, hook: string): Promise<[number, number]> {
  const x = await locator.getAttribute('data-x')
  const y = await locator.getAttribute('data-y')
  if (x === null || y === null) throw new Error(`${hook} is missing data-x/data-y`)
  return [Number(x), Number(y)]
}

/** Current preview zoom factor, as published by the viewport. */
export async function readScale(page: Page): Promise<number> {
  const scale = await viewport(page).getAttribute('data-scale')
  if (scale === null) throw new Error('viewport is missing data-scale')
  return Number(scale)
}

/** Drags the canvas by a screen-space offset, centre to centre. */
export async function pan(page: Page, dx: number, dy: number): Promise<void> {
  const box = await viewport(page).boundingBox()
  if (!box) throw new Error('viewport not found')
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  await page.mouse.move(cx + dx, cy + dy, { steps: 4 })
  await page.mouse.up()
}

/** Reads a named range slider's current value. */
export async function sliderValue(page: Page, name: string): Promise<number> {
  return Number(await page.getByRole('slider', { name }).first().inputValue())
}

/** Sets a named range slider and fires the events React listens for. */
export async function setSlider(page: Page, name: string, value: number): Promise<void> {
  await page.getByRole('slider', { name }).first().evaluate((element, next) => {
    const input = element as HTMLInputElement
    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    if (nativeSetter) {
      nativeSetter.call(input, String(next))
    } else {
      input.value = String(next)
    }
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, value)
}

export type Corner = 'top-left' | 'top-right' | 'bottom-right' | 'bottom-left'

/** Corner pin position in image pixels. */
export async function pinPos(page: Page, corner: Corner): Promise<[number, number]> {
  return readXY(page.locator(`[data-testid="pin-${corner}"]`), `pin-${corner}`)
}

/** Mesh node position in image pixels, addressed by grid index. */
export async function nodeImagePos(page: Page, col: number, row: number): Promise<[number, number]> {
  const hook = `grid-node-${col}-${row}`
  return readXY(page.locator(`[data-testid="${hook}"]`), hook)
}

/**
 * Drags a grid node by an image-pixel delta. Mirrors dragPin: converts to screen
 * pixels via the current viewport scale, then pointer-drags centre to centre.
 */
export async function dragNode(page: Page, col: number, row: number, dx: number, dy: number): Promise<void> {
  const node = page.locator(`[data-testid="grid-node-${col}-${row}"]`)
  const box = await node.boundingBox()
  if (!box) throw new Error(`grid-node-${col}-${row} not found`)
  const scale = await readScale(page)
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  await page.mouse.move(cx + dx * scale, cy + dy * scale, { steps: 4 })
  await page.mouse.up()
}

/**
 * Surface displacement at parameter (u, v) relative to the undistorted quad.
 * Rebuilds the MeshSpec from DOM grid nodes (data-testid/data-x/data-y),
 * samples meshSampler at (u,v), and subtracts bilinear interpolation of the
 * four corner nodes (TL,TR,BR,BL) at (u,v). Returns [dx, dy] in image pixels.
 */
export async function nodeOffsetAt(page: Page, u: number, v: number): Promise<[number, number]> {
  const spec = await page.locator('[data-testid^="grid-node-"]').evaluateAll((elements) => {
    const parsed = elements.map((el) => {
      const id = el.getAttribute('data-testid')
      const dx = el.getAttribute('data-x')
      const dy = el.getAttribute('data-y')
      if (id === null || dx === null || dy === null) {
        throw new Error(`grid node missing id/data-x/data-y: ${id ?? '<null>'}`)
      }
      const m = /^grid-node-(\d+)-(\d+)$/.exec(id)
      if (!m) throw new Error(`grid node id does not match expected pattern: ${id}`)
      return { col: Number(m[1]), row: Number(m[2]), x: Number(dx), y: Number(dy) }
    })
    if (parsed.length === 0) throw new Error('no grid nodes found')
    let maxCol = 0
    let maxRow = 0
    for (const p of parsed) {
      if (p.col > maxCol) maxCol = p.col
      if (p.row > maxRow) maxRow = p.row
    }
    const cols = maxCol + 1
    const rows = maxRow + 1
    const nodes: { x: number; y: number }[] = Array.from({ length: cols * rows }, () => ({ x: NaN, y: NaN }))
    const seen = new Set<string>()
    for (const p of parsed) {
      const key = `${p.col}-${p.row}`
      if (seen.has(key)) throw new Error(`duplicate grid node: ${key}`)
      seen.add(key)
      nodes[p.row * cols + p.col] = { x: p.x, y: p.y }
    }
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const n = nodes[row * cols + col]
        if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) {
          throw new Error(`gap in grid nodes at col=${col} row=${row}`)
        }
      }
    }
    return { cols, rows, nodes }
  }) as MeshSpec

  const sample = meshSampler(spec)(u, v)
  const tl = spec.nodes[0]
  const tr = spec.nodes[spec.cols - 1]
  const bl = spec.nodes[(spec.rows - 1) * spec.cols]
  const br = spec.nodes[(spec.rows - 1) * spec.cols + spec.cols - 1]
  const topX = tl.x + (tr.x - tl.x) * u
  const topY = tl.y + (tr.y - tl.y) * u
  const bottomX = bl.x + (br.x - bl.x) * u
  const bottomY = bl.y + (br.y - bl.y) * u
  const ref: Pt = { x: topX + (bottomX - topX) * v, y: topY + (bottomY - topY) * v }
  return [sample.x - ref.x, sample.y - ref.y]
}

/** Current viewport transform [scale, tx, ty], as published by the viewport. */
export async function readTransform(page: Page): Promise<[number, number, number]> {
  const el = viewport(page)
  const scale = await el.getAttribute('data-scale')
  const tx = await el.getAttribute('data-tx')
  const ty = await el.getAttribute('data-ty')
  if (scale === null || tx === null || ty === null) {
    throw new Error('viewport is missing data-scale/data-tx/data-ty')
  }
  return [Number(scale), Number(tx), Number(ty)]
}

/**
 * Maps an image point through the viewport transform and back.
 * Forward uses the inner canvas element's actual CSS transform
 * (`translate(<tx>px, <ty>px) scale(<s>)`), inverse uses the viewport
 * data-attribute transform from readTransform(), so the check crosses two
 * representations (CSS pixels vs six-decimal attributes) rather than pure
 * same-numbers algebra. Returns [backX, backY]; should land within half a pixel.
 */
export async function roundTripPixel(
  page: Page,
  x: number,
  y: number,
): Promise<[number, number]> {
  const forward = await page.evaluate(() => {
    const vp = document.querySelector('[data-testid="viewport"]')
    if (!vp) throw new Error('viewport not found for roundTripPixel')
    const canvas = vp.querySelector('canvas')
    if (!canvas) throw new Error('viewport canvas not found for roundTripPixel')
    const transform = (canvas as HTMLElement).style.transform
    const m = transform.match(/translate\(([-0-9.e]+)px,\s*([-0-9.e]+)px\)\s*scale\(([-0-9.e]+)\)/)
    if (!m) {
      throw new Error(`viewport canvas transform missing/unparseable for roundTripPixel: "${transform}"`)
    }
    return { tx: Number(m[1]), ty: Number(m[2]), scale: Number(m[3]) }
  })
  const screenX = x * forward.scale + forward.tx
  const screenY = y * forward.scale + forward.ty
  const [scale, tx, ty] = await readTransform(page)
  return [(screenX - tx) / scale, (screenY - ty) / scale]
}

/**
 * Drags a corner pin by an image-pixel delta. Converts to screen pixels via
 * the current viewport scale, then performs a pointer drag (centre -> centre + delta).
 */
export async function dragPin(page: Page, corner: Corner, dx: number, dy: number): Promise<void> {
  const pin = page.locator(`[data-testid="pin-${corner}"]`);
  const box = await pin.boundingBox();
  if (!box) throw new Error(`pin-${corner} not found`);
  const scale = await readScale(page);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + dx * scale, cy + dy * scale, { steps: 4 });
  await page.mouse.up();
}

/** Focuses the named range slider and presses End (moves it to its max). */
export async function pressEnd(page: Page, name: string): Promise<void> {
  const s = page.getByRole('slider', { name }).first()
  await s.focus()
  await page.keyboard.press('End')
}

/** Reads the current warp kind from the PinLayer root (data-warp-kind). Throws if missing. */
export async function warpKind(page: Page): Promise<string> {
  const kind = await page.locator('[data-warp-kind]').getAttribute('data-warp-kind');
  if (kind === null) throw new Error('data-warp-kind element not found or missing attribute');
  return kind;
}

/**
 * Drops a generated high-contrast "document" PNG (800x1000) onto the dropzone.
 * Drawn in-page (dark background, white 640x800 rect at 80,100, dark text-like bars)
 * so auto-detect has a clean quad to find. Mirrors the private drop() dispatch pattern.
 */
export async function dropGeneratedDoc(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const width = 800
    const height = 1000
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('dropGeneratedDoc: 2D context unavailable')
    ctx.fillStyle = '#202020'
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(80, 100, 640, 800)
    ctx.fillStyle = '#333333'
    const barYs = [180, 270, 360, 450, 540]
    const barWidths = [520, 460, 500, 420, 480]
    for (let i = 0; i < barYs.length; i += 1) {
      ctx.fillRect(140, barYs[i], barWidths[i], 16)
    }
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    if (!blob) throw new Error('dropGeneratedDoc: failed to create PNG blob')
    const file = new File([blob], 'generated-doc.png', { type: 'image/png' })
    const transfer = new DataTransfer()
    transfer.items.add(file)
    const target = document.querySelector('[data-testid="dropzone"]')
    if (!target) throw new Error('dropzone not found: expected [data-testid="dropzone"]')
    for (const type of ['dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }))
    }
  })
}
export type Edge = 'top' | 'right' | 'bottom' | 'left'

const EDGE_CORNERS: Record<Edge, [Corner, Corner]> = {
  top: ['top-left', 'top-right'],
  right: ['top-right', 'bottom-right'],
  bottom: ['bottom-left', 'bottom-right'],
  left: ['top-left', 'bottom-left'],
}

/**
 * Drags an edge midpoint handle by an image-pixel delta. Mirrors dragPin:
 * converts to screen pixels via the current viewport scale, then pointer-drags.
 */
export async function dragHandle(page: Page, edge: Edge, dx: number, dy: number): Promise<void> {
  const handle = page.locator(`[data-testid="edge-${edge}"]`)
  const box = await handle.boundingBox()
  if (!box) throw new Error(`edge-${edge} handle not found`)
  const scale = await readScale(page)
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  await page.mouse.move(cx + dx * scale, cy + dy * scale, { steps: 4 })
  await page.mouse.up()
}

/**
 * Curve displacement at an edge midpoint, in image pixels. Reads the handle's
 * data-x/y (curve midpoint) and the two corner pins for the edge, then returns
 * curve-minus-chord on y (top/bottom) or x (left/right).
 */
export async function edgeBow(page: Page, edge: Edge): Promise<number> {
  const handle = page.locator(`[data-testid="edge-${edge}"]`)
  const hx = await handle.getAttribute('data-x')
  const hy = await handle.getAttribute('data-y')
  if (hx === null || hy === null) {
    throw new Error(`edge-${edge} handle is missing data-x/data-y`)
  }
  const [c0, c1] = EDGE_CORNERS[edge]
  const [p0x, p0y] = await pinPos(page, c0)
  const [p1x, p1y] = await pinPos(page, c1)
  if (edge === 'top' || edge === 'bottom') {
    return Number(hy) - (p0y + p1y) / 2
  }
  return Number(hx) - (p0x + p1x) / 2
}

/**
 * Reads one stored endpoint of an edge handle from its data attributes.
 * `which` is 'start' or 'end' (matching data-start-x/y or data-end-x/y).
 */
export async function edgeEndpoint(
  page: Page,
  edge: Edge,
  which: 'start' | 'end',
): Promise<[number, number]> {
  const handle = page.locator(`[data-testid="edge-${edge}"]`)
  const x = await handle.getAttribute(`data-${which}-x`)
  const y = await handle.getAttribute(`data-${which}-y`)
  if (x === null || y === null) {
    throw new Error(`edge-${edge} handle is missing data-${which}-x/y`)
  }
  return [Number(x), Number(y)]
}
/** Selects the nth (1-based) job in the strip by clicking its select button. */
export async function selectJob(page: Page, index: number): Promise<void> {
  await page.getByRole('listitem').nth(index - 1).getByRole('button').first().click()
}

/** Removes the nth (1-based) job in the strip by clicking its remove button. */
export async function removeJob(page: Page, index: number): Promise<void> {
  await page
    .getByRole('listitem')
    .nth(index - 1)
    .getByRole('button', { name: /remove/i })
    .click()
}

/**
 * Keyboard-only document flow: tabs to a corner pin, nudges it with arrow keys,
 * tabs on to the JPG export button, and presses Enter to download.
 * Assumes the image is already dropped and pins are visible (caller handles goto+drop+pin wait).
 * Covers Tab-to-pin / arrow nudge / Tab-to-export / Enter. Keyboard activation of the drop zone
 * itself is NOT covered (the dropzone is a non-focusable div; no file-input keyboard path in v1 scope).
 * Bounded tab loops.
 */
export async function keyboardOnlyFlow(page: Page): Promise<void> {
  // Tab (bounded) until a corner pin slider has focus
  let focusedPinTestId: string | null = null
  for (let i = 0; i < 60 && !focusedPinTestId; i++) {
    await page.keyboard.press('Tab')
    focusedPinTestId = await page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null
      const tid = a?.dataset?.testid ?? ''
      return tid.startsWith('pin-') ? tid : null
    })
  }
  if (!focusedPinTestId) throw new Error('keyboardOnlyFlow: no pin reached by Tab')
  const pin = page.locator(`[data-testid="${focusedPinTestId}"]`)
  const before = await pin.getAttribute('data-x')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowDown')
  const after = await pin.getAttribute('data-x')
  if (after === before) throw new Error('keyboardOnlyFlow: pin did not move on arrow keys')
  // Tab on until an export button has focus
  let onExport = false
  for (let i = 0; i < 160 && !onExport; i++) {
    await page.keyboard.press('Tab')
    onExport = await page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null
      return a?.tagName === 'BUTTON' && /JPG/.test(a.textContent ?? '')
    })
  }
  if (!onExport) throw new Error('keyboardOnlyFlow: export button not reached by Tab')
  const dl = page.waitForEvent('download')
  await page.keyboard.press('Enter')
  await dl
}

/**
 * Drops the named fixture, waits for pins, then measures click-to-download time for JPG export.
 * Returns elapsed milliseconds.
 */
export async function timeExport(page: Page, name: string): Promise<number> {
  await dropImage(page, name)
  await page.locator('[data-testid="pin-top-left"]').waitFor()
  const dl = page.waitForEvent('download')
  const start = Date.now()
  await page.getByRole('button', { name: /JPG/ }).click()
  await dl
  return Date.now() - start
}
