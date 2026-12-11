import type { Pt, Warning } from '../types'
import { warpImage } from './resample'

export type WebGLResult = { data: ImageData; warnings: Warning[] }

/**
 * GPU preview accelerator: renders a warped preview by sampling `src` through
 * `sample` on a 32x32 quad mesh. Preview-only; export never calls this.
 *
 * Warp convention matches CPU `warpImage` (core/render/resample.ts): output
 * pixel (x,y) corresponds to u=(x+0.5)/outW, v=(y+0.5)/outH in output space,
 * and `sample(u,v)` returns continuous source-image coordinates where source
 * pixel j spans [j, j+1). The source texture is uploaded with
 * UNPACK_FLIP_Y_WEBGL=true, so a vertex UV is (p.x/srcW, 1 - p.y/srcH).
 * Non-finite sample points fall back to source pixel (0,0) centre UV, matching
 * `warpImage`'s non-finite handling.
 *
 * Renders into an FBO of outW x outH in horizontal strips when outH exceeds
 * MAX_TEXTURE_SIZE, then readPixels + vertical flip into ImageData. Alpha is
 * forced to 1.0 (CPU output is opaque). Hard constraint: if outW exceeds
 * MAX_TEXTURE_SIZE this implementation falls back to CPU (no horizontal tiling;
 * preview sizes are <=1600 by design).
 *
 * Context/shader pairing: prefers WebGL1 with GLSL ES 1.00 shaders; if WebGL1 is
 * unavailable, uses a WebGL2 context with matching `#version 300 es` shaders.
 *
 * Any failure (forceFail, no GL context, shader/link error, incomplete FBO,
 * runtime exception) returns the CPU result with a `noWebGL` warning so the
 * fallback is reportable rather than silent.
 */
