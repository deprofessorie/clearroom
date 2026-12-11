# Clearroom — design

**Date:** 2026-12-07
**Working title:** Clearroom (the owner may rename it; nothing depends on the name)
**Location:** `restorer/` inside this repository, deployed as its own Vercel project (root directory `restorer/`). The portfolio site at the repository root is not touched.

---

## 1. Intent

A shopkeeper photographs a receipt, an invoice, a KYC document or a product with a phone. The photo
is bent, badly lit, the colour is wrong, or a hand shadow lies across it. They open Clearroom in a
browser, drop the photo in, place pins on the paper's edges, and get back a flat, evenly lit,
correctly coloured document they can save as an image or a print-ready PDF.

The same tool restores ordinary photographs — product shots for a Facebook listing, a portrait for a
form — by colour grading and tone correction only.

**Why it exists:** the shopkeeper's real problem is not photo quality in the abstract. It is that a
badly shot receipt is unreadable when a supplier disputes a delivery, and a badly shot ID card gets
rejected at a bank counter. The tool has to make the document *legible and believable*, not pretty.

**Who uses it:** the owner, and friends who are shopkeepers. Not the public. No accounts, no billing,
no admin.

**Success looks like:** a bent, flash-blasted receipt photographed on a counter is straightened,
evenly lit and readable in well under a minute of actual work, on a mid-range Android phone, without
the image leaving the device. Concretely: preview visible within 2 seconds of dropping the file, a
12 MP export finished within 6.

---

## 2. The trust guarantee

The owner's hard requirement: **AI must not change a face.** This design makes that a property of the
architecture rather than a promise.

> **Every output pixel is a deterministic function of the input pixels. The pipeline contains no
> learned model and no generative step. Nothing is added, removed, relocated or invented. Spatial
> warping occurs only in document mode, and only where the user has placed the pins.**

Consequences, stated plainly because they are the honest limits:

- A blurry photo is **sharpened**, not restored. Detail that was never captured does not appear.
- Blown-out highlights are **compressed back into range**, not recovered. Pixels already at maximum
  hold no information; the tool may show a warning that a region is unrecoverable.
- A face is relit and recoloured by global operations. It is never reshaped, never retextured, never
  replaced, never "enhanced" by a model.
- No image ever leaves the browser.

This is a feature to show people, not a limitation to hide. The interface says it once, quietly, and
means it: *everything is done on this device; nothing is invented.*

---

## 3. Goals

1. **Document mode** that makes a photographed document flat, evenly lit, correctly coloured and
   legible, with three warping models (see §6).
2. **Photo mode** that colour grades and corrects tone on any photograph, with skin tones protected
   from hue and saturation drift.
3. **No upload, no server, no accounts.** Nothing leaves the device. A plain static deploy, free to host.
4. **Manual pins as the guaranteed path.** Automatic detection is an accelerator that can fail
   without breaking the workflow.
5. **Several images per session**, edited one at a time, each keeping its own pins and adjustments.
6. **Export** to JPEG/PNG and to a multi-page PDF, sized for print.
7. **A processing core that is independent of the interface**, so the same code can later run behind
   a server or inside a Windows app without being rewritten.

## 4. Non-goals (v1)

- Batch-apply-one-preset-to-twenty-files. (Session holds several images; each is edited individually.)
- Automatic curved-page dewarping with no user input (no model, by design).
- Super-resolution, face restoration, generative fill, object removal.
- RAW development, colour-managed ICC workflows, 16-bit editing.
- Video, scanning hardware, OCR/text extraction.
- Offline/PWA install and a service worker. A shop with flaky data still gets a working page once
  loaded; it simply is not an installable app in v1.
- User accounts, cloud storage, sharing links, analytics on images.
- The Windows app itself. Only the core is written so it can host it later.

## 5. Anti-goals

These are failures even if the software runs:

- An image that looks better but is **no longer faithful** — a face that reads as a different person.
- A straightening that **silently distorts** proportions, so a receipt's totals no longer line up
  with its columns.
- A result that requires a manual to achieve. A shopkeeper gives up rather than reads instructions.
- Anything that leaks a document off the device.
- Silent failure: the tool guessing at corners, producing garbage, and not saying it guessed.
- Shipping the 8.5 MB OpenCV.js payload to shop data plans to solve a problem the user was already
  going to solve by hand.

---

## 6. Approaches considered and chosen

### 6.1 Where it runs

| | A. All in the browser | B. Browser + server you maintain | C. Desktop app first |
|---|---|---|---|
| Friends open a link | yes | no, needs a reachable host | no, needs an install |
| Documents leave the device | never | always | never |
| Cost | free on Vercel | monthly | free, but install + updates |
| Quality ceiling | browser CPU/GPU | highest | highest |
| Time to first usable build | shortest | longer | longest |

