import { renderCore } from './renderCore'
import type { RenderRequest, RenderResponse } from './renderCore'

const isWorkerScope =
  typeof self !== 'undefined' &&
  typeof (self as unknown as { document?: unknown }).document === 'undefined' &&
  typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function'

if (isWorkerScope) {
  const ctx = self as unknown as {
    onmessage: ((ev: MessageEvent<RenderRequest>) => void) | null
    postMessage: (msg: RenderResponse, transfer?: Transferable[]) => void
  }
  ctx.onmessage = async (ev: MessageEvent<RenderRequest>) => {
    const req = ev.data
    try {
      const res = await renderCore(req)
      const response: RenderResponse = { id: req.id, ...res }
      ctx.postMessage(response, [response.data.data.buffer])
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      ctx.postMessage({ id: req.id, error: message })
    }
  }
}