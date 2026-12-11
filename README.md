# Clearroom

Clearroom is a browser-only photo and document cleanup tool. Your images never leave your device: there is no upload, no server processing, and no generative AI. Faces and content are never invented or "restored" by guessing — edits are manual (corner pins, warp, crop/straighten) and deterministic pixel processing.

## Limits

- Blur and out-of-focus detail cannot be restored.
- Clipped/overexposed highlights are unrecoverable (the pixel values are gone).
- HEIC photos are not supported yet — convert to JPG or PNG first.
- Very large images may use a reduced working resolution for stability.

## Run locally

Requires Node.js **>= 22.12**.

```bash
npm install
npm run dev     # start the local dev server
npm run build   # typecheck + production build
npm test        # unit tests (Vitest)
npm run e2e     # end-to-end + accessibility tests (Playwright)
npm run e2e:perf  # 12 MP export performance budget (timing gate)
npm run budget  # first-load JS gzip budget check
```

## Browser support

- Evergreen **Chrome**, **Edge**, **Firefox**, and **Safari** (current versions).
- **WebGL1+** is used for the preview accelerator when available, with a CPU fallback.
- A **Web Worker** is used for the export/render path, with an inline fallback when workers are unavailable.

## Architecture (pointers)

- `src/core/` — deterministic image pipeline: ingest, geometry/warp (corners/curved/grid), colour/tone/detail ops, stats, export (JPEG/PNG/PDF) and EXIF handling. Pure `ImageData -> OpList -> ImageData` contract.
- `src/worker/` — `renderCore` + `pipeline.worker.ts` run the pipeline off the main thread; the UI coalesces renders per lane.
- `src/ui/` — React UI (drop/strip/canvas/pins/adjust/export). The canvas draws the processed preview over the source frame; pins stay in source coordinates.
- `src/strings/en.ts` — all user-visible strings.
- `tests/core/` — unit tests; `tests/e2e/` — Playwright flows and accessibility checks.

## Design docs

- `docs/superpowers/specs/2026-12-07-clearroom-design.md` — product and architecture spec (the binding rules: deterministic processing, no learned models, export contracts).
- `docs/superpowers/plans/2026-12-07-clearroom.md` — the 30-task implementation plan, kept as a record of how the build was sequenced and tested.

## Deploy

`vercel.json` is included for a static Vite deployment — no server, no environment variables.