**Chosen: A.** B fails the one stated requirement — "share with my friends" — and is the only option
that puts someone's ID card on a machine the owner has to secure. C is what the owner asked for later,
not now. A's quality ceiling is not a real limit here, because the pipeline is classical maths that a
GPU handles in milliseconds.

### 6.2 Document detection

- **Ship OpenCV.js (8.5 MB) via `jscanify`** — robust and proven, but a 8.5 MB first load is a real
  cost on shop mobile data, for a feature the user will override by hand anyway.
- **Write a ~400-line detector** (gradient magnitude → contour trace → largest quadrilateral →
  line-fit corner refinement). No payload, tuned to this exact use case.

**Chosen: write our own.** Detection is a *suggestion*; manual pins are the contract. Payload budget
stays under 250 KB gzipped.

### 6.3 Document warping — the part the owner asked for specifically

The owner chose *"spline or mesh warp with as many pins as you like"*. Three models, one interface:

1. **Corners** — 4 pins, projective homography (DLT). Exact for flat paper. The fastest common case.
2. **Curved edges** — 4 corner pins plus draggable mid-edge handles, each edge a quadratic Bézier.
   The four boundary curves feed a **Coons patch**, which interpolates all four edges exactly and
   stays smooth inside. Handles a receipt curled over a counter edge or a page bulging at the spine,
   with only four extra handles.
3. **Grid** — an *N×M* mesh of nodes; the user drags any node, and the surface is interpolated
   smoothly between them. This is the "as many pins as you like" mode, and it handles twisted and
   partly folded paper that no single projective or four-curve model can express.

All three reduce to **a dense grid of source positions**, so the renderer only ever knows how to draw
a texture-mapped triangle mesh. One renderer, one exporter, one GPU path.

Why not thin-plate splines for mode 3: TPS is elegant but unstable outside the control points' convex
hull, and it will visibly fold when the user drags a boundary node inward. A bounded mesh grid cannot
leave the paper, and interpolation between nodes is predictable — which matters more than smoothness
for a tool that must be trustworthy.

Why not a single "perspective correction" for everything: a homography is exact only when the surface
is a plane. Bent paper is not, so four pins on a curved receipt produce a result that is confidently
wrong. Offering the wrong tool under one name is how these apps lose trust.

### 6.4 The processing core

- **Chosen:** a `core/` module in TypeScript with no React, no DOM dependency beyond
  `OffscreenCanvas`/`ImageBitmap`, and no globals. It exposes a serialisable **op list**
  (`{op: "whiteBalance", params: {...}}`), so undo/redo, presets, and replay on another runtime all
  come free. That is the concrete meaning of "reusable by a server or a Windows app later".
- The interface (React) owns no image maths. It dispatches ops and draws previews.

### 6.5 Interface stack

- **Chosen:** Vite + TypeScript + React. The screen has draggable pins, pinch/zoom/pan, mode tabs,
  sliders and a thumbnail strip — state that gets tangled in hand-written DOM code.
- Rejected: plain vanilla JS (fine for the portfolio, wrong for this), Next.js (no server to render).

---

## 7. What the owner decided

| Decision | Answer |
|---|---|
| Users | Shopkeepers; personal tool shared with friends |
| Platform now | Web |
| Platform later | Native Windows app, reusing the core |
| Session | Several images loaded, edited **one at a time** |
| Language | English, all strings in one translatable file |
| Output | JPEG/PNG **and** PDF |
| Face rule | No AI on faces at all; grading and retouching only |
| Warp | Spline/mesh with arbitrary pins |
| Standard | "Properly done" — tests, no silent failures, honest limits |

## 8. What is the builder's call (mine, stated so they can be overruled)

- Package manager and build: `npm` + Vite. Tests: Vitest (core) + Playwright (flows).
- PDF generated client-side with `jsPDF`, embedding JPEG at 300 DPI. Chosen over a hand-written PDF
  writer because a malformed PDF that printers reject is exactly the "not properly done" failure the
  owner wants avoided. **The PDF module is dynamically imported on first export**, so it never sits in
  the first-load budget; the 250 KB budget governs first paint only.
- Preview renders at ≤1600 px on the long edge through WebGL. **Export re-runs the pipeline on the
  deterministic CPU path in a Worker**, so what is saved is never a screenshot of the preview and the
  saved bytes are reproducible. WebGL is preview-only and may differ from the CPU result by a
  sub-perceptual amount (vendor float precision); it is never the source of truth for an export.