export function renderWebGL(
  src: ImageData,
  sample: (u: number, v: number) => Pt,
  outW: number,
  outH: number,
  opts?: { forceFail?: boolean },
): WebGLResult {
  const fallback = (): WebGLResult => ({
    data: warpImage(src, outW, outH, sample),
    warnings: [{ code: 'noWebGL' }],
  })

  if (opts?.forceFail) return fallback()
  if (!(outW > 0 && outH > 0)) return fallback()

  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return fallback()
  }

  let canvas: HTMLCanvasElement | null = null
  let gl: WebGLRenderingContext | WebGL2RenderingContext | null = null
  let program: WebGLProgram | null = null
  let vs: WebGLShader | null = null
  let fs: WebGLShader | null = null
  let srcTex: WebGLTexture | null = null
  let posBuf: WebGLBuffer | null = null
  let idxBuf: WebGLBuffer | null = null
  let fb: WebGLFramebuffer | null = null
  let fbTex: WebGLTexture | null = null

  const cleanup = () => {
    if (!gl) return
    try {
      gl.bindBuffer(gl.ARRAY_BUFFER, null)
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.bindTexture(gl.TEXTURE_2D, null)
      gl.useProgram(null)
    } catch {
      // ignore unbind errors during teardown
    }
    if (posBuf) gl.deleteBuffer(posBuf)
    if (idxBuf) gl.deleteBuffer(idxBuf)
    if (srcTex) gl.deleteTexture(srcTex)
    if (fbTex) gl.deleteTexture(fbTex)
    if (fb) gl.deleteFramebuffer(fb)
    if (program) {
      if (vs) gl.detachShader(program, vs)
      if (fs) gl.detachShader(program, fs)
      gl.deleteProgram(program)
    }
    if (vs) gl.deleteShader(vs)
    if (fs) gl.deleteShader(fs)
    // Release canvas reference; context is GC'd. Avoid loseContext() to not
    // interfere with other canvases in the same browser process.
    canvas = null
  }

  try {
    canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    gl = canvas.getContext('webgl') ?? canvas.getContext('webgl2')
    if (!gl) return fallback()

    const isWebGL2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext

    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
    if (!(maxTex > 0) || outW > maxTex) {
      cleanup()
      return fallback()
    }
    const stripH = Math.min(outH, maxTex)
    if (!(stripH > 0)) {
      cleanup()
      return fallback()
    }

    const compile = (type: number, source: string): WebGLShader | null => {
      const shader = gl!.createShader(type)
      if (!shader) return null
      gl!.shaderSource(shader, source)
      gl!.compileShader(shader)
      if (!gl!.getShaderParameter(shader, gl!.COMPILE_STATUS)) {
        gl!.deleteShader(shader)
        return null
      }
      return shader
    }

    const vsSource = isWebGL2
      ? '#version 300 es\n' +
        'in vec2 aPos;\n' +
        'in vec2 aUV;\n' +
        'out vec2 vUV;\n' +
        'void main(){ vUV=aUV; gl_Position=vec4(aPos,0.0,1.0); }'
      : 'attribute vec2 aPos;\n' +
        'attribute vec2 aUV;\n' +
        'varying vec2 vUV;\n' +
        'void main(){ vUV=aUV; gl_Position=vec4(aPos,0.0,1.0); }'
    const fsSource = isWebGL2
      ? '#version 300 es\n' +
        'precision mediump float;\n' +
        'uniform sampler2D uTex;\n' +
        'in vec2 vUV;\n' +
        'out vec4 outColor;\n' +
        'void main(){ vec4 c=texture(uTex,vUV); outColor=vec4(c.rgb,1.0); }'
      : 'precision mediump float;\n' +
        'uniform sampler2D uTex;\n' +
        'varying vec2 vUV;\n' +
        'void main(){ vec4 c=texture2D(uTex,vUV); gl_FragColor=vec4(c.rgb,1.0); }'

    vs = compile(gl.VERTEX_SHADER, vsSource)
    fs = compile(gl.FRAGMENT_SHADER, fsSource)
    if (!vs || !fs) {
      cleanup()
      return fallback()
    }

    program = gl.createProgram()
    if (!program) {
      cleanup()
      return fallback()
    }
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      cleanup()
      return fallback()
    }
    gl.useProgram(program)

    const aPos = gl.getAttribLocation(program, 'aPos')
    const aUV = gl.getAttribLocation(program, 'aUV')
    const uTex = gl.getUniformLocation(program, 'uTex')
    if (aPos < 0 || aUV < 0 || !uTex) {
      cleanup()
      return fallback()
    }

    // Source texture
    srcTex = gl.createTexture()
    if (!srcTex) {
      cleanup()
      return fallback()
    }
    gl.bindTexture(gl.TEXTURE_2D, srcTex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src)
    gl.uniform1i(uTex, 0)

    const SEG = 32
    const vertsPerSide = SEG + 1
    const vertCount = vertsPerSide * vertsPerSide

    // Index buffer (shared across strips)
    const indices = new Uint16Array(SEG * SEG * 6)
    let ii = 0
    for (let j = 0; j < SEG; j++) {
      for (let i = 0; i < SEG; i++) {
        const a = j * vertsPerSide + i
        const b = a + 1
        const c = a + vertsPerSide
        const d = c + 1
        indices[ii++] = a
        indices[ii++] = c
        indices[ii++] = b
        indices[ii++] = b
        indices[ii++] = c
        indices[ii++] = d
      }
    }
    idxBuf = gl.createBuffer()
    if (!idxBuf) {
      cleanup()
      return fallback()
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW)

    posBuf = gl.createBuffer()
    if (!posBuf) {
      cleanup()
      return fallback()
    }

    fb = gl.createFramebuffer()
    if (!fb) {
      cleanup()
      return fallback()
    }

    const out = new ImageData(outW, outH)
    const sw = src.width
    const shSrc = src.height

    const buildStripMesh = (y0: number, stripHeight: number): Float32Array => {
      const data = new Float32Array(vertCount * 4)
      let k = 0
      for (let j = 0; j <= SEG; j++) {
        const tRow = j / SEG
        const vFull = (y0 + tRow * stripHeight) / outH
        const ndcY = 1 - tRow * 2
        for (let i = 0; i <= SEG; i++) {
          const u = i / SEG
          const ndcX = u * 2 - 1
          const p = sample(u, vFull)
          let uvX: number
          let uvY: number
          if (Number.isFinite(p.x) && Number.isFinite(p.y)) {
            uvX = p.x / sw
            uvY = 1 - p.y / shSrc
          } else {
            // Match warpImage: non-finite resolves to source pixel (0,0) centre.
            uvX = 0.5 / sw
            uvY = 1 - 0.5 / shSrc
          }
          data[k++] = ndcX
          data[k++] = ndcY
          data[k++] = uvX
          data[k++] = uvY
        }
      }
      return data
    }

    for (let y0 = 0; y0 < outH; y0 += stripH) {
      const sh = Math.min(stripH, outH - y0)

      // Per-strip FBO texture
      fbTex = gl.createTexture()
      if (!fbTex) {
        cleanup()
        return fallback()
      }
      gl.bindTexture(gl.TEXTURE_2D, fbTex)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, outW, sh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)

      gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fbTex, 0)
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        cleanup()
        return fallback()
      }

      gl.viewport(0, 0, outW, sh)
      gl.disable(gl.DEPTH_TEST)
      gl.disable(gl.BLEND)
      gl.clearColor(0, 0, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)

      gl.bindTexture(gl.TEXTURE_2D, srcTex)
      gl.useProgram(program)
      gl.uniform1i(uTex, 0)

      const mesh = buildStripMesh(y0, sh)
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf)
      gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STREAM_DRAW)

      const stride = 4 * 4
      gl.enableVertexAttribArray(aPos)
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, stride, 0)
      gl.enableVertexAttribArray(aUV)
      gl.vertexAttribPointer(aUV, 2, gl.FLOAT, false, stride, 8)

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf)
      gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0)

      const buf = new Uint8Array(outW * sh * 4)
      gl.readPixels(0, 0, outW, sh, gl.RGBA, gl.UNSIGNED_BYTE, buf)

      // GL readPixels rows are bottom-up; ImageData rows are top-down.
      // Output row (y0 + r) corresponds to GL row (sh - 1 - r).
      const rowBytes = outW * 4
      for (let r = 0; r < sh; r++) {
        const srcStart = (sh - 1 - r) * rowBytes
        const dstStart = (y0 + r) * rowBytes
        out.data.set(buf.subarray(srcStart, srcStart + rowBytes), dstStart)
      }

      // Release per-strip FBO texture
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0)
      gl.deleteTexture(fbTex)
      fbTex = null
    }

    cleanup()
    return { data: out, warnings: [] }
  } catch {
    // Best-effort cleanup; then CPU fallback.
    try {
      cleanup()
    } catch {
      // ignore secondary cleanup failure
    }
    return fallback()
  }
}