- Export re-decodes the original file once, in a Worker, after a memory pre-check, so full resolution
  means the file's real resolution. If the original is too large to hold in memory, export uses the
  guarded working size and **the export button itself says the resolution being saved** — a label on
  the control, never a warning after the fact.
- Working colour space sRGB, gamma-aware operations, 8-bit in and out. No colour management in v1.
- Adjustments are stored per image and per session in memory; nothing persists to disk except on
  explicit export. No `localStorage` of image data (privacy, and quota).
- Default export strips EXIF (GPS from a phone photo is a privacy leak). A checkbox keeps it.
- Warnings are shown, not raised as errors: "highlight was overexposed here — pixels are gone",
  "corners guessed from a low-contrast edge — please check".
- The name: working title only.

---

## 9. The pipeline

Ordered, deterministic, resolution-independent. Every radius and threshold is expressed as a fraction
of image dimensions, so preview and full-resolution export agree.

**Shared by both modes**

1. **Ingest** — `createImageBitmap` (applies EXIF orientation), colour profile ignored, dimensions
   validated, memory guard for oversized images.
2. **Geometry** — document mode only: homography, Coons patch, or mesh, resampled in one pass.
3. **Illumination flattening** — estimate the low-frequency lighting field `B(x,y)` (downscale, large
   grey-scale closing, upscale, blur), then `out = in / max(B, ε) · target`. This one step removes
   hand shadows, flash hotspots and vignetting; it is the difference between "a photo of a receipt"
   and "a scan". Text is preserved because the division is low-frequency only. **On by default in
   document mode, off by default in photo mode**, where it appears as an "Even out lighting" slider:
   dividing a portrait by a lighting field flattens a face faster than any other operation in the
   pipeline, and a flattered-looking person is exactly what the owner forbade.
4. **White balance** — shades-of-grey (Minkowski p≈6) by default, with three overrides: tap a white
   point, tap a neutral grey, or pick a light source preset (daylight, fluorescent, mixed, warm).
5. **Tone** — black point, white point, exposure, highlight rolloff (compresses clipped regions back
   into range instead of clipping them harder), shadow lift.
6. **Detail** — bilateral denoise (strength low by default), unsharp mask computed on luminance only
   with a noise threshold, so sharpening does not amplify grain.

**Document mode extras**

7. **Paper neutralisation** — push the paper's measured white to neutral without touching ink colour.
8. **Clean scan** — optional adaptive threshold (Sauvola) with a strength slider, for receipts where
   legibility beats appearance. Off by default; it is destructive to colour stamps.
9. **Aspect preset** — A4, A5, ID-1 card (85.6 × 54 mm), receipt (auto length), or auto from pins.
   Governs both the output canvas and the PDF page. Behaviour is defined in §9.1.

**Photo mode extras**

10. **Skin protection** — skin-tone ranges in YCbCr are detected and hue/saturation changes are
    *damped* inside that range, so a portrait cannot drift green or orange no matter how the sliders
    are pushed. Tone operations remain global and unconstrained.
11. **Vibrance** (saturation weighted by existing saturation, so it lifts dull areas first),
    clarity (local contrast), lens vignette correction, straighten by angle.

Nothing above is learned, sampled from a dataset, or interpolated from other content.

### 9.1 Output geometry — what happens when the pins and the paper disagree

The default is **auto**: no preset, the output takes the aspect implied by the pins. Nothing is
distorted and nothing is guessed. Presets are opt-in and exist so a document prints at its true size.

When a preset is chosen and the pinned shape differs from it:

1. The ratio is corrected toward the paper's real shape, **capped at 5% per axis.** Paper on a counter
   is A4; pins placed by hand are a few pixels off, and correcting that is the whole point of naming
   the paper.
2. Beyond 5%, **no further correction.** The result is placed on the page with white margins, and the
   interface says in plain words that the pins look like a different shape and the document was
   letterboxed rather than stretched.
3. **Stretch-to-fill is never available.** It silently breaks a receipt's column alignment, which is
   the anti-goal this document exists to avoid.

A visible toggle, "Snap to paper shape", defaults on and can be switched off for a user who would
rather trust their own pins exactly. The 5% figure appears in the tooltip, so nobody has to guess
what "snap" is doing.

### 9.2 PDF pages

The PDF button exports **every image in the strip, in order, one page each** — five receipts become
one five-page file. A second control exports the current image alone. Page size comes from each
image's own preset, so a mixed session is legitimate:

- A4 and A5 documents get real A4/A5 pages at 300 DPI.
- ID cards get their true card size.
- **A long receipt gets its own long, narrow page** matching its shape exactly, so it reads correctly
  on a phone and prints on a receipt printer. Page length is capped at 508 mm (PDF's practical
  maximum for common readers); past that the receipt is scaled down rather than split, and the
  interface says so before export.

A mixed-size PDF is unusual but valid; the export dialog lists the page sizes it is about to produce
so nothing is a surprise at the print shop.


---

## 10. Screens

**One screen, four zones.** No wizard, no steps, no onboarding tour.

```
┌──────────┬───────────────────────────────┬──────────────┐
│ Images   │                               │ Mode         │
│          │        [ canvas ]             │  Document ▮  │
│  ▣ ▣ ▣   │     pins, pinch, pan          │  Photo       │
│  ▣ ▢ ▢   │                               │              │
│          │                               │ Warp         │
│  + add   │                               │  Corners     │
│          │                               │  Curved ▮    │
│          │                               │  Grid        │
│          │                               │              │
│          │                               │ [Auto detect]│
│          │                               │ ── sliders ──│
│          │                               │ Flatten  ▓▓░ │
│          │                               │ White bal ▓▓ │
│          │                               │ Sharpen  ▓░░ │
│          │                               │ [Reset]      │
├──────────┴───────────────────────────────┴──────────────┤
│ [ Compare ⟳ ]          [ JPG 12MP ] [ PNG ] [ PDF all · 1 ]│
└─────────────────────────────────────────────────────────┘
```

- **Compare** holds the original while pressed. It is the trust mechanism: the user can check that
  nothing moved or vanished.
- Drag to move a pin; arrow keys nudge a focused pin by 1 px (Shift for 10). Pins are 44 px hit
  targets even when drawn 12 px wide.
- In Grid mode, nodes appear on hover; the density is adjustable (e.g. 4×4 … 12×12) and edges are
  clamped so a node cannot be dragged outside the paper.
- The thumbnail strip holds the session. Switching images stashes that image's op list and restores
  the next one's. A dot marks images with unexported changes.
- Loading a 48 MP photo shows progress immediately; the interface never appears frozen.
- On phones the right panel slides up as a bottom sheet; the canvas keeps the full width.

---

## 11. Architecture

```
restorer/
  src/
    core/                 # no React, no globals, testable in Node
      ingest.ts           # decode, orient, validate, memory guard
      geometry/
        homography.ts     # 4-point DLT solve (normalised), apply, invert
        coons.ts          # four Bézier boundary curves -> patch
        mesh.ts           # grid nodes, bounded interpolation, subdivision
        warp.ts           # WarpModel -> dense source grid
      detect/
        quad.ts           # document detection, returns quad + confidence
      tone/
        shading.ts        # illumination field estimate + divide
        tone.ts           # black/white point, exposure, rolloff, shadows
        curves.ts
      colour/
        whitebalance.ts   # shades-of-grey, white/grey point, presets
        skinsafe.ts       # YCbCr skin damping
        vibrance.ts
      detail/
        denoise.ts        # bilateral
        sharpen.ts        # luminance unsharp with threshold
      scan.ts             # Sauvola adaptive threshold
      pipeline.ts         # OpList -> ImageData; preview and full-res
      render/
        webgl.ts          # mesh rasteriser + fragment ops
        cpu.ts            # fallback rasteriser
      export/
        encode.ts         # JPEG/PNG
        pdf.ts            # jsPDF wrapper, page sizes, 300 DPI
        exif.ts           # strip/hand-off metadata
      presets.ts
      types.ts            # OpList, WarpModel, Adjustment — the shared contract
    ui/                   # React
      App.tsx, Canvas.tsx, PinLayer.tsx, AdjustPanel.tsx, Strip.tsx
    strings/en.ts         # every user-visible string
  tests/
    core/                 # Vitest, golden images
    e2e/                  # Playwright
```

**The contract that makes the core reusable:** `types.ts` defines `ImageData → OpList → ImageData`.
The UI never holds pixels; it holds an `OpList`. A server or a Windows host can therefore take the
same JSON and reproduce an export exactly, because the export path is pure arithmetic over typed
arrays with a fixed operation order. Byte-identity is claimed **across hosts running the same code** —
not between the GPU preview and the CPU export, which is precisely why the GPU never writes a file.

**Rendering strategy.** Preview at ≤1600 px through WebGL: one vertex shader for the mesh, a fragment
chain for tone/colour/detail. Export runs the identical op list at full resolution on the CPU path in
a Worker, tiling by `MAX_TEXTURE_SIZE` where needed (older iOS caps canvases near 16 MP). The CPU path
is also the automatic fallback when WebGL is unavailable — slower, and the source of truth either way.

---

## 12. Failure behaviour

- **No WebGL** → CPU path, with a one-line notice. Never a blank screen.
- **HEIC input** (common from iPhones): Safari decodes natively; Chrome/Firefox cannot. Detect the
  type, say "this browser cannot open iPhone HEIC photos — save as JPEG, or open in Safari". No
  1.5 MB decoder in v1.
- **Oversized image** → downscale to a guarded working size, and the export control states the
  resolution it will actually save. Export re-decodes the original once in a Worker after a memory
  check; if it cannot be held, the working size is saved and the button says so beforehand.
- **Detection fails or is unsure** → pins appear where the user is expected to adjust them, plus a
  plain warning. It never proceeds silently on a guess.
- **Glare/overexposure detected** → warning that those pixels are unrecoverable, with the option to
  reshoot. Honest beats clever.
- **Out of memory** → offer the downscaled result rather than crashing the tab.
- **Export failure** → nothing is lost; the session is still open.

## 13. Testing

- **Core maths (Vitest):** homography recovers a synthetically warped grid within 0.5 px; Coons patch
  reproduces its own boundary curves; mesh interpolation is bounded; white balance returns identity on
  an already-neutral image; shades-of-grey removes a known cast within tolerance; skin damping keeps
  a synthetic skin swatch inside a hue window when every slider is at maximum.
- **Golden images:** generate a synthetic receipt (text, columns, a logo), warp it with a known
  homography and a known shading field, run the CPU pipeline, assert the recovered image's text-region
  contrast and column alignment, and assert that column x-positions survive within 1 px — the honest
  proof that straightening does not distort proportions.
- **Aspect snapping:** a quad 3% off A4 snaps and prints true; a quad 20% off A4 is letterboxed, not
  stretched, and raises the warning; toggling "Snap to paper shape" off changes nothing but the ratio.
- **PDF:** a mixed session produces pages in strip order with the expected page sizes, and a long
  receipt produces a custom-length page capped at 508 mm. Each generated file is opened by a parser
  in the test, so a malformed PDF fails CI rather than a printer.
- **Determinism:** the same `OpList` on the same input produces identical bytes, twice, on the export
  path. This is what makes "the core can be reused by a server or a Windows app" a fact rather than a
  claim.
- **Performance budget, asserted in CI on a throttled profile:** drop → preview under 2 s; 12 MP
  full-resolution export under 6 s. The GPU path is excluded from correctness assertions; it is
  asserted only for the 16 ms preview frame target.
- **E2E (Playwright):** drop an image, drag pins, adjust, export, and verify the downloaded file
  opens and has the expected dimensions.
- **Manual matrix, documented:** Android Chrome, iOS Safari, Windows Chrome/Edge, one low-end device.
- **Payload budget:** first load under 250 KB gzipped, asserted in CI. The PDF module is a separate
  lazily-loaded chunk and is measured separately, so it can never quietly blow the first-paint number.

## 14. Delivery order

1. Core contract + ingest + CPU render + export (a photo can go in and come out, deterministically).
2. Document warp — homography, then Coons, then grid — with pins and the WebGL preview renderer.
3. Illumination flattening, white balance, tone, detail — with the golden-image tests in place first.
4. Output geometry: aspect presets, the 5% snap, auto default.
5. Photo mode, skin protection, flattening off by default.
6. Session strip, compare, JPEG/PNG/PDF export with per-image page sizes.
7. Warnings, fallbacks, accessibility pass, performance budgets, manual device matrix.
8. Deploy to Vercel as its own project.

## 15. Resolved with the owner

| Question | Answer |
|---|---|
| Pins vs chosen paper shape | Snap toward the true shape, **capped at 5% per axis**; letterbox with a warning beyond that; auto is the default; toggle available |
| PDF contents | **Every image in the strip, one page each, in order**; a second control exports the current one |
| Long receipt page | **Its own long, narrow page**, capped at 508 mm, scaled rather than split |
| Flattening in photo mode | Off by default, "Even out lighting" slider |
| Offline | Not a v1 goal — plain static deploy, no service worker |
| Byte-identity | Across hosts running the same code; GPU is preview-only |

Still the owner's to change, and none of it blocks planning:

1. **Name.** Working title "Clearroom". No code depends on it.
2. **Presets.** Ship shop-flavoured one-click presets ("Receipt", "Invoice A4", "ID card", "Product on
   white") as saved `OpList`s. My call: ship them — a shopkeeper will tap a preset and never touch a
   slider. Say if you'd rather keep it bare sliders.
3. **Telemetry.** None in v1, and never anything derived from an image.
