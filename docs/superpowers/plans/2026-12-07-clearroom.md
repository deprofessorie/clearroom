# Clearroom Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a browser-only tool that straightens a photographed document with user-placed pins, flattens its lighting, corrects its colour, and exports a corrected image or print-ready PDF — with no learned model anywhere in the pipeline.

**Architecture:** A framework-free TypeScript `core/` turns `ImageData + OpList + WarpModel` into `ImageData` and emits typed warnings. React owns only state and drawing. Export always runs the core's deterministic CPU path inside a Worker; WebGL, added last, is a preview accelerator that is never the source of truth.

**Tech Stack:** TypeScript, Vite, React 18, Vitest, Playwright, jsPDF (lazy chunk), pdf-lib (tests only). **Node 22.12+ for building** (Vite 8 and Vitest 5 require it; end users receive a static bundle and need nothing). No runtime network calls, no AI libraries.

**Spec:** `docs/superpowers/specs/2026-12-07-clearroom-design.md`

## Global Constraints

- **No learned model, no generative step, no network call at runtime.** Every output pixel is a deterministic function of input pixels. (Spec §2)
- **First load under 250 KB gzipped.** Asserted in CI against the entry chunk only; `pdf.ts` is a separate lazy chunk. (Spec §8)
- **Preview ≤1600 px on the long edge. Export re-runs at full resolution on the CPU path in a Worker.** (Spec §8, §11)
- **sRGB, 8-bit in and out.** No colour management. (Spec §8)
- **Every user-visible string lives in `src/strings/en.ts`.** No string literals in components. (Spec §7)
- **No `localStorage` of image data. EXIF stripped on export unless explicitly kept.** (Spec §8)
- **Determinism:** the same `OpList` + input produces identical bytes, twice. (Spec §13)
- **Aspect snap cap 5% per axis**, letterbox beyond, never stretch. Auto is the default. (Spec §9.1)
- **Receipt PDF page length capped at 508 mm**, scaled rather than split. (Spec §9.2)
- **Perf budget:** drop→preview under 2 s, 12 MP full export under 6 s. (Spec §1, §13)
- **Warnings, not silent guesses, and not thrown errors:** `clipped`, `lowConfidenceCorners`, `letterboxed`, `guardedResolution`, `heic`, `noWebGL`, `receiptScaled`, `degenerateQuad`. (Spec §12)
- **Not in v1:** service worker, offline install, batch presets, HEIC decoding, super-resolution, OCR. (Spec §4)

## Review Focus

Each line names an input the spec implies but no feature test covers, the behaviour a person would expect, and the task whose tests pin it.

1. **Pins placed on top of each other, or three of four collinear.** A person drags a corner onto its neighbour by accident. Expect: no NaN geometry and no blank canvas — `degenerateQuad` warning, image shown unwarped. → Task 4, Task 7.
2. **A greyscale or palette-indexed PNG.** Expect: correct output, no green/black halos from a launderd alpha step. → Task 3 (normalise to RGBA onto white in ingest).
3. **A truncated or corrupt JPEG.** Expect: a plain message, never a frozen or blank application. → Task 3.
4. **An EXIF-orientation-6 photo (rotated by the phone).** Expect: pins drawn on the displayed image land on the same pixels at export. → Task 3, Task 20.
5. **Pins exactly on the frame edge, zero margin.** Expect: no out-of-bounds read, no smeared edge column. → Task 8.

---

## Part A — Foundation: an image goes in and comes out

### Task 1: Scaffold, toolchain, and the payload budget gate

**Files:**
- Create: `restorer/package.json`, `restorer/vite.config.ts`, `restorer/tsconfig.json`, `restorer/index.html`, `restorer/src/ui/main.tsx`, `restorer/src/strings/en.ts`, `restorer/scripts/budget.mjs`, `restorer/.gitignore`

**Interfaces:**
- Produces: `npm run build`, `npm test` (Vitest), `npm run e2e` (Playwright), `npm run budget`.

- [ ] **Step 1: Write the budget script's failing check**

`scripts/budget.mjs` reads `dist/assets/*.js`, gzips each, sums all chunks except any whose name contains `pdf`, and exits 1 when the sum exceeds `250 * 1024`, printing per-file sizes.

- [ ] **Step 2: Run it to verify it fails**

Run: `node scripts/budget.mjs`
Expected: FAIL — `ENOENT dist/assets`, since nothing is built.

- [ ] **Step 3: Scaffold**

`npm create vite@latest . -- --template react-ts`, then add to `package.json`: `"test": "vitest run"`, `"e2e": "playwright test"`, `"budget": "node scripts/budget.mjs"`, `"build": "tsc -b && vite build"`. Add `src/strings/en.ts` exporting `export const strings = { appName: 'Clearroom', ... } as const;` with every label used in later tasks added as they appear.

Create `tests/helpers.ts` once with the utilities the later tasks import — `fixture(name): File`, `expectPt(actual, expected, tol = 1e-3)`, `lerp2(quad, u, v)`, `bez([p0,p1,p2], t)`, `meanLuma`, `minLuma`, `percentile`, `spread`, `variance`, `decodeToData(blob)` — and create `tests/e2e/helpers.ts` with `dropImage`, `dropFiles`, `readScale`, `pan`, `sliderValue`, `setSlider`, `pinPos`, `nodeImagePos`. **A later task that needs another helper appends it to these two files; it never defines a second copy or a local variant.**

- [ ] **Step 4: Run build and budget**

Run: `npm run build && npm run budget`
Expected: PASS, entry chunk reported well under 250 KB.

- [ ] **Step 5: Commit**

```bash
git add restorer
git commit -m "chore(restorer): scaffold Vite + React + TS with payload budget gate"
```

---

### Task 2: The core contract

**Files:**
- Create: `restorer/src/core/types.ts`, `restorer/tests/core/types.test.ts`

**Interfaces:**
- Produces: `Pt`, `Quad`, `Mat3`, `Op`, `OpList`, `WarpModel`, `AspectPreset`, `Warning`, `WarningCode`, `DocJob`, `PipelineInput`, `PipelineOutput`. Every later task imports from here; no task redefines these.

- [ ] **Step 1: Write the failing test**

```ts
const job: DocJob = {
  id: 'a', file: new File([], 'x.jpg'), mode: 'document',
  warp: { kind: 'corners', quad: [{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}] },
  ops: [], aspect: 'auto', snapToPaper: true,
};
expect(job.warp).toBeTruthy();
expect(Object.keys(opDefaults).sort()).toEqual(
  ['clarity','detail','flatten','paper','rotate','scan','tone','vibrance','vignetteFix','whiteBalance']);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/core/types.test.ts`
Expected: FAIL — cannot resolve `core/types`.

- [ ] **Step 3: Implement the types**

Define exactly: `Pt {x:number;y:number}`; `Quad = [Pt,Pt,Pt,Pt]` clockwise from top-left; `Mat3` as a 9-number tuple; `WarpModel` as the three-variant union from the spec (`corners` / `curved` / `grid`); `Op` union (`flatten`, `whiteBalance`, `tone`, `detail`, `paper`, `scan`, `vibrance`, `clarity`, `vignetteFix`, `rotate`); `OpList = Op[]`; `AspectPreset = 'auto'|'a4'|'a5'|'id1'|'receipt'`; `WarningCode` as the eight codes in Global Constraints; `PipelineInput { data: ImageData; warp: WarpModel | null; outW: number; outH: number; ops: OpList }`; `PipelineOutput { data: ImageData; warnings: Warning[] }`. Export `opDefaults` giving each op's neutral value, so "Reset" is data, not code.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/core/types.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/types.ts restorer/tests/core/types.test.ts
git commit -m "feat(core): define the ImageData -> OpList -> ImageData contract"
```

---

### Task 3: Ingest — decode, orient, normalise, guard

**Files:**
- Create: `restorer/src/core/ingest.ts`, `restorer/tests/core/ingest.test.ts`, `restorer/tests/fixtures/make-fixtures.mjs` plus the six files it generates (`alpha.png`, `grey.png`, `palette.png`, `exif6.jpg`, `broken.jpg`, `huge.jpg`) — every fixture is produced by that committed script so its provenance is reproducible; no hand-authored binaries.

**Interfaces:**
- Produces: `MAX_WORKING_PIXELS`, `Ingested`, `IngestError`, `ingest(file: File, opts?: {maxPixels?: number}): Promise<Ingested>`, `toImageData(src: ImageBitmap): ImageData`.

- [ ] **Step 1: Write the failing tests** (Review Focus 2, 3, 4)

```ts
it('flattens a transparent PNG onto white', async () => {
  const d = await toImageData(await ingest(fixture('alpha.png')).then(r => r.bitmap));
  expect([d.data[0], d.data[1], d.data[2], d.data[3]]).toEqual([255,255,255,255]);
});
it('normalises greyscale to 3 equal channels', async () => {
  const d = await toImageData(await ingest(fixture('grey.png')).then(r => r.bitmap));
  expect(d.data[0]).toBe(d.data[1]); expect(d.data[1]).toBe(d.data[2]);
});
it('expands a palette-indexed PNG to real colour, not black', async () => {
  const d = await toImageData(await ingest(fixture('palette.png')).then(r => r.bitmap));
  expect(d.data[3]).toBe(255);
  expect([d.data[0], d.data[1], d.data[2]]).not.toEqual([0, 0, 0]);
});
it('guards oversized images without throwing', async () => {
  const r = await ingest(fixture('huge.jpg'), { maxPixels: 1_000_000 });
  expect(r.guarded).toBe(true);
  expect(r.width * r.height).toBeLessThanOrEqual(1_000_000);
});
it('rejects a truncated JPEG with a typed error', async () => {
  await expect(ingest(fixture('broken.jpg'))).rejects.toBeInstanceOf(IngestError);
});
it('applies EXIF orientation before reporting dimensions', async () => {
  const r = await ingest(fixture('exif6.jpg'));
  expect(r.width).toBeLessThan(r.height); // portrait file, landscape pixels
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/ingest.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

**First, configure Vitest to run in a real browser** — add `@vitest/browser` with its Playwright provider, set `test.browser = { enabled: true, provider: 'playwright', instances: [{ browser: 'chromium' }] }` in `vite.config.ts`, and run `npx playwright install chromium`. The APIs under test here (`createImageBitmap`, `OffscreenCanvas`) do not exist in Node, and stubbing them would test the stub. Task 9's canvas encoding needs the same environment, so this is configured once and shared.

**Then fix `tests/helpers.ts`'s `fixture()`** — Task 1 implemented it with `node:fs`, which cannot run in chromium. Rewrite it to fetch the bytes from `new URL('./fixtures/<name>', import.meta.url)` through Vite's server. From here the helper file is browser-only; `decodeToData` already was. Do not keep a Node code path nobody tests.

**Then generate the fixtures** with `tests/fixtures/make-fixtures.mjs`, runnable as `node tests/fixtures/make-fixtures.mjs` with no extra dependency, and commit both the script and its output. `exif6.jpg` is a landscape-pixel JPEG with an EXIF APP1 segment setting Orientation 6, so a correct ingest reports it as portrait; `broken.jpg` is a valid JPEG truncated mid-scan; `huge.jpg` is a flat colour above 1 MP so it compresses small.

`ingest` calls `createImageBitmap(file, { imageOrientation: 'from-image' })` (which applies EXIF), rejects with `IngestError` (code `'heic' | 'corrupt' | 'unsupported'`) when the MIME type is `image/heic`/`image/heif` or decoding throws, and downscales past `maxPixels` (default `MAX_WORKING_PIXELS = 16_000_000`) with `createImageBitmap(bitmap, { resizeWidth, resizeQuality: 'high' })`, setting `guarded`. `toImageData` draws onto an `OffscreenCanvas` over white, then returns `getImageData`, which performs the alpha flatten and the greyscale/palette normalisation in one place.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/ingest.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/ingest.ts restorer/tests
git commit -m "feat(core): ingest with EXIF orientation, RGBA normalisation, size guard"
```

---

### Task 4: Homography — four pins to a projective transform

**Files:**
- Create: `restorer/src/core/geometry/homography.ts`, `restorer/tests/core/homography.test.ts`

**Interfaces:**
- Produces: `homographyFromUnitSquare(q: Quad): Mat3 | null`, `invertH(m: Mat3): Mat3 | null`, `applyH(m: Mat3, u: number, v: number): Pt`.

- [ ] **Step 1: Write the failing tests** (Review Focus 1)

```ts
const q: Quad = [{x:100,y:80},{x:900,y:120},{x:880,y:700},{x:60,y:660}];
it('maps the unit square onto the quad', () => {
  const h = homographyFromUnitSquare(q)!;
  expectPt(applyH(h,0,0), q[0]); expectPt(applyH(h,1,0), q[1]);
  expectPt(applyH(h,1,1), q[2]); expectPt(applyH(h,0,1), q[3]);
});
it('round-trips through its inverse within 1e-6', () => {
  const h = homographyFromUnitSquare(q)!;
  const p = applyH(h, 0.37, 0.62);
  const back = applyH(invertH(h)!, p.x, p.y);   // Pt is {x,y}, not a tuple — do not spread it
  expect(back.x).toBeCloseTo(0.37, 6); expect(back.y).toBeCloseTo(0.62, 6);
});
it('returns null for a degenerate quad instead of NaN', () => {
  const flat: Quad = [{x:0,y:0},{x:10,y:0},{x:20,y:0},{x:5,y:0}];
  expect(homographyFromUnitSquare(flat)).toBeNull();
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/homography.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Normalised DLT: translate and scale both point sets to unit centroid/mean-distance before solving the 8×8 system by Gaussian elimination with partial pivoting, then denormalise. Reject with `null` when the smallest pivot is below `1e-12` (the degenerate case) rather than returning NaN. `invertH` uses the adjugate and returns `null` when `|det| < 1e-12`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/homography.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/geometry/homography.ts restorer/tests/core/homography.test.ts
git commit -m "feat(core): normalised DLT homography with degenerate-quad rejection"
```

---

### Task 5: Coons patch — four curved edges to a smooth surface

**Files:**
- Create: `restorer/src/core/geometry/coons.ts`, `restorer/tests/core/coons.test.ts`

**Interfaces:**
- Produces: `CurvedEdges { top, right, bottom, left: [Pt,Pt,Pt] }` (start, control, end; each runs clockwise), `coonsFromEdges(e: CurvedEdges): (u:number,v:number)=>Pt`, `edgesFromQuad(q: Quad): CurvedEdges`.

- [ ] **Step 1: Write the failing tests**

```ts
it('reduces to the bilinear map when the edges are straight', () => {
  const s = coonsFromEdges(edgesFromQuad(q));
  for (const [u,v] of [[0,0],[1,0],[1,1],[0,1],[0.5,0.5]] as const) {
    const p = s(u,v);
    expect(p.x).toBeCloseTo(lerp2(q,u,v).x, 6);
    expect(p.y).toBeCloseTo(lerp2(q,u,v).y, 6);
  }
});
it('passes exactly through a bowed top edge', () => {
  const e = edgesFromQuad(q); e.top[1] = {x:500,y:20};  // bulge upward
  const s = coonsFromEdges(e);
  for (let u = 0; u <= 1; u += 0.1) expectPt(s(u,0), bez(e.top,u), 1e-6);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/coons.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Standard bilinearly-blended Coons patch. Each edge is a **quadratic** Bézier `[start, control, end]`, so `bez(edge, t)` from `tests/helpers.ts` — there is no cubic edge in this type; `CurvedEdges` stores three points per side and the patch must not pretend otherwise. **The edge directions are clockwise (top q0→q1, right q1→q2, bottom q2→q3, left q3→q0), so the bottom and left edges must be evaluated in reverse to match the (u,v) parameterisation of the surface** — a plain substitution of all four edges in their stored direction gives a patch that misses its own corners, and the first test's `(0.5,0.5)` and corner cases are what catch that. Write it as:

```
Ctop(u) = bez(e.top, u)
Cright(v) = bez(e.right, v)
CbottomRev(u) = bez(e.bottom, 1 - u)
CleftRev(v) = bez(e.left, 1 - v)
B(u,v) = (1-u)(1-v)·q0 + u(1-v)·q1 + u·v·q2 + (1-u)v·q3
S(u,v) = (1-v)·Ctop(u) + v·CbottomRev(u) + (1-u)·CleftRev(v) + u·Cright(v) − B(u,v)
```

`edgesFromQuad` places each control point at the chord midpoint, which is what makes the identity case exact. If a test fails here, the formula is wrong — never adjust the test to match the formula, because Task 24's curved-edge handles are driven by whatever convention this patch pins down.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/coons.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/geometry/coons.ts restorer/tests/core/coons.test.ts
git commit -m "feat(core): Coons patch warp from four Bezier edges"
```

---

### Task 6: Mesh — as many pins as the user wants

**Files:**
- Create: `restorer/src/core/geometry/mesh.ts`, `restorer/tests/core/mesh.test.ts`

**Interfaces:**
- Produces: `MeshSpec { cols:number; rows:number; nodes:Pt[] }` (row-major, `nodes[row*cols+col]`), `meshSampler(m: MeshSpec): (u:number,v:number)=>Pt`, `clampMeshNodes(m: MeshSpec, limits: {w:number;h:number}): MeshSpec`, `meshFromQuad(q: Quad, cols: number, rows: number): MeshSpec`.

- [ ] **Step 1: Write the failing tests**

```ts
it('is the identity on an undeformed mesh', () => {
  const s = meshSampler(meshFromQuad(q, 4, 4));
  expectPt(s(0.5, 0.5), {x: lerp2(q,0.5,0.5).x, y: lerp2(q,0.5,0.5).y}, 1e-6);
});
it('moves exactly with a dragged interior node', () => {
  const m = meshFromQuad(q, 3, 3);
  m.nodes[1*3+1] = { x: 400, y: 350 };
  expectPt(meshSampler(m)(0.5, 0.5), {x:400,y:350}, 1e-6);
});
it('cannot be dragged outside the frame', () => {
  const m = meshFromQuad(q, 3, 3);
  m.nodes[0] = {x:-50,y:-50};                 // corner: frame clamp is the only constraint
  const c = clampMeshNodes(m, {w:1000,h:800});
  expect(c.nodes[0]).toEqual({x:0,y:0});
});
it('refuses to let a dragged node cross its neighbours', () => {
  const m = meshFromQuad(q, 3, 3);
  const rowAbove = m.nodes[1].y, frame = {w:1000,h:800};
  m.nodes[4] = {x:-50,y:9000};                // centre node, pushed past both neighbours
  const c = clampMeshNodes(m, frame);
  expect(c.nodes[4].x).toBe(0);               // frame clamp on x is unobstructed
  expect(c.nodes[4].y).toBeLessThanOrEqual(800);
  expect(c.nodes[4].y).toBeGreaterThanOrEqual(rowAbove); // never above the row above it
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/mesh.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Catmull-Rom interpolation across the node lattice (clamped at the border), which reproduces the identity when nodes are evenly spaced and interpolates exactly through dragged nodes. `clampMeshNodes` clamps every node to `[0,w]×[0,h]` **and additionally refuses to let a node cross its four neighbours, in row-major order — left to right within a row, then top to bottom within a column.** "Cross" means overshoot; a node may land exactly on its neighbour, because a collapsed edge is still a valid (if degenerate) patch, while a fold is not. Clamping must be idempotent: applying it twice changes nothing.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/mesh.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/geometry/mesh.ts restorer/tests/core/mesh.test.ts
git commit -m "feat(core): bounded Catmull-Rom mesh warp"
```

---

### Task 7: One warp interface for three models

**Files:**
- Create: `restorer/src/core/geometry/warp.ts`, `restorer/tests/core/warp.test.ts`

**Interfaces:**
- Produces: `samplerFor(model: WarpModel): { sample: (u: number, v: number) => Pt; warnings: Warning[] }`.

There is deliberately **no LUT in this task**. An earlier draft of this plan exported `buildLUT`/`sampleViaLUT`, and nothing after Task 7 would ever call them: Task 8 resamples through `sample` per pixel, and Task 29's accelerator is a 32×32 quad mesh with per-vertex UVs — which is the LUT, done properly and on the GPU. Shipping two unused exports into a 250 KB budget is how a bundle grows a feature nobody asked for.

- [ ] **Step 1: Write the failing tests** (Review Focus 1)

```ts
it('serves all three models through one sampler, and hits the corners', () => {
  const models: WarpModel[] = [
    { kind: 'corners', quad: q },
    { kind: 'curved', edges: edgesFromQuad(q) },
    { kind: 'grid', mesh: meshFromQuad(q, 4, 4) },
  ];
  for (const m of models) {
    const s = samplerFor(m).sample;
    expectPt(s(0, 0), q[0]); expectPt(s(1, 0), q[1]);
    expectPt(s(1, 1), q[2]); expectPt(s(0, 1), q[3]);
  }
});
it('puts the projective centre where a homography puts it', () => {
  // The centre of a general quad is NOT the bilinear mean: a homography sends
  // (0.5,0.5) to the crossing of the diagonals. Asserting the bilinear mean here
  // would pass a bilinear implementation off as a projective one, which is the
  // exact bug this task exists to prevent.
  const s = samplerFor({ kind: 'corners', quad: q }).sample;
  const centre = diagonalCrossing(q);
  expectPt(s(0.5, 0.5), centre, 1e-6);
  expectPt(s(0.5, 0.5), lerp2(q, 0.5, 0.5), 1e-6);   // true only because q is a parallelogram
});
it('falls back to the identity quad on a degenerate corner set', () => {
  const s = samplerFor({kind:'corners', quad: flatQuad});
  expect(Number.isFinite(s.sample(0.5,0.5).x)).toBe(true);
  expect(Number.isFinite(s.sample(0.5,0.5).y)).toBe(true);
  expect(s.warnings.map(w => w.code)).toContain('degenerateQuad');
});
```

Define `q` and `flatQuad` at the top of this test file. `q` is a **parallelogram**, not a general quad, which is what makes the second test's two equalities both true; `flatQuad` is four collinear points. `diagonalCrossing(quad)` appends to `tests/helpers.ts`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/warp.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

`samplerFor` dispatches on `kind`. Export it as `samplerFor(model): { sample: (u,v)=>Pt; warnings: Warning[] }` — no module-level mutable state, because two images render concurrently. For `corners` it calls `homographyFromUnitSquare`; on `null` it returns an identity sampler over the quad's bounding box and a `degenerateQuad` warning. For `curved` it wraps `coonsFromEdges`; for `grid` it wraps `meshSampler`. The warning array is created by this call and never shared, so two concurrent renders cannot contaminate each other.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/warp.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/geometry/warp.ts restorer/tests/core/warp.test.ts
git commit -m "feat(core): one warp sampler over all three models"
```

---

### Task 8: CPU resampling

**Files:**
- Create: `restorer/src/core/render/resample.ts`, `restorer/tests/core/resample.test.ts`

**Interfaces:**
- Produces: `warpImage(src: ImageData, outW: number, outH: number, sample: (u,v)=>Pt): ImageData`.

- [ ] **Step 1: Write the failing tests** (Review Focus 5)

```ts
// The test image is fully opaque 64×64 with pixel (0,0) = (10,20,30).
it('is a pixel-exact copy when the sampler is the identity', () => {
  const out = warpImage(src, src.width, src.height, identitySampler(src));
  expect(out.data).toEqual(src.data);
});
it('clamps instead of reading out of bounds at the frame edge', () => {
  // u is never 0 (it is (x+0.5)/w), so x = u*10_000 puts EVERY sample past the
  // right edge; a clamped sampler must therefore return the last column for
  // every output pixel. `every(Number.isFinite)` cannot test this: a
  // Uint8ClampedArray clamps and zeroes NaN on write, so the predicate is true
  // by construction of the array type, not by the resampler.
  const marked = edgeMarker(64, 64);        // black, rightmost column pure red
  const out = warpImage(marked, 64, 64, (u,v) => ({ x: u*10_000, y: v*10_000 }));
  for (const i of [0, 32, 63*64 + 63]) {
    expect([out.data[i*4], out.data[i*4+1], out.data[i*4+2], out.data[i*4+3]]).toEqual([255,0,0,255]);
  }
});
it('turns a non-finite sample into a real pixel, not a NaN', () => {
  // Math.min(Math.max(NaN, 0), w-1) is NaN, so the obvious clamp IS the bug
  const out = warpImage(src, 8, 8, () => ({ x: NaN, y: 0 }));
  expect([out.data[0], out.data[1], out.data[2], out.data[3]]).toEqual([10,20,30,255]);
});
it('blends neighbours, so a half-pixel shift is not a hard edge', () => {
  const out = warpImage(twoTone(src), src.width, src.height, (u,v)=> ({x:u*src.width+0.5, y:v*src.height}));
  expect(out.data[middlePixel]).toBeGreaterThan(0);
  expect(out.data[middlePixel]).toBeLessThan(255);
});
```

**`middlePixel` is the last pixel *before* the two-tone split, not the middle one.** `twoTone` is a hard split: left half 0, right half 255, split at `width/2`. With the `+0.5` sampler, output pixel `width/2 - 1` blends 0 with 255 and lands near 127; pixel `width/2` blends 255 with 255 and stays 255. So `middlePixel` is the red-channel offset of `(width/2 - 1, height/2)` — pick the centre pixel and the test only passes if the blend *never happens*.

**The identity test needs an opaque source.** `new ImageData(w,h)` initialises every channel to 0, alpha included, while the resampler writes alpha 255 by design — so a fixture built the obvious way fails `toEqual` on alpha alone, and the natural "fix" is to start preserving source alpha, quietly changing the documented contract.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/resample.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Per output pixel: convert `(x+0.5)/outW, (y+0.5)/outH` to `(u,v)`, call the sampler, bilinearly sample with clamped coordinates, write RGBA with alpha 255. **A non-finite coordinate resolves to pixel `(0,0)`**, deliberately and unconditionally: "nearest valid pixel" is undefined for NaN, and the idiom it invites (`Math.min(Math.max(NaN, 0), w-1)`) propagates the NaN it was written to remove. Alpha 255 is the contract, not a fallback — a warped document is opaque.

**Pin the coordinate convention, because the identity test depends on it:** the sampler returns **continuous image coordinates in which pixel `i` spans `[i, i+1)` and its centre sits at `i + 0.5`**. So after calling the sampler, subtract `0.5` from each axis before taking `floor` to get the pixel index and the bilinear weight. With that rule `identitySampler(src)` — written `(u,v) => ({ x: u * src.width, y: v * src.height })` — reproduces the source exactly, which is what makes the first test a real assertion rather than a coincidence. Get the convention wrong and the identity test fails with no hint as to why.

`identitySampler`, `twoTone`, `edgeMarker` and the `middlePixel` index are not defined yet — **append them to `tests/helpers.ts`**; do not define local copies, and do not invent a second variant of a helper that already exists.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/resample.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/render/resample.ts restorer/tests/core/resample.test.ts
git commit -m "feat(core): bilinear warp resampler with edge clamping"
```

---

### Task 9: Encode and strip metadata

**Files:**
- Create: `restorer/src/core/export/encode.ts`, `restorer/src/core/export/exif.ts`, `restorer/tests/core/encode.test.ts`

**Interfaces:**
- Produces: `toJpeg(data: ImageData, quality?: number): Promise<Blob>`, `toPng(data: ImageData): Promise<Blob>`, `stripMetadata(blob: Blob): Promise<Blob>`.

- [ ] **Step 1: Write the failing tests**

```ts
it('encodes a lossy JPEG, and higher quality is not smaller, on noisy content', async () => {
  const noisy = noiseData(256, 256);   // flat content does not grow with quality — noise does
  const b92 = await toJpeg(noisy, 0.92), b60 = await toJpeg(noisy, 0.6);
  expect(b92.type).toBe('image/jpeg'); expect(b92.size).toBeGreaterThan(b60.size);
});
it('encodes lossless PNG preserving every pixel', async () => {
  // alpha must be 255 throughout: drawImage premultiplies, so a translucent
  // source would fail this comparison for reasons unrelated to encoding
  const opaque = opaqueData(64, 64);
  const back = await decodeToData(await toPng(opaque));
  expect(back.data).toEqual(opaque.data);
});
it('strips a real EXIF segment rather than merely failing to add one', async () => {
  const withExif = await fixture('exif6.jpg').arrayBuffer();
  expect(containsExifMarker(new Uint8Array(withExif))).toBe(true);   // the fixture is the control
  const stripped = new Uint8Array(await (await stripMetadata(new Blob([withExif], {type:'image/jpeg'}))).arrayBuffer());
  expect(containsExifMarker(stripped)).toBe(false);
});
```

A canvas-encoded JPEG never carries EXIF, so checking a freshly encoded file for its absence proves nothing — `stripMetadata` could be the identity function and the test would still pass. Using the `exif6.jpg` fixture, which genuinely carries an APP1 segment, makes the assertion falsifiable. `containsExifMarker`, `noiseData`, `opaqueData` and `decodeToData` append to `tests/helpers.ts`. `noiseData` and `opaqueData` must be **fully opaque** (alpha 255): `toJpeg` composites transparent pixels over black, so a half-transparent source would change the encoded bytes for a reason unrelated to quality, and the PNG round-trip's `toEqual` compares RGBA bytes.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/encode.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

`OffscreenCanvas.convertToBlob({ type, quality })`. `stripMetadata` re-encodes through the canvas so no source metadata survives, and is the default export path; the "keep metadata" option bypasses it. Later UI passes `quality: 0.92` for JPEG and, for text-heavy documents, `0.95`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/encode.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/export
git commit -m "feat(core): JPEG/PNG encoding with metadata stripping"
```

---

### Task 10: Pipeline skeleton

**Files:**
- Create: `restorer/src/core/pipeline.ts`, `restorer/tests/core/pipeline.test.ts`

**Interfaces:**
- Consumes: Task 2 types, Task 7 sampler, Task 8 `warpImage`.
- Produces: `runPipeline(input: PipelineInput): PipelineOutput` and `applyOps(src: ImageData, ops: OpList, table: OpTable): ImageData`, where `OpTable` maps an op kind to `(src, op) => ImageData`. The warp stage runs first, then the ten ops in the fixed order `rotate`, `flatten`, `paper`, `whiteBalance`, `tone`, `scan`, `clarity`, `vibrance`, `vignetteFix`, `detail`. **`geometry` is not an op** — it is the warp stage itself, driven by `PipelineInput.warp`, and it does not appear in `OpList`.

**This task is the skeleton, and it is deliberately the first task that cannot be finished yet.** Nine of the ten ops do not exist at this commit (only `rotate`, which this task folds into the warp stage); Tasks 11–16 create the rest, and each one appends its entry to the table plus one test proving its op is reachable through `runPipeline`. That is the only check that catches "module written, never wired" — an op's own test passes whether or not the pipeline ever calls it.

**Do not ship stub ops that return their input unchanged.** A stub makes the pipeline look complete, and if a later task forgets to replace one, every op test still passes while the feature does nothing. `applyOps` takes its table as an argument precisely so the ordering can be tested with deliberately fake implementations living in the test file.

- [ ] **Step 1: Write the failing tests**

```ts
// two fake implementations for two *table* ops, chosen because they do NOT
// commute: flattening (×2) then toning (+10) is not toning then flattening.
// `rotate` is deliberately NOT one of them — it is folded into the warp-stage
// sampler, not applied through the table, so it never reaches `applyOps`.
const flattenFake = (s: ImageData) => mapChannels(s, v => v * 2);
const toneFake = (s: ImageData) => mapChannels(s, v => v + 10);
const table: OpTable = { flatten: flattenFake, tone: toneFake };
// `src` keeps every channel under 128 so ×2 and +10 never hit the 255 clamp —
// a clamped fake would make the two orders converge and the test would pass
// while proving nothing about the sort.

it('applies ops in the documented order regardless of array order', () => {
  const a = applyOps(src, [toneOp, flattenOp], table);
  const b = applyOps(src, [flattenOp, toneOp], table);
  expect(a.data).toEqual(b.data);                       // array order is irrelevant
  expect(a.data).toEqual(toneFake(flattenFake(src)).data); // ...and flatten really runs first
  expect(a.data).not.toEqual(flattenFake(toneFake(src)).data);
});
it('is deterministic', () => {
  expect(runPipeline(base).data.data).toEqual(runPipeline(base).data.data);
});
it('warps only when a model is present', () => {
  expect(runPipeline({...base, warp: null}).data.width).toBe(base.data.width);   // null warp → passthrough at source size
  expect(runPipeline({...base, warp: corners}).data.width).toBe(base.outW);      // a model → the computed output size
});
it('surfaces the degenerate-quad warning but still returns pixels', () => {
  const r = runPipeline({ ...base, warp: {kind:'corners', quad: flatQuad} });
  expect(r.warnings.map(w => w.code)).toContain('degenerateQuad');
  expect(r.data.width).toBeGreaterThan(0);
});
it('rotates the sampler, so the output size never changes', () => {
  // rotateOp carries a NON-ZERO angle (say 15°); at 0° this would equal `plain`
  // and the assertion below would prove nothing.
  const plain = runPipeline({ ...base, ops: [{ op: 'rotate', angle: 0 }] });
  const turned = runPipeline({ ...base, ops: [rotateOp] });
  expect(turned.data.width).toBe(plain.data.width);
  expect(turned.data.height).toBe(plain.data.height);
  expect(turned.data.data).not.toEqual(plain.data.data);
});
```

Define the test fixtures this file needs locally: `src` (opaque, values under 128, small), `base` (a full `PipelineInput` with `outW`/`outH` set), `flattenOp`, `toneOp`, `rotateOp` (angle 15), `corners` and `flatQuad`. `mapChannels` appends to `tests/helpers.ts`. `corners` is a `WarpModel` of kind `corners` over a non-degenerate quad; `flatQuad` is four collinear points.

`OpTable` is defined in `src/core/pipeline.ts` as `Partial<Record<Op['op'], (src: ImageData, op: Op) => ImageData>>` — **partial**, because at this commit the table holds only the ops that exist; Tasks 11–16 fill it in.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/pipeline.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Sort the op list by the fixed order above. Run the warp stage first: build the sampler with `samplerFor(warp)`, **pull any `rotate` op out of the list and fold its angle into the sampler** (`sample′(u,v) = sample(R⁻¹(u,v))`, rotation about the centre), and call `warpImage` into `outW×outH`. Then hand the result to `applyOps` with the table — passing only the *remaining* ops, so `rotate` is never applied twice.

**`rotate` composes with the sampler, it does not rotate the output pixels.** Output dimensions are the page geometry Task 17 computed from `outW×outH`; a post-op rotation changes those dimensions, so the exported image and its PDF page would silently disagree. Implement it as `sample′(u,v) = sample(R⁻¹·(u,v))` and leave the output size alone. It stays first in the documented order by construction.

The table `runPipeline` assembles is **empty at this commit** — no colour op exists yet — and Tasks 11–16 add their entries, each with a test proving the op is reachable through `runPipeline`. Each op is a no-op when it equals `opDefaults`, which is what keeps neutral settings free — apply that check in `applyOps`, so every op gets it for free and no op module has to repeat it. Warnings accumulate in a `Set` by code, and `samplerFor`'s own warnings merge into the same set.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/pipeline.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/pipeline.ts restorer/tests/core/pipeline.test.ts
git commit -m "feat(core): ordered deterministic pipeline with warning collection"
```

---

## Part B — Corrections

### Task 11: Illumination flattening

**Files:**
- Create: `restorer/src/core/tone/shading.ts`, `restorer/src/core/stats.ts`, `restorer/tests/core/shading.test.ts`

**Interfaces:**
- Produces: `flattenIllumination(src: ImageData, strength: number): ImageData` (`strength` 0–1, 0 = identity).
- Also wires the `flatten` op into the pipeline: add its entry to the op table in `src/core/pipeline.ts` and one test asserting `runPipeline` changes a pixel for a non-neutral `flatten`. An op module the pipeline never calls passes its own tests and does nothing.
- Also produces `src/core/stats.ts`: `percentile(data: ImageData, p: number): number`, `meanLuma(data: ImageData): number`, `stdLuma(data: ImageData): number`. The estimator needs all three, and **Task 13 imports `percentile` from here** — it does not define a second one.

- [ ] **Step 1: Write the failing tests**

Each `it` computes its own fixtures — separate `it` blocks do not share scope, so a value declared in the first test is a `ReferenceError` in the second.

```ts
it('removes a smooth lighting gradient', () => {
  const lit = applyGradient(baseDocument(), 1.0, 0.45);   // bright top-left -> dark bottom-right
  const out = flattenIllumination(lit, 1);
  // Paper pixels only: ink is *supposed* to keep its own variance, and a
  // whole-image std/mean on a document with text never falls below ~0.2.
  expect(paperUnevenness(out)).toBeLessThan(0.03);
});
it('keeps mean brightness within 2%', () => {
  const lit = applyGradient(baseDocument(), 1.0, 0.45);
  const out = flattenIllumination(lit, 1);
  // Against the *lit* image, not the unlit base: flattening redistributes the
  // existing exposure, it does not re-expose the photo to paper white.
  expect(Math.abs(meanLuma(out) - meanLuma(lit)) / meanLuma(lit)).toBeLessThan(0.02);
});
it('is the identity at strength 0', () => {
  const lit = applyGradient(baseDocument(), 1.0, 0.45);
  expect(flattenIllumination(lit, 0).data).toEqual(lit.data);
});
it('does not invert dark ink', () => {
  const out = flattenIllumination(applyGradient(baseDocument(), 1.0, 0.45), 1);
  expect(minLuma(out)).toBeLessThan(60);   // text still dark
});
it('pins the stats oracle it is graded against', () => {
  const flat = new ImageData(16, 16);       // every pixel (0,0,0,255)
  for (let i = 3; i < flat.data.length; i += 4) flat.data[i] = 255;
  expect(stdLuma(flat)).toBe(0);
  const ramp = new ImageData(256, 1);
  for (let x = 0; x < 256; x++) {
    ramp.data[x * 4] = ramp.data[x * 4 + 1] = ramp.data[x * 4 + 2] = x;
    ramp.data[x * 4 + 3] = 255;
  }
  expect(percentile(ramp, 0)).toBe(0);
  expect(percentile(ramp, 1)).toBe(255);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/shading.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Estimate `B` by downscaling to a 64-px long edge, taking a grey-scale max-filter over a 15×15 window (paper is brighter than ink, so it must be a max/closing, not a blur), then upscaling bilinearly and blurring at σ ≈ 1/16 of the long edge. Divide per channel: `out = clamp(in * target / max(B, 8))`. `target` is the **mean of the estimated paper field `B`**, not the image's 90th percentile: scaling to the brightest paper would re-expose a gradient image to its own highlight and push the mean up by far more than 2 %, while the field mean preserves the paper's average brightness by construction. Blend with the original by `strength` at the end so the slider is monotonic; clamp `strength` to 0–1 and return a copy unchanged at 0.

`applyGradient(img, top, bottom)` multiplies each pixel by `top + (bottom - top) * ((x / w) + (y / h)) / 2` — `1.0, 0.45` is bright top-left to dark bottom-right. `baseDocument()` is 400×300 with paper luma ≈ 230 ± 3 (deterministic) and ~12 % of pixels as dark strokes at luma ≈ 35; without those numbers the gradient assertions are not reproducible. `paperUnevenness` is std/mean of luma over pixels at or above the image's 75th-percentile luma — the paper-only metric that the flatness assertion needs.

`applyGradient`, `baseDocument()`, `paperUnevenness`, `luma` and the rest are appended to `tests/helpers.ts` per R10 — `baseDocument()` returns a synthetic document image (pale paper, a few dark text-like strokes), not a fixture file, so each task gets a real image without another binary in the repo. `stdLuma` is appended there too, even though `src/core/stats.ts` exports its own: the test helper is an **independent oracle**, and a flatten test that graded `flattenIllumination` with the production `percentile` would hide a bug in `percentile` itself.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/shading.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/tone/shading.ts restorer/src/core/stats.ts restorer/src/core/pipeline.ts restorer/tests/core/shading.test.ts restorer/tests/helpers.ts
git commit -m "feat(core): illumination flattening for even document lighting"
```

---

### Task 12: White balance

**Files:**
- Create: `restorer/src/core/colour/whitebalance.ts`, `restorer/tests/core/whitebalance.test.ts`

**Interfaces:**
- Produces: `autoWhiteBalance(src: ImageData): ImageData`, `whiteBalanceFromPoint(src: ImageData, p: Pt): ImageData`, `whiteBalancePreset(src: ImageData, preset: LightSource): ImageData`, and `WB_PRESET_GAINS: Record<LightSource, readonly [number, number, number]>`. **`presets.ts` belongs to Task 18** — this task must not import it, and must not create it; the gain triples live here and Task 18 consumes them.
- **Also produce `neutralisePaper(src: ImageData, strength: number): ImageData`** for the `paper` op. No other task owns it: `PaperOp` is in `types.ts`, in the pipeline's fixed order, and without this the pipeline accepts it and silently does nothing. It measures the paper white per channel (the 90th percentile of each channel, so ink cannot drag it) and scales each channel to neutral, blended by `strength`. It needs `percentile` from Task 11's `stats.ts`.
- **Also wire both ops into the pipeline with one reachability assertion each** — add the `whiteBalance` and `paper` entries to the op table in `src/core/pipeline.ts`, and in the test file assert that a non-neutral op changes at least one pixel through `runPipeline` (`whiteBalance: {on: true, mode: 'auto'}`, `paper: {on: true, strength: 1}`), each on a fixture that test builds itself. An op module the pipeline never calls passes its own tests and does nothing.

- [ ] **Step 1: Write the failing tests**

```ts
it('neutralises a known cast within 2%', () => {
  const cast = multiplyChannels(base, [1.20, 1.00, 0.82]);
  const gains = measureChannelMeans(autoWhiteBalance(cast));
  expect(spread(gains)).toBeLessThan(0.02);
});
it('is near-identity on an already neutral image', () => {
  expect(meanDelta(base, autoWhiteBalance(base))).toBeLessThan(1.5);
});
it('makes the tapped pixel neutral', () => {
  const out = whiteBalanceFromPoint(cast, {x: 300, y: 200});
  expect(channelSpreadAt(out, {x:300,y:200})).toBeLessThan(3);
});
it('never clips a channel', () => {
  expect(maxChannel(autoWhiteBalance(cast))).toBeLessThanOrEqual(255);
});
it('neutralises cast paper without touching ink', () => {
  const castPaper = multiplyChannels(baseDocument(), [1.15, 1.00, 0.85]);
  const out = neutralisePaper(castPaper, 1);
  expect(channelSpreadOfPaper(out)).toBeLessThan(0.02);   // paper channel means within 2%
  expect(minLuma(out)).toBeLessThan(60);                  // ink stays ink
});
it('is the identity at paper strength 0', () => {
  const castPaper = multiplyChannels(baseDocument(), [1.15, 1.00, 0.85]);
  expect(neutralisePaper(castPaper, 0).data).toEqual(castPaper.data);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/whitebalance.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Shades-of-grey with Minkowski norm `p = 6` over pixels from the middle of each channel's histogram (skip the darkest and brightest 10%, so ink and specular glare do not steer it). Derive per-channel gains normalised to green, scale so no channel clips. `whiteBalanceFromPoint` averages an 11×11 patch and takes the reciprocal gains. Presets read their fixed gain triples from `WB_PRESET_GAINS`, defined in this module.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/whitebalance.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/colour/whitebalance.ts restorer/tests/core/whitebalance.test.ts
git commit -m "feat(core): shades-of-grey white balance, point picker, light presets"
```

---

### Task 13: Tone

**Files:**
- Create: `restorer/src/core/tone/curves.ts`, `restorer/src/core/tone/tone.ts`, `restorer/tests/core/tone.test.ts`

**Interfaces:**
- Produces: `buildLut(t: ToneParams): Uint8Array` (256 entries), `ToneParams { black:number; white:number; exposure:number; highlights:number; shadows:number }` — the same five fields as `ToneOp` in `types.ts`, so a `ToneOp` passes straight in — `applyTone(src: ImageData, t: ToneParams): ImageData`. `percentile` is **imported from `src/core/stats.ts`** (Task 11), not redefined here.
- Also wires the `tone` op into the pipeline: add its entry to the op table in `src/core/pipeline.ts` and one test asserting `runPipeline` changes a pixel for a warmed or darkened tone.

- [ ] **Step 1: Write the failing tests**

```ts
it('maps black and white points exactly', () => {
  const lut = buildLut({ black: 20, white: 240, exposure: 0, highlights: 0, shadows: 0 });
  expect(lut[20]).toBe(0); expect(lut[240]).toBe(255);
  expect(buildLut(neutralTone())).toEqual(Uint8Array.from({ length: 256 }, (_, i) => i));
});
it('compresses clipped highlights instead of clipping harder', () => {
  const blown = blownHighlights();
  expect(countAt255(blown)).toBeGreaterThan(1000);   // the fixture really is clipped
  const out = applyTone(blown, { ...neutralTone(), highlights: 1 });
  // Ceiling is LINEAR 0.98, which gamma-encodes to code ~253, not the 250 a
  // code-space reading would give. Pin the range so a 250 ceiling fails.
  expect(countAt255(out)).toBe(0);
  expect(maxLuma(out)).toBeGreaterThanOrEqual(252);
  expect(maxLuma(out)).toBeLessThanOrEqual(254);
});
it('lifts shadows without moving the white point', () => {
  // Split in two, because a dark fixture's max sits inside the shadow zone and
  // is *meant* to move; only a lit fixture can show the white point is untouched.
  const dark = multiplyChannels(baseDocument(), [0.4, 0.4, 0.4]);
  const lifted = applyTone(dark, { ...neutralTone(), shadows: 1 });
  expect(meanLuma(lifted)).toBeGreaterThan(meanLuma(dark));
  expect(maxLuma(lifted)).toBeGreaterThanOrEqual(maxLuma(dark) - 1);  // no inversion

  const lit = baseDocument();                    // max luma ~230, linear ~0.80
  const shadowed = applyTone(lit, { ...neutralTone(), shadows: 1 });
  expect(Math.abs(maxLuma(shadowed) - maxLuma(lit))).toBeLessThanOrEqual(1);
});
it('is monotonic: no brightness inversions', () => {
  const lut = buildLut({ black: 12, white: 233, exposure: 0.3, highlights: 0.7, shadows: -0.4 });
  for (let i = 1; i < 256; i++) expect(lut[i]).toBeGreaterThanOrEqual(lut[i - 1]);
});
it('never writes a non-finite LUT and survives inverted points', () => {
  const base = baseDocument();
  const nan = applyTone(base, { black: NaN, white: NaN, exposure: NaN, highlights: NaN, shadows: NaN });
  expect(nan.data).toEqual(base.data);
  expect(nan.data).not.toBe(base.data);          // copy, not alias
  const inverted = buildLut({ black: 200, white: 100, exposure: 0, highlights: 0, shadows: 0 });
  expect(Math.min(...inverted)).toBeGreaterThanOrEqual(0);
  expect(Math.max(...inverted)).toBeLessThanOrEqual(255);
  for (let i = 1; i < 256; i++) expect(inverted[i]).toBeGreaterThanOrEqual(inverted[i - 1]);
});
it('is skipped by runPipeline at the default tone, and applied otherwise', () => {
  const base = baseDocument();
  const input = (ops: OpList): PipelineInput => ({
    data: base, warp: null, outW: base.width, outH: base.height, ops,
  });
  expect(runPipeline(input([opDefaults.tone])).data.data).toEqual(base.data);
  const warmed = runPipeline(input([{ ...opDefaults.tone, exposure: 0.3 }])).data;
  expect(warmed.data).not.toEqual(base.data);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/tone.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Build a 256-entry LUT in luma-linearised (gamma 2.2) space: black/white point remap, exposure as a multiply, highlight rolloff as a soft-knee `smoothstep` compression above 0.75 with a **ceiling of 0.98** (so clipped regions regain texture instead of staying at 255), shadows as a `pow` lift below 0.35. Enforce monotonicity by a cumulative `max` pass. Apply the LUT to each channel through the same table so hue is preserved.

In the clamped domain the construction is already monotone (each stage is non-decreasing and rounding preserves that), so the cumulative-max pass is a **no-op invariant enforcer**, not the thing that makes the curve monotone. Keep it as defence for future stages, and pin the property with a test over a parameter grid (`black ∈ {0,20,120,254}`, `white ∈ {130,240,255}`, `exposure ∈ {−2,0,2}`, `highlights ∈ {0,0.5,1}`, `shadows ∈ {−1,0,1}`) that asserts monotonicity for all 324 LUTs and that at least 100 are non-identity. The test must carry the failing parameter set in its assertion message.

Guards, because these values come straight from UI sliders:
- Any non-finite parameter (`black`, `white`, `exposure`, `highlights`, `shadows`) is replaced by its neutral value (`0`, `255`, `0`, `0`, `0`) **before** any arithmetic — `Math.min/Math.max` propagate `NaN`, which reaches `Uint8ClampedArray` as 0 (R54).
- `white` is forced to `max(white, black + 1)` so an inverted or degenerate pair cannot divide by zero or fold the curve.
- If the resulting table is exactly the identity, `applyTone` returns `new ImageData(new Uint8ClampedArray(src.data), src.width, src.height)` — byte-identical, not an alias.
- Clamp every LUT entry to 0–255 integers and force alpha 255 in the output.
- Cost is one 256-entry LUT build plus one linear pass over the pixels; never allocate a per-pixel buffer.

The fixtures are pinned so the assertions are reproducible: `neutralTone()` is the five-field identity (`black 0, white 255, exposure 0, highlights 0, shadows 0`), equal to `opDefaults.tone`; `blownHighlights()` is 400×300, a midtone ramp with ~20 % of pixels at luma 255 (assert its 255 count exceeds 1000 before use); the dark fixture is `multiplyChannels(baseDocument(), [0.4, 0.4, 0.4])`. `neutralTone`, `blownHighlights` and `maxLuma` append to `tests/helpers.ts` (`maxLuma` does not exist yet — only `minLuma`, `meanLuma`, `stdLuma` do), and each `it` builds its own fixtures.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/tone.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/tone restorer/src/core/pipeline.ts restorer/tests/core/tone.test.ts restorer/tests/helpers.ts
git commit -m "feat(core): monotonic tone LUT with highlight rolloff and shadow lift"
```

---

### Task 14: Detail — denoise and sharpen

**Files:**
- Create: `restorer/src/core/detail/denoise.ts`, `restorer/src/core/detail/sharpen.ts`, `restorer/tests/core/detail.test.ts`

**Interfaces:**
- Produces: `bilateralDenoise(src: ImageData, strength: number): ImageData`, `unsharpSharpen(src: ImageData, amount: number): ImageData`.
- Also wires the `detail` op into the pipeline: add its entry to the op table in `src/core/pipeline.ts` applying denoise then sharpen, and one test asserting `runPipeline` changes a pixel for a non-neutral `detail` — with both fields non-zero, so the order and both halves are exercised.

Every `it` builds its own fixtures: `noisyGrey(w, h, amplitude)` (deterministic ±`amplitude` luma around 128, alpha 255), `colourEdge()`, `hueStep()`, and `base = baseDocument()` for the identity tests. `edgeContrast`, `noisyGrey`, `colourEdge` and `hueStep` append to `tests/helpers.ts`; `variance`, `minLuma` and `baseDocument` already exist (from Tasks 3 and 11) — reuse them, never redefine.

- [ ] **Step 1: Write the failing tests**

```ts
it('reduces noise variance on a flat field', () => {
  const noisyFlat = noisyGrey(400, 300, 25);   // deterministic +-25 luma around 128
  expect(variance(bilateralDenoise(noisyFlat, 1))).toBeLessThan(variance(noisyFlat) * 0.6);
});
it('is the identity at 0, and sharpening raises edge contrast', () => {
  const textImage = baseDocument();
  expect(bilateralDenoise(textImage, 0).data).toEqual(textImage.data);
  const sharpened = unsharpSharpen(textImage, 1);
  expect(sharpened.data).not.toBe(textImage.data);       // copy, not alias
  expect(edgeContrast(sharpened)).toBeGreaterThan(edgeContrast(textImage));
});
it('does not amplify flat-area grain', () => {
  // amplitude 3 sits below the amount-1 gate (8 luma); a per-pixel unsharp
  // would still multiply iid noise variance by ~(1+amount)^2 and fail this.
  const noisyFlat = noisyGrey(400, 300, 3);
  expect(variance(unsharpSharpen(noisyFlat, 1))).toBeLessThan(variance(noisyFlat) * 1.15);
});
it('smooths noise on both sides of an edge without destroying the edge', () => {
  // The defining property of a bilateral filter: a plain Gaussian passes every
  // other denoise test in this file (it reduces variance and is the identity at 0).
  const twoTone = noisyTwoTone();                 // left luma 60, right 200, +-20 noise
  const out = bilateralDenoise(twoTone, 1);
  expect(maxStep(out)).toBeGreaterThanOrEqual(0.85 * maxStep(twoTone));   // edge survives
  expect(varianceOfHalves(out)).toBeLessThan(varianceOfHalves(twoTone) * 0.6);
});
it('keeps colour: denoising a saturated split does not grey the image', () => {
  // Writing the filtered luma into R, G and B equally passes every grey-fixture
  // test above, so this one uses a fixture where the channels disagree.
  const out = bilateralDenoise(colourEdge(), 1);
  expect(redMinusBlue(out, 'left')).toBeGreaterThanOrEqual(150);   // original 180
  expect(blueMinusRed(out, 'right')).toBeGreaterThanOrEqual(150);
});
it('adds the same luma delta to every channel (no colour fringes)', () => {
  const colour = hueStep();                       // warm (210,150,30) | cool (30,20,170)
  const out = unsharpSharpen(colour, 0.4);        // below clipping
  let maxDelta = 0;
  for (let i = 0; i < out.data.length; i += 4) {
    const dr = out.data[i] - colour.data[i];
    const dg = out.data[i + 1] - colour.data[i + 1];
    const db = out.data[i + 2] - colour.data[i + 2];
    maxDelta = Math.max(maxDelta, Math.abs(dr));
    expect(Math.abs(dg - dr)).toBeLessThanOrEqual(1);
    expect(Math.abs(db - dr)).toBeLessThanOrEqual(1);
  }
  // Anti-vacuity: a zero delta satisfies the equal-delta assertions trivially.
  expect(maxDelta).toBeGreaterThan(2);
});
it('treats non-finite parameters as the identity', () => {
  const base = baseDocument();
  expect(bilateralDenoise(base, NaN).data).toEqual(base.data);
  expect(unsharpSharpen(base, NaN).data).toEqual(base.data);
});
it('changes a pixel through runPipeline when both detail fields are non-zero', () => {
  const noisy = noisyTwoTone();
  const input = (ops: OpList): PipelineInput => ({
    data: noisy, warp: null, outW: noisy.width, outH: noisy.height, ops,
  });
  const onlyDenoise = runPipeline(input([{ ...opDefaults.detail, denoise: 1, sharpen: 0 }])).data;
  const onlySharpen = runPipeline(input([{ ...opDefaults.detail, denoise: 0, sharpen: 1 }])).data;
  const both = runPipeline(input([{ ...opDefaults.detail, denoise: 1, sharpen: 1 }])).data;
  expect(onlyDenoise.data).not.toEqual(noisy.data);       // denoise half is reachable
  expect(onlySharpen.data).not.toEqual(noisy.data);       // sharpen half is reachable
  expect(both.data).toEqual(unsharpSharpen(bilateralDenoise(noisy, 1), 1).data);  // in this order
  // The reverse order must genuinely differ, or the ordering assertion is a tautology.
  expect(bilateralDenoise(unsharpSharpen(noisy, 1), 1).data).not.toEqual(both.data);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/detail.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Bilateral filter on a separable approximate kernel (σs = 2 px, σr = 12 + 28·strength), applied to luma with the chroma planes smoothed in parallel. Sharpen: unsharp mask computed on luma only, with the difference gated by a threshold (8 + 20·(1−amount)) so flat areas are untouched, then added back to all channels equally so no colour fringes appear. The added delta is lerped by `amount`, so `amount: 0` is the identity.

Pinned fixtures and helpers:
- `noisyGrey(w, h, amp)` is deterministic: luma `128 + round(amp · (((x·7 + y·13) % 31) − 15) / 15)`, clamped to 0–255, alpha 255. No RNG.
- `noisyTwoTone()` is 400×120: left 200 columns luma 60, right 200 columns luma 200, each with ±20 deterministic noise from the same formula, alpha 255. `maxStep(image)` is the largest `|luma(x+1,y) − luma(x,y)|`; `varianceOfHalves` is the mean of the two halves' interior variances (exclude 8 px either side of the seam so the noise estimate is not contaminated by the transition). The 140-luma step is far above `σr = 40`, so a bilateral rejects the cross-edge neighbours; a 1-2-1 Gaussian splits the step into fractions and drops `maxStep` by more than half, which is why the 0.85 bound discriminates.
- `redMinusBlue(img, 'left'|'right')` and `blueMinusRed` take the mean over the interior of that half.
- `variance(image)` already exists in `tests/helpers.ts` (it accepts an `ImageData`) — reuse it, do not redefine.
- `edgeContrast(image)` is the 95th percentile of `|luma(x+1,y) − luma(x,y)|` over all pixels — a single overshooting pixel cannot carry the assertion. **If this percentile is degenerate on `baseDocument()`** (0 on both sides because fewer than 5 % of adjacent steps are nonzero), do not swap in a mean, which noise inflates — say so in the report with the measured value and use a fixture with enough edge content for p95 to land inside the edge population.
- `colourEdge()` is 200×100: left half saturated red `(220,40,40)`, right half saturated blue `(40,40,220)`. Its luma step is only 25.3, and a 3×3 box blur divides that by 3, so `max|high|` on this fixture is **8.42** — below the `amount = 0.4` gate of 20. It is therefore useless for the fringe test (every delta is 0 and the assertion is a copy-equals-itself tautology); `colourEdge` is only for the denoise colour test.
- `hueStep()` is 200×100: left half warm `(210,150,30)` (luma 154.1), right half cool `(30,20,170)` (luma 33.0). The luma step is 121.1, so `high` at the seam is **40.4** against the same gate of 20, giving a delta of **8.15** added to all three channels with no clipping in any channel. Per-channel sharpening would instead produce `+24 / +17.3 / −18.7`, so the equal-delta assertion fails immediately — measure this rather than assuming it.
- Cost: luma-only **separable** bilateral (1-2-1 range-weighted, σs = 2) plus a 3×3 box on chroma, ≤ ~30 taps/pixel, so a 12 MP export stays inside the 6 s budget. Add a perf smoke test: time `bilateralDenoise` on 4000×3000 flat grey and assert `< 4500` ms; report the measured number.
- **Memory is part of the budget.** Seven `Float32Array(w·h)` planes live at once is 336 MB of scratch at 12 MP and ~450 MB at the 16 MP guard, before the two `ImageData` buffers. Take the 3×3 chroma mean **inside the reconstruction loop** from `Cb`/`Cr` directly instead of allocating `CbOut`/`CrOut`; each neighbourhood is summed once either way, so this costs nothing and drops two n-sized arrays. State the peak allocation count in the report.
- Non-finite `strength`/`amount` is the identity copy (R54), and both are clamped to 0–1. The `if (s <= 0)` test after `clamp01` is unreachable — do not write it.
- **Every new assertion must name the wrong implementation it rejects.** The variance test rejects an identity, the grain test rejects an ungated unsharp, the edge test rejects a plain blur, the colour test rejects a luma-written-to-RGB implementation, and the fringe test rejects per-channel sharpening. If a proposed assertion accepts the wrong implementation too, it is decoration (R66).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/detail.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/detail restorer/src/core/pipeline.ts restorer/tests/core/detail.test.ts restorer/tests/helpers.ts
git commit -m "feat(core): bilateral denoise and thresholded luma unsharp mask"
```

---

### Task 15: Clean scan (Sauvola)

**Files:**
- Create: `restorer/src/core/scan.ts`, `restorer/tests/core/scan.test.ts`

**Interfaces:**
- Produces: `cleanScan(src: ImageData, strength: number): ImageData`.
- Also wires the `scan` op into the pipeline: add its entry to the op table in `src/core/pipeline.ts` and one test asserting `runPipeline` changes a pixel for a non-neutral `scan`.

- [ ] **Step 1: Write the failing tests**

```ts
it('pushes paper to near-white and ink to near-black', () => {
  const out = cleanScan(fadedReceipt(), 1);
  // `percentile` takes p in 0-1 (Task 11 unified production and helper).
  expect(percentile(sampleOf(out, 'paper'), 0.2)).toBeGreaterThan(235);
  // The ink gate is 24, not 40, and that number is the point: "near-black" means
  // saturated, not merely dark. On this fixture the ink percentile over a radius
  // sweep is 224.0 at r=8, 105.0 at r=10, 34.0 at r=12, 5.0 at r=14 and 0.0 from
  // r=16 up. r=12 passes a <40 gate by 6 luma while sitting mid-slope, where a
  // one-luma threshold shift becomes ten (see the scale test); r>=13 sits on the
  // saturating plateau and cannot be moved by the local-statistics rounding the
  // next test measures. A gate of 24 pins the implementation to that plateau.
  expect(percentile(sampleOf(out, 'ink'), 0.8)).toBeLessThan(24);
});
it('separates bright ink from dark paper under uneven light', () => {
  // Paper ramps 229 -> 128 down the page, ink = paper - 80. Then
  // max(ink luma) = 143 > min(paper luma) = 138, so NO single threshold can
  // blacken the bright ink and whiten the dark paper at once: a global
  // threshold or a global contrast stretch cannot pass this, a local one must.
  const g = unevenReceipt();
  const out = cleanScan(g, 1);
  expect(percentile(sampleOf(out, 'brightInk'), 0.8)).toBeLessThan(40);      // input ~142
  expect(percentile(sampleOf(out, 'darkPaper'), 0.2)).toBeGreaterThan(235);  // input ~138
  expect(percentile(sampleOf(out, 'brightPaper'), 0.2)).toBeGreaterThan(235);
  expect(percentile(sampleOf(out, 'darkInk'), 0.8)).toBeLessThan(40);
});
it('does the same job at preview scale and at export scale', () => {
  // Preview is <=1600 px on the long edge, export is the full frame. A window
  // measured in pixels would cover 2.5x less content at export and hollow out
  // glyphs the preview showed as solid, so the window must be a PHYSICAL size:
  // radius = clamp(round(min(w,h)/20), 8, 160).
  const small = fadedReceipt();
  const ref = cleanScan(small, 1);
  const down = downsample2x(cleanScan(scale2x(small), 1));   // 800x600 -> 400x300
  // Three levels, so an inverted stroke cannot pass by landing in the same bin
  // as a mid-grey one: 0 = ink, 1 = intermediate, 2 = paper.
  const level = (v: number) => (v < 64 ? 0 : v > 192 ? 2 : 1);
  const seen = [0, 0, 0];
  let maxDiff = 0;
  let disagree = 0;
  for (let p = 0; p < ref.width * ref.height; p++) {
    const i = p * 4;
    seen[level(ref.data[i])]++;
    maxDiff = Math.max(maxDiff, Math.abs(down.data[i] - ref.data[i]));
    if (level(down.data[i]) !== level(ref.data[i])) disagree++;
  }
  // Doubling the image doubles a physical window, so the output is the same
  // picture - but NOT bit-identical, and no correct implementation can make it
  // so: a (2r+1)-sample window is not closed under 2x replication. At r=15 the
  // 2x window holds 61 rows, i.e. 30.5 original rows instead of 31, so the local
  // statistics move by a rounding step. Measured on this fixture at r=15:
  // maxDiff 1, 10.9 % of bytes off by one, 0 misclassified. At r=12 the stroke
  // centre sits mid-smoothstep instead, and the same perturbation costs 10 luma
  // on 15.2 % of bytes. So assert saturation and classification, not bytes.
  expect(maxDiff).toBeLessThanOrEqual(2);
  expect(disagree).toBe(0);
  // Anti-vacuity for both assertions above: paper and ink must both be well
  // represented or a blank image passes them trivially. Measured 19200 / 0 /
  // 100800 at r=15. A window too small for this fixture shows up right here - at
  // r=10 the same fixture yields 10856 intermediate pixels and 56 misclassified.
  expect(seen[0]).toBeGreaterThan(15000);
  expect(seen[1]).toBe(0);
  expect(seen[2]).toBeGreaterThan(95000);
  // Live falsifier, so this test cannot rot into a tolerance for whatever the
  // implementation does. Pin the radius to a constant 12 px at both scales - the
  // pixel-window bug - and the same fixture scores maxDiff 255 with ~13784
  // misclassified pixels (11.5 %), because the 30-px strokes fill the 25-px
  // window, std collapses to 0 and Sauvola reads them as background.
  const bugSmall = naiveSauvola(small, 1, 12);
  const bugDown = downsample2x(naiveSauvola(scale2x(small), 1, 12));
  let bugMax = 0;
  let bugDisagree = 0;
  for (let p = 0; p < bugSmall.width * bugSmall.height; p++) {
    const i = p * 4;
    bugMax = Math.max(bugMax, Math.abs(bugDown.data[i] - bugSmall.data[i]));
    if (level(bugDown.data[i]) !== level(bugSmall.data[i])) bugDisagree++;
  }
  expect(bugMax).toBeGreaterThan(100);
  expect(bugDisagree).toBeGreaterThan(5000);
});
it('matches a brute-force window on a non-square noisy image', () => {
  // The sliding window is the only non-obvious arithmetic in the file, and the
  // two-tone fixture cannot catch an off-by-one: a shifted window still yields
  // 255/0. Compare byte-for-byte against a naive per-pixel window instead.
  const noisy = noisyWindowImage(40, 25);         // deterministic +-20 around 128
  expect(cleanScan(noisy, 1).data).toEqual(naiveSauvola(noisy, 1).data);
});
it('moves paper up and ink down with strength', () => {
  const paper = (s: number) => percentile(sampleOf(cleanScan(fadedReceipt(), s), 'paper'), 0.2);
  const ink = (s: number) => percentile(sampleOf(cleanScan(fadedReceipt(), s), 'ink'), 0.8);
  const grid = [0, 0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 1];
  for (let i = 1; i < grid.length; i++) {
    // The *difference* is not monotone: it dips 80 -> 79 between s=0.03 and 0.04
    // because the soft ramp width also changes with strength. The two halves
    // are monotone to within a level, so assert those and keep a 1-level slack.
    expect(paper(grid[i])).toBeGreaterThanOrEqual(paper(grid[i - 1]) - 1);
    expect(ink(grid[i])).toBeLessThanOrEqual(ink(grid[i - 1]) + 1);
  }
  expect(paper(1) - ink(1)).toBeGreaterThan(paper(0) - ink(0) + 40);   // it must actually do something
});
it('is the identity at strength 0', () => {
  const receipt = fadedReceipt();
  expect(cleanScan(receipt, 0).data).toEqual(receipt.data);
});
it('preserves a coloured stamp at every strength', () => {
  // A solid disc has local std 0, so the luma path calls it background; only the
  // colour guard keeps it. Measured before the guard: 0.487 at s=0.5 but 0.024
  // at s=1 (RGB 255,249,249) - the stamp was erased where users push hardest.
  for (const s of [0.5, 0.75, 0.9, 1]) {
    const out = cleanScan(stampedReceipt(), s);
    expect(saturationAt(out, stampCentre())).toBeGreaterThan(0.2);
  }
});
it('keeps a soft edge antialiased instead of snapping it to bilevel', () => {
  const ramp = rampedEdge();                      // 4-px linear ramp, paper 200 -> ink 120
  const mids = countIntermediate(sampleAcross(cleanScan(ramp, 1), rampMidX()));
  expect(mids).toBeGreaterThanOrEqual(2);         // a hard 255/0 cut gives 0
});
it('clamps the window instead of reading outside a tiny image', () => {
  // The window is derived from the image size and then clamped, so a 10x10 image
  // exercises the same bounds guard (radius floors at 8 > 5).
  const tiny = new ImageData(10, 10);
  expect(cleanScan(tiny, 1).width).toBe(10);
  expect(cleanScan(tiny, 1).height).toBe(10);
});
it('is a no-op through runPipeline when the op is switched off', () => {
  const receipt = fadedReceipt();
  const input = (ops: OpList): PipelineInput => ({
    data: receipt, warp: null, outW: receipt.width, outH: receipt.height, ops,
  });
  // A non-neutral strength with on:false is not "default", so applyOps reaches the
  // entry; the entry itself must be the thing that declines.
  expect(runPipeline(input([{ ...opDefaults.scan, on: false, strength: 1 }])).data.data).toEqual(receipt.data);
  expect(runPipeline(input([{ ...opDefaults.scan, on: true, strength: 1 }])).data.data).not.toEqual(receipt.data);
});
```

Pinned fixtures and helpers (all test-local; `sampleOf` must not classify by brightness):
- `fadedReceipt()` — 400×300, paper luma ≈ 200, ink ≈ 120, alpha 255, a few text-like stroke rows so both regions exist.
- `stampedReceipt()` — `fadedReceipt()` plus a saturated red disc of radius 24 at `stampCentre()`.
- `unevenReceipt()` — 400×300, paper ramps per row from **229 at the first ink row to 128 at the last**, ink = paper − 80 (so 142 → 48), same four stroke bands. Sample regions: `brightPaper` `y 50..58`, `brightInk` `y 60..74`, `darkPaper` `y 200..208`, `darkInk` `y 210..224`, all `x 50..350`. Fixture self-checks worth asserting in the test: `max(ink) = 143 > min(paper) = 138`.
- `scale2x(img)` replicates every pixel 2×2 (800×600); `downsample2x(img)` takes the top-left of each 2×2 block. Used for the preview/export equivalence test.
- `noisyWindowImage(w, h)` — deterministic ±20 jitter around 128, **not** square (40×25) so a row/column swap cannot pass.
- `naiveSauvola(img, strength, radius?)` — an **independent** O(w·h·r²) implementation in the test file: same radius formula (when `radius` is omitted), same `k`, same smoothstep, same chroma rules, written from the formula rather than copied from `scan.ts`. This is the oracle for the sliding window. The optional third argument exists so the scale test can run the **pixel-window bug** as a live falsifier at a pinned radius; production never passes it.
- `rampedEdge()` — 200 wide × 40 tall, paper 200 on the left, ink 120 on the right, joined by a **4-px linear ramp**; `rampMidX()` is the ramp's x; `sampleAcross(img, x)` returns the column; `countIntermediate(img)` counts luma in (16, 239).
- **`sampleOf(img, region)` takes fixed geometric regions**, e.g. a map of region name → `Pt[]` defined from the fixture layout (blank areas and known stroke pixels) and returns an `ImageData` containing **those coordinates from `img`**. Selecting pixels *by brightness* on the output would make the "paper > 235" assertion true by construction.
- `saturationAt(img, p)` is **HSV** saturation `(max−min)/max` (0 when `max = 0`) — HSV and HSL differ enough on the red stamp to change the 0.2 threshold.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/scan.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Sauvola threshold at `k = 0.2` on the luma plane, with a window that is a **physical size, not a pixel count**: `radius = clamp(round(min(w, h) / 20), 8, 160)`. This is load-bearing. Preview renders at ≤1600 px on the long edge and export re-runs at up to 12 MP, so a fixed 25-px window covers 2.5× less content at export and hollows out glyphs the preview showed as solid — the preview and the delivered file would disagree. At 400×300 the radius is 15 (a 31-px window); at 4000×3000 it is 150 (a 301-px window).

**Why the denominator is 20 and not 30.** Measured on the 400×300 fixtures, the ink percentile at strength 1 against radius: r=8 → 224.0, r=10 → 105.0, r=12 → 34.0, r=14 → 5.0, r=16 through r=40 → 0.0. A 15-px stroke needs a window wide enough to hold mostly paper around it, or the local mean stays near the ink, `std` stays low, and the threshold lands above the stroke instead of below it. `/30` gives r=10 and the strokes come back at luma 105 — not black, and `separate bright ink from dark paper` fails too (bright ink 73.0 instead of <40). `/25` gives r=12 and lands at 34.0: it passes a `<40` gate by six luma while sitting on the steep part of the curve, which is why the same fixture's scale test was off by 10 luma on 15 % of bytes. `r ≥ 13` is the saturating plateau (34.0 at 12 → 5.0 at 14 → 0.0 at 16), so the denominator must put the radius at 13 or above at the smallest supported preview — `300/20 = 15` sits inside that plateau with two pixels of margin, not on its edge. Do not tune this denominator against a single fixture; if it moves, re-run the sweep and report the seven numbers.

**Why the cap is 160 and not 128.** The physical law has to hold at the size the app actually exports. A 12 MP A4 frame is 4000×3000, so the formula asks for 150; a 128 cap would silently shrink the export window by 15 % relative to the preview and reintroduce the divergence this test exists to prevent. 160 keeps the law intact up to a 3200-px short edge. The cap only costs an O(r²) initial window sum, which is noise next to the per-pixel pass.

Do not binarise: map each pixel's distance from the local threshold through a soft `smoothstep` whose width grows as `strength` falls, so 0 is the identity and 1 is close to a clean bilevel scan with antialiased edges.

**Weight the whole scan effect by `1 − saturation`.** A solid coloured stamp has local `std = 0`, so the luma path classifies it as background and pushes it toward 255. With only the chroma blend, the measured centre at strength 1 was RGB `(255,249,249)`, saturation 0.024 — the stamp is erased exactly where users push hardest. Weighting only the lift is **not** enough either: `lift = strength·w` with the blend left at `1 − 0.85·strength` gives `(132,105,105)`, saturation **0.205**, a hair over the threshold. Weight both, with `w = 1 − saturation`: `lift = strength·w` and `chromaKeep = 1 − 0.85·strength·w`. The stamp then lands at `(230,78,78)`, saturation **0.66**. Paper and neutral ink have saturation 0, so `w = 1` and their behaviour is unchanged. Report the measured saturation at strengths 0.5 / 0.75 / 0.9 / 1.

Guards: non-finite `strength` is the identity copy (R54), `strength` clamps 0–1, the window clamps to the image bounds, the entry returns `src` when `!op.on`, and the source alpha is copied through (one convention: source alpha).

Cost: a sliding column accumulator (two `Float64Array`s, O(w) memory) and one pass, no per-pixel allocation. This replaces the brief's integral image with an equivalent, lower-memory structure — record the deviation in the report rather than reporting "none".

**Known limitation, accepted — do not try to fix it in this task.** A solid *monochrome* mark larger than the window is inverted: a 300-px black block on paper comes out mostly white, because a flat dark region has `std = 0` and Sauvola reads it as background. Distinguishing such a mark from an illumination gradient at the same scale is not possible from local statistics alone, and both a global threshold and a multi-scale guard break the uneven-light test (paper 138 must stay white while ink 143 goes black). `scan` is off by default and the strength slider is the mitigation. Record this in the module's doc comment so the next reader does not "fix" it into a regression, and **re-measure the white fraction of the 80×80 block at the shipped radius rather than copying a number from an older report** — the previous 70.9 % was measured at r=12 and the radius in this task is 15, so the number is stale by construction.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/scan.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/scan.ts restorer/src/core/pipeline.ts restorer/tests/core/scan.test.ts restorer/tests/helpers.ts
git commit -m "feat(core): soft Sauvola clean-scan mode"
```

---

### Task 16: Skin protection, vibrance, clarity, vignette

**Files:**
- Create: `restorer/src/core/colour/skinsafe.ts`, `restorer/src/core/colour/vibrance.ts`, `restorer/src/core/colour/clarity.ts`, `restorer/src/core/colour/vignette.ts`, `restorer/tests/core/skinsafe.test.ts`

**Interfaces:**
- Produces: `applyVibrance(src: ImageData, amount: number): ImageData`, `applyClarity(src: ImageData, amount: number): ImageData`, `fixVignette(src: ImageData, amount: number): ImageData`; `SkinsafePass` applied at the end of the colour stage: `dampSkinShift(original: ImageData, graded: ImageData): ImageData`.
- Also wires `vibrance`, `clarity` and `vignetteFix` into the pipeline, **and adds the skin pass to it**: `runPipeline` snapshots the image as it enters the colour stage, runs the three ops, then calls `dampSkinShift(snapshot, graded)` unconditionally. It is a guarantee, not an option, and it needs no `mode` flag: **warm paper does fall inside the skin box** (a `(240,232,210)` sheet gives Cb ≈ 106, Cr ≈ 136, and Cb 77–127 / Cr 133–173 contains it), but the snapshot is taken after every corrective stage, so the pass can only bound creative over-saturation — which is the right behaviour for paper and skin alike. One test asserts `runPipeline` changes a pixel for each of the three ops; the inertness test in Step 1 is what proves the unconditional pass does not tint a document.
- **The split must not silently reorder anything.** The implementation partitions `ORDER` at `clarity` and calls `applyOps` twice; a partition that lands anywhere after `whiteBalance` still passes the white-balance test. Add one assertion that a job with `flatten`, `vibrance` and `detail` all non-neutral equals the documented order applied by hand.
- **Cost is part of the contract.** `clarity` is a large-radius unsharp on luma and it runs on every export, making this the heaviest stage so far. Add a perf smoke for `applyClarity` on 4000×3000 with a 4500 ms bound and report the measured number.
- **A radius is a physical size (R70/R72).** `clarity`'s unsharp radius must scale with the image — `radius = clamp(round(min(w, h) / 40), 4, 64)` — not be a constant. Preview renders at ≤1600 px on the long edge and export at up to 12 MP, so a fixed radius would make the preview and the delivered file look different. `fixVignette`'s falloff is fitted from the sampled border and is already scale-free. Add the resolution-independence test in Step 1.

- [ ] **Step 1: Write the failing tests** (the face guarantee, in code)

```ts
it('keeps skin hue inside 6 degrees at maximum grading', () => {
  const portrait = skinPortrait();
  const graded = pushEverythingHard(portrait);   // vibrance 1 + a 30° hostile rotation + hard chroma multiply
  // Anti-vacuity: scaling Cb and Cr by the same factor preserves the hue angle,
  // so the grading must genuinely rotate hue or the bound below asserts nothing.
  expect(maxHueShift(graded, portrait, skinMask(portrait))).toBeGreaterThan(20);
  const out = dampSkinShift(portrait, graded);
  expect(maxHueShift(out, portrait, skinMask(portrait))).toBeLessThan(6.5);  // limit is 6°; leave float room
});
it('clamps a 30-degree hue shift to at most 6.05 degrees, directly', () => {
  // The pipeline assertion above cannot distinguish a 6.4° implementation.
  // Feed the pass a pair whose hue differs by 30° and measure the output.
  const original = skinPortrait();
  const shifted = hueShift(original, skinMask(original), 30);
  const out = dampSkinShift(original, shifted);
  expect(maxHueShift(out, original, skinMask(original))).toBeLessThanOrEqual(6.05);
});
it('never moves a skin pixel spatially', () => {
  const portrait = skinPortrait();
  const out = dampSkinShift(portrait, pushEverythingHard(portrait));
  expect(out.width).toBe(portrait.width);
  expect(out.height).toBe(portrait.height);
  expect(out.data.length).toBe(portrait.data.length);
  expect(alphaChannelsIdentical(out, portrait)).toBe(true);
});
it('leaves non-skin pixels untouched', () => {
  const portrait = skinPortrait();
  const graded = pushEverythingHard(portrait);
  const out = dampSkinShift(portrait, graded);
  expect(pixelAt(out, {x:bgX(), y:bgY()})).toEqual(pixelAt(graded, {x:bgX(), y:bgY()}));
});
it('does not desaturate a genuinely more saturated skin tone to zero', () => {
  const portrait = skinPortrait();
  const out = dampSkinShift(portrait, pushEverythingHard(portrait));
  expect(saturationAt(out, skinCentre())).toBeGreaterThan(0.15);
});
it('keeps the graded lightness on skin', () => {
  const portrait = skinPortrait();
  // Choose the ellipse tone dark enough that a x1.3 lift does NOT clip: with
  // the pinned Cb 105 / Cr 150 and a mid luma (~150) no channel reaches 255,
  // so the bound below tests the pass and not the clamp.
  const brighter = multiplyChannels(portrait, [1.3, 1.3, 1.3]);  // exposure only, hue untouched
  // Anti-vacuity: the graded image must actually be brighter.
  expect(lumaAtPoint(brighter, skinCentre())).toBeGreaterThan(lumaAtPoint(portrait, skinCentre()) * 1.25);
  const out = dampSkinShift(portrait, brighter);
  // The pass bounds hue and saturation. It does NOT revert lightness: an
  // implementation of `lerp(graded, original, p)` passes every hue test and
  // silently discards the user's exposure correction, so pin lightness here.
  expect(lumaAtPoint(out, skinCentre())).toBeGreaterThan(lumaAtPoint(portrait, skinCentre()) * 1.15);
});
it('is inert on a yellowed document, which is inside the skin range', () => {
  // Warm paper (240,232,210) gives Cb ~ 105.9 and Cr ~ 135.9: squarely inside
  // the Cb 77-127 / Cr 133-173 box, with the same Cb as skinPortrait(). The
  // "documents have no skin pixels" premise is FALSE for aged paper, so this
  // test must use a warm doc, not the neutral baseDocument().
  const doc = yellowedDocument();
  const gradedDoc = applyVibrance(doc, 1);
  // The pass must leave the neutral ink alone (probability 0) ...
  expect(pixelAt(dampSkinShift(doc, gradedDoc), INK_POINT)).toEqual(pixelAt(gradedDoc, INK_POINT));
  // ... and must not push warm paper further than the documented skin budget.
  const before = Math.abs(chromaHue(doc, PAPER_POINT));
  const after = Math.abs(chromaHue(dampSkinShift(doc, gradedDoc), PAPER_POINT));
  expect(after).toBeLessThanOrEqual(before + 6.05);
});
it('separates vibrance from a plain saturation multiply', () => {
  // Vibrance is defined by weighting by (1 - saturation): an already-saturated
  // patch must gain less than an equally bright washed-out patch. A plain
  // saturation multiply passes every other test in this file.
  const { lowSat, highSat } = lumaMatchedPatches();
  const lowGain = saturationAt(applyVibrance(lowSat, 1), CENTRE) - saturationAt(lowSat, CENTRE);
  const highGain = saturationAt(applyVibrance(highSat, 1), CENTRE) - saturationAt(highSat, CENTRE);
  expect(lowGain).toBeGreaterThan(0.05);
  expect(lowGain).toBeGreaterThan(highGain * 1.5);
});
it('flattens a vignette without touching the centre', () => {
  const v = vignettedGrey();                        // corner ~0.6x centre luma
  const ratio = (img: ImageData) => lumaAtPoint(img, CORNER) / lumaAtPoint(img, CENTRE);
  // Anti-vacuity: the fixture must really be vignetted.
  expect(ratio(v)).toBeLessThan(0.7);
  const out = fixVignette(v, 1);
  expect(ratio(out)).toBeGreaterThan(ratio(v) + 0.15);
  expect(Math.abs(lumaAtPoint(out, CENTRE) - lumaAtPoint(v, CENTRE))).toBeLessThan(lumaAtPoint(v, CENTRE) * 0.05);
});
it('raises local contrast but leaves a flat field flat', () => {
  const board = lowContrastBoard();                 // 400x200, 120 | 136, luma step 16
  const flat = uniformGrey(160);
  expect(maxStep(applyClarity(board, 1))).toBeGreaterThan(maxStep(board) * 1.1);
  // Clarity is a local-contrast operator, not a contrast stretch: a constant
  // field has no detail to enhance and must pass through unchanged.
  const flatOut = applyClarity(flat, 1);
  for (let i = 0; i < flatOut.data.length; i += 4) expect(Math.abs(flatOut.data[i] - 160)).toBeLessThanOrEqual(1);
});
it('clarity is resolution independent', () => {
  // radius = clamp(round(min(w,h)/40), 4, 64): at 400x200 that is 5, at 800x400 it is 10.
  const small = lowContrastBoard();
  const ref = applyClarity(small, 1);
  const down = downsample2x(applyClarity(scale2x(small), 1));
  let differing = 0;
  let maxDiff = 0;
  for (let i = 0; i < ref.data.length; i++) {
    const d = Math.abs(down.data[i] - ref.data[i]);
    if (d !== 0) { differing++; maxDiff = Math.max(maxDiff, d); }
  }
  // An unsharp amplifies 8-bit rounding, so allow 2 levels and 1 % of bytes;
  // a fixed pixel radius changes the halo width and differs far beyond that.
  expect(maxDiff).toBeLessThanOrEqual(2);
  expect(differing / ref.data.length).toBeLessThan(0.01);
  // R73: an odd-sized window is NOT closed under 2x replication, so a scale test
  // may not demand bit-identity. A (2r+1)-sample window at 2x holds 4r+1 samples,
  // i.e. 2r+0.5 original ones, so the local statistics move by a rounding step
  // and the two bounds above must be justified by a measurement, not assumed.
  // Report maxDiff and the differing fraction from this test in the task report,
  // and if either bound has to move, measure the pinned-radius version of the
  // same fixture (radius fixed at 5 px at both scales) and set the bound between
  // the correct and the broken measurement - never relax it to make it pass.
});
it('does not clamp the hue white balance just corrected', () => {
  // The snapshot must be taken before `clarity`, not before `whiteBalance`:
  // otherwise the skin pass undoes a warm-indoor correction and the portrait
  // comes back orange — the exact opposite of the app's job.
  const portrait = skinPortrait();
  const cast = multiplyChannels(portrait, [1.2, 1.0, 0.8]);   // warm cast
  const input = (ops: OpList): PipelineInput => ({
    data: cast, warp: null, outW: cast.width, outH: cast.height, ops,
  });
  const wbOnly = runPipeline(input([{ ...opDefaults.whiteBalance, on: true, mode: 'auto' }])).data;
  const full = runPipeline(input([
    { ...opDefaults.whiteBalance, on: true, mode: 'auto' },
    { ...opDefaults.vibrance, amount: 1 },
  ])).data;
  const hCast = chromaHue(cast, skinCentre());
  const hWb = chromaHue(wbOnly, skinCentre());
  const hOut = chromaHue(full, skinCentre());
  // Anti-vacuity: white balance must actually move the hue, or there is nothing to preserve.
  // (An absolute bound like `|after| < |before|/2` is not calibrated for this fixture:
  //  skin is warm by nature, so the residual after a correct WB is not near zero.)
  expect(Math.abs(hWb - hCast)).toBeGreaterThan(6);
  // Measure against the WB-only reference, not against the cast. With the snapshot in
  // the right place the creative stages may move skin hue only inside the 6° budget;
  // with the snapshot before WB they would pull the output back toward the cast.
  expect(Math.abs(hOut - hWb)).toBeLessThan(Math.abs(hCast - hWb) * 0.25);
  expect(Math.abs(hOut - hWb)).toBeLessThanOrEqual(6.05);
});
```

Fixtures and helpers, pinned:
- `skinPortrait()` — 200×200, a skin-tone ellipse (Cb ≈ 105, Cr ≈ 150, luma ≈ 150 so a ×1.3 lift does not clip) on a neutral background; alpha 255.
- `skinMask(img)` — the ellipse's **geometric** mask (fixed coordinates), not a colour classification of the output.
- `skinCentre()` and `bgX()`/`bgY()` — fixed coordinates inside the ellipse and outside it.
- `pushEverythingHard(src)` — `applyVibrance(src, 1)`, then `hueShift(…, skinMask, 30)`, then a hard chroma multiply (×1.6 on Cb/Cr). There is no saturation op in the contract, so this helper *is* the "max grading" the guarantee is against. **The 30° rotation is load-bearing:** scaling `Cb` and `Cr` by the same factor is hue-preserving, so vibrance plus a chroma multiply alone produces a ~0° shift and the 6.5° bound would pass against a no-op. Test 1 asserts the graded image really shifted by more than 20° before measuring the clamp.
- `maxHueShift(a, b, mask)` — max absolute hue difference over mask pixels, in degrees; `hueShift(src, mask, deg)` rotates hue by `deg` on mask pixels; `chromaHue(img, p)` returns a signed hue deviation from neutral.
- Op fixtures, each with fixed coordinates, all built per test:
  - `yellowedDocument()` — 400×300, warm paper `(240,232,210)` with ±3 jitter and dark neutral ink `(35,35,35)`; `PAPER_POINT` and `INK_POINT` name a paper pixel and an ink pixel.
  - `lumaMatchedPatches()` — two 64×64 images at the same luma, one at saturation ≈ 0.1 and one at ≈ 0.8, with `CENTRE` a pixel inside both.
  - `vignettedGrey()` — 200×200 flat grey multiplied by a radial falloff reaching 0.6× at `CORNER`.
  - `lowContrastBoard()` — 400×200 checkerboard alternating luma 120 / 136; `uniformGrey(v)` is a flat field. The size matters: at 400×200 the clarity radius is 5, so `scale2x` doubles it to exactly 10 and the resolution test is meaningful.
  - `scale2x` / `downsample2x` — reuse them from `tests/helpers.ts` if Task 15 put them there; otherwise add the two 6-line helpers locally (nearest-neighbour 2×2 replication and the inverse).
  - `lumaAtPoint(img, p)` — luma of one pixel, reusing the production luma weights; `maxStep` already exists in `tests/helpers.ts`.
- Every `it` builds its own `out` — the earlier draft referenced a variable from another `it`, which does not exist in test scope.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/skinsafe.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

`sandwich`: compute a skin probability from YCbCr ranges (Cb 77–127, Cr 133–173) with a soft falloff, then per pixel output `lerp(graded, chromaPreservingMix(original, graded), skinProbability)`, where the mix keeps the graded lightness but limits hue and saturation change to at most 6° and ±25%. **`runPipeline` calls `dampSkinShift` unconditionally at the end of the colour stage** — it is a guarantee, not an option, and it needs no `mode` flag: warm paper falls inside the skin box (Cb ≈ 106, Cr ≈ 136), but the snapshot is taken after every corrective stage, so the pass bounds only creative over-saturation — correct for paper and skin alike.

**Where the snapshot is taken matters.** Corrective ops (`rotate`, `flatten`, `paper`, `whiteBalance`, `tone`, `scan`) must reach skin normally — they fix the photograph. The snapshot is taken **immediately before `clarity`**, and `dampSkinShift(snapshot, graded)` bounds only the creative ops (`clarity`, `vibrance`, `vignetteFix`, `detail`). Implement by partitioning the fixed op order at `clarity` and calling `applyOps` twice; because `ORDER` is fixed, partitioning cannot reorder anything.

Vibrance weights saturation by `1 − saturation`; clarity is a large-radius unsharp on luma only; vignette correction divides by a radial falloff fitted to the sampled border brightness. All three clamp `amount` to 0–1 and treat non-finite as identity copies (R54). **Preserve the source alpha** (`od[i+3] = d[i+3]`, as `scan.ts` does) rather than forcing 255: Tasks 13 and 14 force 255, which is a deferred minor for the final review, and the correct rule is one convention — the source alpha — not two. Documents are opaque so nothing changes today, but `dampSkinShift` must preserve alpha because `alphaChannelsIdentical` is asserted in test 3.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/skinsafe.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/colour restorer/src/core/pipeline.ts restorer/tests/core/skinsafe.test.ts restorer/tests/helpers.ts
git commit -m "feat(core): skin-safe grading, vibrance, clarity, vignette correction"
```

---

### Task 17: Output geometry — presets and the 5% snap

**Files:**
- Create: `restorer/src/core/geometry/aspect.ts`, `restorer/tests/core/aspect.test.ts`

**Interfaces:**
- Produces: `PAPER_MM: Record<'a4'|'a5'|'id1', {w:number;h:number}>`, `resolveOutputSize(preset: AspectPreset, pinAspect: number, opts: {snap: boolean; dpi: number; receiptMaxMm: number}): {width:number; height:number; widthMm:number; heightMm:number; letterbox:boolean; distortion:number; scaled:boolean}` — millimetres in the return value so Task 28 never re-derives them.
- `distortion` is **`Math.abs(finalAspect / pinAspect − 1)`**, where `finalAspect` is the aspect actually delivered: 0 after a full snap, up to 0.05 after a capped snap. State the formula in the code; a constant `0` implementation must fail the 20 % letterbox test.
- A `DocJob` exists before any pin is placed, so `pinAspect` can be `0`, negative, or `NaN`. Ruling: a non-finite or non-positive `pinAspect` is replaced by **1** and the call reports `letterbox: true`; `width`/`height` are always finite integers ≥ 1. Task 20's preview calls this on a fresh job.
- `auto` uses `opts.dpi` to derive millimetres (pixels are a fixed 3000-px long edge; `widthMm = width / dpi * 25.4`). It must never hardcode 300 — Task 28 exports at a caller-chosen DPI.

- [ ] **Step 1: Write the failing tests**

```ts
it('auto keeps the pins aspect exactly', () => {
  const r = resolveOutputSize('auto', 1.4142, {snap:true, dpi:300, receiptMaxMm:508});
  expect(r.distortion).toBe(0); expect(r.letterbox).toBe(false);
});
it('auto derives millimetres from the requested dpi, not a hardcoded 300', () => {
  const r300 = resolveOutputSize('auto', 1.5, {snap:true, dpi:300, receiptMaxMm:508});
  const r150 = resolveOutputSize('auto', 1.5, {snap:true, dpi:150, receiptMaxMm:508});
  expect(r150.width).toBe(r300.width);                              // pixels do not depend on dpi
  expect(r150.heightMm).toBeCloseTo(r300.heightMm * 2, 6);          // but the page does
  expect(mmOf(r150.height, 150)).toBeCloseTo(r150.heightMm, 6);
});
it('survives a job with no pins', () => {
  for (const aspect of [0, -1, NaN, Infinity]) {
    const r = resolveOutputSize('auto', aspect, {snap:true, dpi:300, receiptMaxMm:508});
    expect(Number.isFinite(r.width)).toBe(true);
    expect(Number.isFinite(r.height)).toBe(true);
    expect(r.width).toBeGreaterThanOrEqual(1);
    expect(r.height).toBeGreaterThanOrEqual(1);
    expect(Number.isFinite(r.distortion)).toBe(true);
    expect(r.letterbox).toBe(true);
  }
});
it('caps the correction at 5% and reports the distortion actually applied', () => {
  const r = resolveOutputSize('a4', a4ratio()*1.20, {snap:true, dpi:300, receiptMaxMm:508});
  expect(r.distortion).toBeCloseTo(0.05, 3);                        // not 0, not 0.20
});
it('snaps a 3% error to A4', () => {
  const r = resolveOutputSize('a4', a4ratio()*1.03, {snap:true, dpi:300, receiptMaxMm:508});
  expect(r.distortion).toBeLessThanOrEqual(0.05); expect(r.letterbox).toBe(false);
  expect(r.width / r.height).toBeCloseTo(a4ratio(), 3);
});
it('letterboxes rather than stretching a 20% error', () => {
  const r = resolveOutputSize('a4', a4ratio()*1.20, {snap:true, dpi:300, receiptMaxMm:508});
  expect(r.distortion).toBeLessThanOrEqual(0.05); expect(r.letterbox).toBe(true);
});
it('never snaps when the toggle is off', () => {
  const r = resolveOutputSize('a4', a4ratio()*1.03, {snap:false, dpi:300, receiptMaxMm:508});
  expect(r.letterbox).toBe(true);
  // With snapping off nothing is corrected, so the delivered aspect is the pin aspect.
  expect(r.distortion).toBe(0);
});
it('caps a long receipt at 508 mm and reports scaling', () => {
  const r = resolveOutputSize('receipt', 0.12, {snap:true, dpi:300, receiptMaxMm:508});
  expect(mmOf(r.height, 300)).toBeLessThanOrEqual(508); expect(r.scaled).toBe(true);
  // Both sides scale by the same factor: an implementation that squashes one axis passes the height check.
  expect(r.widthMm / r.heightMm).toBeCloseTo(0.12, 6);
  expect(r.widthMm).toBeCloseTo(80 * (508 / (80 / 0.12)), 1);
});
```

Pin `a4ratio()` in the test file as `210 / 297`; `mmOf(px, dpi) = px / dpi * 25.4`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/aspect.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Pixel size = `mm / 25.4 * dpi`. Correction factor **`clamp(target / pinAspect, 0.95, 1.05)`** — the cap is additive-symmetric (R75: a multiplicative 1/1.05 floor caps downward distortion at 0.04762, failing the binding toBeCloseTo(0.05,3) test; additive-symmetric gives exactly 0.05 both ways and satisfies the spec 5%-per-axis cap), because `min(1.05, …)` would only limit corrections that *increase* aspect while letting a 20 % error through as a 16.7 % stretch. Apply it once, never iterated. If the residual error exceeds 5 %, keep the 5 % correction, fit inside the page, and set `letterbox: true`. `auto` returns the pin aspect at a 3000-px long edge, with millimetres derived from `opts.dpi`, `distortion: 0`.

`distortion` is computed from the **delivered** aspect after the cap, so a 20 % pin error reports `0.05`, not `0.20` and not `0` — that is the difference between describing the correction and hiding it. When `pinAspect` was substituted (non-finite or ≤ 0), compute distortion against the substituted value.

**Receipts need a size, and the aspect alone does not give one.** A receipt is nominally **80 mm wide**, with `height = 80 / pinAspect`; when that height exceeds `receiptMaxMm`, both sides scale by `receiptMaxMm / height` and `scaled` is set. For the test's `pinAspect = 0.12` that is 80 × 667 mm → 61 × 508 mm, `scaled: true`. `PAPER_MM` holds only a4/a5/id1 — there is no receipt entry, and this rule is why.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/aspect.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/geometry/aspect.ts restorer/tests/core/aspect.test.ts
git commit -m "feat(core): aspect presets with 5% snap cap and letterbox fallback"
```

---

### Task 18: Presets

**Files:**
- Create: `restorer/src/core/presets.ts`, `restorer/tests/core/presets.test.ts`

**Interfaces:**
- Produces: `PRESETS: Record<'receipt'|'invoice'|'idCard'|'product', {labelKey: string; aspect: AspectPreset; ops: OpList}>`, `applyPreset(job: DocJob, preset: keyof typeof PRESETS): DocJob`.

- [ ] **Step 1: Write the failing test**

```ts
it('every preset round-trips through JSON unchanged', () => {
  for (const p of Object.values(PRESETS)) {
    expect(JSON.parse(JSON.stringify(p))).toEqual(p);
    // `toEqual` ignores undefined-valued keys, so it cannot catch a preset that
    // serialises to a hole. Compare the serialised text instead.
    for (const op of p.ops) {
      expect(Object.values(op).every(v => v !== undefined)).toBe(true);
    }
  }
});
it('the receipt preset turns on flatten and clean scan', () => {
  const ops = PRESETS.receipt.ops;
  expect(ops.find(o => o.op === 'flatten')).toMatchObject({ on: true });
  expect(ops.find(o => o.op === 'scan')).toMatchObject({ on: true });
});
it('the id card preset never enables clean scan, which destroys photos on cards', () => {
  expect(PRESETS.idCard.ops.find(o => o.op === 'scan')).toMatchObject({ on: false });
});
it('every preset carries all ten op kinds exactly once', () => {
  for (const p of Object.values(PRESETS)) {
    const kinds = p.ops.map(o => o.op).sort();
    expect(kinds).toEqual(Object.keys(opDefaults).sort());
  }
});
it('applying a preset keeps the user’s pins', () => {
  const job: DocJob = { ...baseJob, warp: { kind: 'corners', quad: q }, aspect: 'auto' };
  const next = applyPreset(job, 'receipt');
  expect(next.warp).toBe(job.warp);        // a preset must never discard placed pins
  expect(next.ops).toEqual(PRESETS.receipt.ops);
  expect(next.aspect).toBe(PRESETS.receipt.aspect);
});
it('applying a preset hands out fresh op objects, not the module’s own', () => {
  const job: DocJob = { ...baseJob, warp: null, aspect: 'auto' };
  const next = applyPreset(job, 'receipt');
  expect(next.ops).not.toBe(PRESETS.receipt.ops);
  // This line only proves the ARRAY is fresh; replacing a slot passes against a
  // shallow array copy whose op objects are still shared. The nested `point`
  // mutation below is the assertion that actually catches op-level aliasing.
  next.ops[0] = { op: 'rotate', angle: 45 };
  expect(PRESETS.receipt.ops[0].op).not.toBe('rotate');
  const wb = next.ops.find(o => o.op === 'whiteBalance') as Extract<Op, {op:'whiteBalance'}>;
  wb.point = { x: 1, y: 1 };
  const presetWb = PRESETS.receipt.ops.find(o => o.op === 'whiteBalance') as Extract<Op, {op:'whiteBalance'}>;
  expect(presetWb.point).toBeNull();               // nested objects cloned too
});
it('sets snapToPaper for paper presets but not for product shots', () => {
  for (const p of ['receipt', 'invoice', 'idCard'] as const) {
    expect(applyPreset({ ...baseJob, warp: null, aspect: 'auto' }, p).snapToPaper).toBe(true);
  }
  expect(applyPreset({ ...baseJob, warp: null, aspect: 'auto' }, 'product').snapToPaper).toBe(false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/core/presets.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Four presets as plain data, each a full `OpList` with `opDefaults` for everything it does not change. `applyPreset` replaces `job.ops` with a **deep copy**, sets `job.aspect`, sets `snapToPaper: preset !== 'product'` (a product shot has no paper edge to snap to), and leaves `warp` alone — pins are the user's work and a preset must not discard them.

The copy is not cosmetic: assigning `PRESETS.receipt.ops` directly shares the array and every op object with the module-level preset, so the first slider drag edits the preset for the whole session and for every later image. Clone each op (`{ ...o }`) and clone `point` when the kind is `whiteBalance`; `structuredClone(preset.ops)` is equally acceptable because the data is JSON-safe. `toEqual` cannot catch aliasing — the dedicated identity test above does.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/core/presets.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/presets.ts restorer/tests/core/presets.test.ts
git commit -m "feat(core): shop presets as serialisable op lists"
```

---

### Task 19: Document detection (the accelerator, not the contract)

**Files:**
- Create: `restorer/src/core/detect/edges.ts`, `restorer/src/core/detect/quad.ts`, `restorer/tests/core/detect.test.ts`

**Interfaces:**
- Produces: `detectQuad(data: ImageData): {quad: Quad; confidence: number} | null`.

- [ ] **Step 1: Write the failing tests**

```ts
// Pinned fixtures: KNOWN is 800×600, quad covering ~50 % of the frame.
// syntheticDoc renders a bright (~225) quad on a dark (~40) background with
// 1-px antialiased edges, so the 3-px tolerance means something.
it('finds a document on a contrasting background within 3 px', () => {
  const r = detectQuad(syntheticDoc({corners: KNOWN}))!;
  expect(r.confidence).toBeGreaterThan(0.6);
  // The quad is normalised clockwise from the corner nearest (0,0), so index
  // order is part of the contract. KNOWN is ordered the same way; at 12° the
  // top-left corner remains nearest the origin, which is why the index mapping
  // survives rotation.
  KNOWN.forEach((p, i) => expectPt(r.quad[i], p, 3));
});
it('returns null rather than guessing on a textureless frame', () => {
  expect(detectQuad(flatGrey(800, 600))).toBeNull();
});
it('returns null when the document covers the entire frame', () => {
  expect(detectQuad(fullFrameDocument)).toBeNull();   // ~100 % coverage, above the 95 % ceiling
});
it('returns null on degenerate frames instead of throwing', () => {
  expect(detectQuad(new ImageData(1, 1))).toBeNull();
  expect(detectQuad(new ImageData(0, 0))).toBeNull();
  expect(detectQuad(new ImageData(800, 0))).toBeNull();
});
it('is unaffected by modest rotation', () => {
  const rotated: Quad = KNOWN.map(p => rotateAbout(p, centreOf(KNOWN), 12)) as Quad;
  const r = detectQuad(syntheticDoc({ corners: rotated }))!;
  rotated.forEach((p, i) => expectPt(r.quad[i], p, 4));   // not merely non-null
});
```

Pin `KNOWN = [(120,90),(700,110),(680,520),(100,500)]` in the test file (clockwise from the corner nearest the origin). `syntheticDoc`, `flatGrey`, `fullFrameDocument`, `expectPt`, `rotateAbout` and `centreOf` are test-local helpers; `fullFrameDocument` is `syntheticDoc({corners: [[0,0],[800,0],[800,600],[0,600]]})`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/detect.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

`edges.ts`: downscale to a 400-px long edge, luma, 3×3 Gaussian, Sobel magnitude, Otsu threshold, morphological close, connected components with areas. `quad.ts`: take the largest component with 20–95% frame coverage; if none qualifies return `null`; trace its boundary, Douglas–Peucker at 2% of the perimeter, require exactly 4 vertices, reject convexity failures and any interior angle outside 30°–150°, then refine each corner by intersecting least-squares lines fitted to the boundary points within 40 px of it. Confidence = weighted coverage, straightness and angle regularity, clamped to 0–1.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/detect.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/detect
git commit -m "feat(core): OpenCV-free document quad detection with confidence"
```

---

## Part C — Application

### Task 20: The Worker that renders previews and exports

**Files:**
- Create: `restorer/src/worker/pipeline.worker.ts`, `restorer/src/ui/useRenderer.ts`, `restorer/tests/ui/worker.test.ts`
- Modify: `restorer/tests/fixtures/make-fixtures.mjs` (add `twelve-mp.png`)

`vite.config.ts` includes `tests/**/*.test.ts`, so `tests/ui/` is picked up. This test belongs there rather than in `tests/core/`: `renderAsync` is the worker/UI layer, and a core test that imports `src/ui/useRenderer.ts` makes the core/UI split a lie in exactly one place.

**The one large fixture is a PNG, and it is 4000×3000 = exactly 12,000,000 px.** `make-fixtures.mjs`'s JPEG encoder is pure JavaScript — twelve megapixels through it costs minutes, and a real 12 MP JPEG is megabytes in the repo. A flat RGBA PNG deflates to a few KB and takes seconds. It replaces the two large fixtures this plan used to name: the guard is exercised by passing `maxPixels: 2_000_000`, not by shipping a bigger file.

**Interfaces:**
- Produces: `renderAsync(req: {mode:'preview'|'export'; file: File; warp: WarpModel|null; ops: OpList; outW?: number; outH?: number; maxPixels?: number; inline?: boolean}): Promise<{data: ImageData; warnings: Warning[]; width: number; height: number}>`; `samplerFor` returns `{sample, warnings}` per Task 7, and `pipeline.ts` consumes that shape. `inline: true` forces the no-worker path and exists for the fallback test and for hosts without `Worker`.

- [ ] **Step 1: Write the failing tests** (Review Focus 4)

```ts
it('preview never exceeds 1600 px on the long edge', async () => {
  const r = await renderAsync({ mode:'preview', file: await fixture('twelve-mp.png'), warp: null, ops: [] });
  expect(Math.max(r.width, r.height)).toBeLessThanOrEqual(1600);   // source is 4000 px, so only downscaling passes
});
it('export re-decodes the original at full resolution', async () => {
  const r = await renderAsync({ mode:'export', file: await fixture('twelve-mp.png'), warp: null, ops: [] });
  expect(r.width * r.height).toBe(12_000_000);   // under the 16 MP guard, so nothing is shrunk
});
it('applies EXIF orientation once, not twice', async () => {
  const file = await fixture('exif6.jpg');
  const r = await renderAsync({ mode:'export', file, warp: cornersFor(file), ops: [] });
  expect(r.width).toBeLessThan(r.height);
});
it('reports guardedResolution when the original cannot be held', async () => {
  const r = await renderAsync({ mode:'export', file: await fixture('twelve-mp.png'), warp: null, ops: [], maxPixels: 2_000_000 });
  expect(r.width * r.height).toBeLessThanOrEqual(2_000_000);
  expect(r.warnings.map(w => w.code)).toContain('guardedResolution');
});
it('the inline fallback produces the same pixels as the worker path', async () => {
  const file = await fixture('receipt.jpg');
  const viaWorker = await renderAsync({ mode:'preview', file, warp: null, ops: [] });
  const inline = await renderAsync({ mode:'preview', file, warp: null, ops: [], inline: true });
  expect(inline.width).toBe(viaWorker.width);
  expect(inline.height).toBe(viaWorker.height);
  expect(inline.data.data).toEqual(viaWorker.data.data);
});
it('resolves every overlapping call, and each result is a valid preview', async () => {
  const bigDoc = await fixture('twelve-mp.png');
  // Coalescing is the point: requests in the same tick collapse into ONE
  // render, so results[0] and results[2] are the same result. Asserting
  // ordering here would be asserting against the documented behaviour.
  const results = await Promise.all([0.2, 0.6, 1.0].map(v =>
    renderAsync({ mode:'preview', file: bigDoc, warp: null, ops: [exposureAt(v)] })));
  expect(results).toHaveLength(3);
  for (const r of results) expect(Math.max(r.width, r.height)).toBeLessThanOrEqual(1600);
  // Collapsing is the documented behaviour, so assert it, not just that three
  // promises resolved: the newest request wins and all callers get that result.
  expect(results[0].data.data).toEqual(results[2].data.data);
  expect(results[1].data.data).toEqual(results[2].data.data);
});
it('the last request wins across sequential calls', async () => {
  const bigDoc = await fixture('twelve-mp.png');
  const dim = await renderAsync({ mode:'preview', file: bigDoc, warp: null, ops: [exposureAt(-1)] });
  const bright = await renderAsync({ mode:'preview', file: bigDoc, warp: null, ops: [exposureAt(1)] });
  expect(meanLuma(bright.data)).toBeGreaterThan(meanLuma(dim.data));   // tone exposure, not vibrance
});
```

`exposureAt(v)` is `{ op:'tone', ...opDefaults.tone, exposure: v }` — the plan's earlier fixture used `vibrance`, which is an identity on grey (it weights by `1 − saturation`) and cannot order luma. `cornersFor(file)` decodes the fixture and returns a `WarpModel` of kind `'corners'` covering ~90 % of the frame (a `Quad` in pixel coordinates, clockwise) with the empty-warnings shape Task 7 defines.

**The coalescing assertion is the contract, not an observation.** "Returns exactly one result per call — the newest" means three same-tick callers all receive the newest render, so the byte-equality assertion above is correct. If your design instead gives the first caller its own earlier render, that is a spec deviation to report, not a reason to drop the assertion. Also report the two measured `meanLuma` values from the sequential test, so a pass that is really noise stays visible.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/ui/worker.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

The Worker re-ingests from the stored `File` on every call (never trusting a cached bitmap, which is how orientation gets applied twice), runs `runPipeline`, and transfers the `ArrayBuffer` back. `renderAsync` owns the Worker, coalesces requests so a slider drag issues at most one render per frame, and returns exactly one result per call — the newest.

**Worker construction must not be the test's single point of failure.** A module worker created with `new Worker(new URL('../worker/pipeline.worker.ts', import.meta.url), { type: 'module' })` is a bundler feature; if Vitest's environment refuses it, every test in the file fails for an environment reason rather than a code reason. Ruling: `renderAsync` wraps construction in `try/catch` and on failure runs the same `runPipeline` call inline on `await createImageBitmap(file)`, returning the identical shape. The fallback is part of the contract, not a debug path: one test forces it (an injected `workerFactory` that throws, or `{ inline: true }` in the request) and asserts the pixels match the worker path on the same fixture.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/ui/worker.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/worker restorer/src/ui/useRenderer.ts
git commit -m "feat(app): worker-backed preview and full-resolution export"
```

---

### Task 21: App shell

**Files:**
- Create: `restorer/src/ui/App.tsx`, `restorer/src/ui/App.css`, `restorer/tests/e2e/shell.spec.ts`
- Modify: `restorer/src/ui/main.tsx` (it exists from Task 1 and renders a placeholder), `restorer/src/strings/en.ts`, `restorer/tests/fixtures/make-fixtures.mjs`

**This task also unblocks every later e2e spec**, because each one begins by dropping a file:

- `make-fixtures.mjs` gains `receipt.jpg` (480×1600 narrow paper with a few text-like marks) and `blown.jpg` (640×480 with a genuinely clipped white patch). The generator already has everything needed; both are ordinary JPEG encoder calls at modest sizes.
- `tests/e2e/helpers.ts` reads every dropped name from `tests/fixtures/`, so a spec naming a file that was never generated fails at `readFileSync` with an error that has nothing to do with the UI. Tasks 22–30 drop only `receipt.jpg`, `blown.jpg` and `twelve-mp.png` — there are no `a.jpg`/`b.jpg`/`c.jpg`.
- Append the shell's keys to `src/strings/en.ts` rather than creating the file; `strings.appName` is already there.

**Interfaces:**
- Produces: `<App/>` with the four zones from spec §10, rendering `strings.*` only.

- [ ] **Step 1: Write the failing e2e test**

```ts
test('renders the four zones and no string literals', async ({page}) => {
  await page.goto('/');
  await expect(page.getByRole('region', {name: strings.strip})).toBeVisible();
  await expect(page.getByRole('region', {name: strings.canvas})).toBeVisible();
  await expect(page.getByRole('complementary')).toBeVisible();
  await expect(page.getByRole('contentinfo')).toBeVisible();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run e2e -- shell.spec.ts`
Expected: FAIL — nothing renders.

- [ ] **Step 3: Implement**

A CSS grid: `220px 1fr 300px` with a footer row; a media query under 720 px turns the right panel into a bottom sheet and hides the strip behind a toggle. Landmark roles exactly as the test asserts. No logic yet — empty zones.

**Also render the `dropzone` test hook now.** `tests/e2e/helpers.ts:53` throws without `[data-testid="dropzone"]`, and every spec from Task 22 onward starts with a drop — so if Task 22 adds it, Task 22 silently edits this task's file and its commit grows a responsibility it never declared. The hook goes on the element that spans the window: Task 27 requires a drag anywhere in the app to be accepted, so the drop target is the app root, not a small panel.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run e2e -- shell.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/ui
git commit -m "feat(ui): four-zone shell with responsive bottom sheet"
```

---

### Task 22: Canvas viewport — pan, zoom, fit

**Files:**
- Create: `restorer/src/ui/Canvas.tsx`, `restorer/src/ui/useViewport.ts`, `restorer/tests/e2e/viewport.spec.ts`
- Modify: `restorer/src/ui/App.tsx` (mount Canvas in the canvas section; drop first file -> preview bitmap), `restorer/tests/e2e/helpers.ts` (append `readTransform`, `roundTripPixel`)

**Interfaces:**
- Produces: `useViewport(): {scale:number; tx:number; ty:number; toScreen(p:Pt):Pt; toImage(p:Pt):Pt; fit(w:number,h:number):void}`, so the pin layer and the canvas share one coordinate transform.

- [ ] **Step 1: Write the failing e2e test**

```ts
test('fits on load, zooms with wheel, and pans', async ({page}) => {
  await dropImage(page, 'receipt.jpg');
  const before = await readScale(page);
  await page.mouse.wheel(0, -240);
  expect(await readScale(page)).toBeGreaterThan(before);
  const box = await readTransform(page);
  await pan(page, 80, 40);
  expect(await readTransform(page)).not.toEqual(box);
});
test('round-trips a screen point back to the same image point', async ({page}) => {
  // within half a pixel: the transform travels through string attributes, so
  // exact float equality across that boundary is a coin flip that teaches nothing
  const back = await roundTripPixel(page, 300, 200);
  expect(Math.abs(back[0] - 300)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(back[1] - 200)).toBeLessThanOrEqual(0.5);
});
```

`readTransform` and `roundTripPixel` do not exist yet — append both to `tests/e2e/helpers.ts`, which is their single home. The viewport writes `data-scale`, `data-tx` and `data-ty` with six decimals so a test can recompose the transform; `tests/e2e/helpers.ts` is Node-side and may import `node:fs`, unlike `tests/helpers.ts`, which is browser-only.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run e2e -- viewport.spec.ts`
Expected: FAIL — no canvas.

- [ ] **Step 3: Implement**

Wheel zooms about the cursor; pointer drag pans with `setPointerCapture`; two-pointer gesture pinches; double-tap fits. Scale clamps to `[0.1, 8]`. Render the preview `ImageBitmap` with `drawImage` under a CSS transform, so panning and zooming never re-run the pipeline. **App wiring (controller amendment, R76):** `App` mounts `<Canvas>` inside the canvas section and owns the shared `useViewport()` instance passed to it (PinLayer consumes the same instance from Task 23); the root drop handler decodes the first dropped file via core `ingest()` into the preview `ImageBitmap` state (multi-file session handling is Task 27) and closes the previous bitmap. `Canvas` renders the `[data-testid="viewport"]` element (with `data-scale`/`data-tx`/`data-ty` at six decimals) even when no bitmap is loaded yet, at identity transform. `useViewport` may additionally return a `ref` for the viewport element (additive to the briefed shape) so `fit` can know the container size via ResizeObserver.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run e2e -- viewport.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/ui/Canvas.tsx restorer/src/ui/useViewport.ts restorer/src/ui/App.tsx restorer/tests/e2e/helpers.ts restorer/tests/e2e/viewport.spec.ts
git commit -m "feat(ui): pan/zoom viewport with shared coordinate transform"
```

---

### Task 23: Corner pins

**Files:**
- Create: `restorer/src/ui/PinLayer.tsx`, `restorer/src/ui/PinLayer.css`, `restorer/tests/e2e/pins.spec.ts`
- Modify: `restorer/src/ui/App.tsx` (warp state, initialised to the full-frame corners quad when a bitmap lands; mounts PinLayer), `restorer/src/ui/Canvas.tsx` (accept `children` rendered inside the viewport wrapper), `restorer/src/strings/en.ts` (pin labels, `autoDetect`, `warnLowConfidence`), `restorer/tests/e2e/helpers.ts` (append `dragPin`, `warpKind`)

**Interfaces:**
- Consumes: `useViewport`. Produces: `onWarpChange(w: WarpModel)`; pins are focusable `<button role="slider">` elements labelled `strings.pinTopLeft` etc.

- [ ] **Step 1: Write the failing e2e tests**

```ts
test('dragging a corner updates the document edges', async ({page}) => {
  await dropImage(page, 'receipt.jpg');
  const before = await pinPos(page, 'top-left');   // pins start on the image corners, not the origin
  await dragPin(page, 'top-left', 40, 30);
  expect(await warpKind(page)).toBe('corners');
  const after = await pinPos(page, 'top-left');
  expect(Math.abs(after[0] - before[0] - 40)).toBeLessThanOrEqual(1);
  expect(Math.abs(after[1] - before[1] - 30)).toBeLessThanOrEqual(1);
});
test('keyboard nudges a focused pin by 1 px, 10 with Shift', async ({page}) => {
  await dropImage(page, 'receipt.jpg');
  const start = await pinPos(page, 'top-left');
  await page.getByRole('slider', {name: strings.pinTopLeft}).focus();
  await page.keyboard.press('ArrowRight');
  const nudged = await pinPos(page, 'top-left');
  expect(nudged[0] - start[0]).toBeCloseTo(1, 5);
  expect(nudged[1] - start[1]).toBeCloseTo(0, 5);
  await page.keyboard.press('Shift+ArrowDown');
  const nudged10 = await pinPos(page, 'top-left');
  expect(nudged10[1] - start[1]).toBeCloseTo(10, 5);
});
test('auto-detect fills the pins, and a low-confidence result says so', async ({page}) => {
  await dropImage(page, 'receipt.jpg');
  await page.getByRole('button', {name: strings.autoDetect}).click();
  await expect(page.getByRole('status')).toContainText(strings.warnLowConfidence);
});
test('pin hit targets are at least 44 px while drawn at 12', async ({page}) => {
  await dropImage(page, 'receipt.jpg');
  const box = await page.getByRole('slider', {name: strings.pinTopLeft}).boundingBox();
  expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44);
});
```

Every test drops its own image: a pin cannot be focused or measured before one exists, and one test's page is not another's session. The drag and keyboard assertions compare the **delta**, not an absolute position — a pin starts on a detected image corner, so `[40,30]` would only be right if the receipt had been photographed at the origin.

`pinPos` already exists in `tests/e2e/helpers.ts`; `dragPin` and `warpKind` are appended here.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm run e2e -- pins.spec.ts`
Expected: FAIL — no pins.

- [ ] **Step 3: Implement**

Four pins drawn 12 px, each inside a 44 px transparent hit area, positioned through `toScreen`. Pointer drag converts to image space through `toImage`. `aria-valuenow`/`aria-valuetext` report the pin's position so a screen reader can place it. Detection fills pins only on click, never automatically. **App wiring (controller amendment, R77):** `App` owns `warp: WarpModel | null` state — set to the full-frame corners quad `[(0,0),(w,0),(w,h),(0,h)]` when a bitmap is accepted — and passes `{bitmap, warp, onWarpChange, viewport}` to `PinLayer`, mounted as `Canvas` children inside the viewport wrapper (Canvas gains a `children` prop rendered after the canvas element; the PinLayer root is `position:absolute; inset:0; pointer-events:none` with interactive descendants `pointer-events:auto`, and pin pointer handlers `stopPropagation` so canvas pan does not also start). PinLayer root carries `data-warp-kind={warp?.kind ?? 'none'}` — the `warpKind` helper reads it. Pin coordinates clamp to the image bounds `[0,w]×[0,h]`. `aria-valuemin=0`, `aria-valuemax={image width}`, `aria-valuenow={x}`, `aria-valuetext` reports both coordinates. Arrow keys nudge the focused pin 1 px (10 with Shift), Left/Right = x, Up/Down = y. Auto-detect lives in PinLayer: a `strings.autoDetect` button runs `detectQuad(toImageData(bitmap))` on click; a result at confidence ≥ 0.6 (named `LOW_CONFIDENCE_THRESHOLD`) fills the pins silently, below 0.6 fills them and sets `role="status"` text to `strings.warnLowConfidence`, and `null` leaves pins unchanged with the same status text. The status element always renders (empty when no warning). `dragPin(page, corner, dx, dy)` in helpers takes **image-pixel** deltas and converts to screen pixels via `readScale` before moving the mouse — the brief's delta assertions are in image space.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm run e2e -- pins.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/ui/PinLayer.tsx restorer/src/ui/PinLayer.css restorer/src/ui/App.tsx restorer/src/ui/Canvas.tsx restorer/src/strings/en.ts restorer/tests/e2e/helpers.ts restorer/tests/e2e/pins.spec.ts
git commit -m "feat(ui): draggable, keyboard-accessible corner pins"
```

---

### Task 24: Curved edge handles

**Files:**
- Modify: `restorer/src/ui/PinLayer.tsx`, `restorer/src/ui/PinLayer.css` (mode radios, edge handles), `restorer/src/core/geometry/coons.ts` (add `setEdgeControl`), `restorer/src/strings/en.ts` (`warpCorners`/`warpCurved`/`warpGrid`, edge labels), `restorer/tests/e2e/helpers.ts` (append `dragHandle`, `edgeBow`, `edgeEndpoint`), `restorer/tests/core/coons.test.ts` (`setEdgeControl` unit test)
- Create: `restorer/tests/e2e/curved.spec.ts`

**Interfaces:**
- Produces: `draftCurved(edges: CurvedEdges): WarpModel`, `setEdgeControl(e: CurvedEdges, edge: 'top'|'right'|'bottom'|'left', p: Pt): CurvedEdges`.

**Also create `restorer/tests/core/coons.test.ts` additions** (Modify that file, do not create a second): `setEdgeControl` is pure geometry added to `src/core/`, and left untested it would be verified only through the UI. One unit test: it changes the named edge's control point and leaves all four endpoints byte-identical — the invariant R41 exists to keep, because `CurvedEdges` stores each corner twice.

- [ ] **Step 1: Write the failing e2e test**

`edgeBow` returns the **curve's** displacement at the edge midpoint, in image pixels, not the control point's — the control point sits at twice the cursor offset because a quadratic Bézier passes through the midpoint of its control triangle. Image y grows downward, so dragging the top edge up bows it negative.

```ts
test('dragging an edge midpoint bows that edge and leaves the corners fixed', async ({page}) => {
  await dropImage(page, 'receipt.jpg');
  await page.getByRole('radio', {name: strings.warpCurved}).check();
  const before = await pinPos(page, 'top-left');
  await dragHandle(page, 'top', 0, -60);
  expect(await edgeBow(page, 'top')).toBeLessThan(-20);   // curve moved up; control moved twice as far
  expect(await pinPos(page, 'top-left')).toEqual(before);
});
test('dragging a corner moves both adjacent edges together, leaving no gap', async ({page}) => {
  await dropImage(page, 'receipt.jpg');
  await page.getByRole('radio', {name: strings.warpCurved}).check();
  await dragPin(page, 'top-left', 25, 15);
  // CurvedEdges stores each corner twice — top[0] and left[2]. Dragging only one
  // opens a hole at the corner: the patch then misses a point the user can see.
  const p = await pinPos(page, 'top-left');
  expect(await edgeEndpoint(page, 'top', 'start')).toEqual(p);
  expect(await edgeEndpoint(page, 'left', 'end')).toEqual(p);
});
test('a bowed edge survives switching to grid and back', async ({page}) => {
  await dropImage(page, 'receipt.jpg');
  await page.getByRole('radio', {name: strings.warpCurved}).check();
  await dragHandle(page, 'top', 0, -60);
  await page.getByRole('radio', {name: strings.warpGrid}).check();
  await page.getByRole('radio', {name: strings.warpCurved}).check();
  expect(await edgeBow(page, 'top')).toBeLessThan(-20);
});
```

`dragHandle`, `edgeBow` and `edgeEndpoint` are appended to `tests/e2e/helpers.ts`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run e2e -- curved.spec.ts`
Expected: FAIL — no radio group.

- [ ] **Step 3: Implement**

Show four mid-edge handles when the curved model is active. Dragging one moves the Bézier control point (which sits at twice the offset from the chord, so the curve passes through the cursor). Switching models converts store-side and keeps the underlying pins, so no mode change destroys work. **Wiring (controller amendment, R78):** PinLayer renders a three-radio group (`strings.warpCorners`/`warpCurved`/`warpGrid`, `checked` from `warp.kind`, disabled with no bitmap) and owns mode switching with a per-kind preserved-model store (deep copies), cleared whenever `bitmap` changes (with the Task 23 status reset). Leaving a kind syncs the shared corners into every preserved model — curved endpoints and grid corner nodes follow the current corners, while curved control points and grid interior nodes are kept — so a bowed edge survives curved→grid→curved and corner edits propagate across modes; entering a kind restores its preserved model or converts from the current warp (`edgesFromQuad` 3×3 `meshFromQuad` default for grid). In curved mode the four corner pins render from the edge endpoints, and dragging one (pointer or keyboard, clamped to the image as in Task 23) updates **both** adjacent stored endpoints (R41). Mid-edge handles are `role="slider"` buttons `data-testid="edge-<edge>"` positioned at the curve midpoint `0.25·start + 0.5·control + 0.25·end`, carrying `data-x/data-y` (curve midpoint) and `data-start-x/data-start-y/data-end-x/data-end-y` (the stored endpoints, independently readable by `edgeEndpoint`); dragging sets `control = 2·cursorImage − chordMid` via `setEdgeControl` + `draftCurved`. Handle drags/keyboard nudges are deliberately **unclamped** — a control point may leave the frame (the brief's top-edge test bows beyond the image edge). `setEdgeControl` returns a fresh `CurvedEdges` (all points copied, only the named control replaced). Helpers: `dragHandle` mirrors `dragPin` (image-pixel deltas via `readScale`); `edgeBow` = curve midpoint minus chord midpoint (y for top/bottom, x for left/right) from handle + pin attributes; `edgeEndpoint` reads the handle's start/end attributes.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run e2e -- curved.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/ui/PinLayer.tsx restorer/src/ui/PinLayer.css restorer/src/core/geometry/coons.ts restorer/src/strings/en.ts restorer/tests/e2e/helpers.ts restorer/tests/e2e/curved.spec.ts restorer/tests/core/coons.test.ts
git commit -m "feat(ui): curved edge handles and lossless mode switching"
```

---

### Task 25: Grid nodes

**Files:**
- Modify: `restorer/src/ui/PinLayer.tsx`, `restorer/src/ui/PinLayer.css` (grid nodes fade in on hover/focus, density buttons), `restorer/src/strings/en.ts` (`gridDensity`, `gridDensity2|3|4|6|8`, `gridNode`), `restorer/tests/e2e/helpers.ts` (append `dragNode`, `nodeOffsetAt`; rename `nodeImagePos` params to col/row)
- Create: `restorer/tests/e2e/grid.spec.ts`

**Interfaces:**
- Consumes: `meshFromQuad`, `clampMeshNodes`. Produces: density buttons `2|3|4|6|8` shown only in grid mode; mesh nodes as sliders `data-testid="grid-node-<col>-<row>"`.

- [ ] **Step 1: Write the failing e2e test**

```ts
test('interior nodes are hidden until the grid mode is chosen', async ({page}) => {
  await dropImage(page, 'receipt.jpg');
  await expect(page.getByRole('slider', {name: /node/})).toHaveCount(0);
  await page.getByRole('radio', {name: strings.warpGrid}).check();
  await expect(page.getByRole('slider', {name: /node/}).first()).toBeVisible();
});
test('changing density keeps existing deformation', async ({page}) => {
  await dropImage(page, 'receipt.jpg');
  await page.getByRole('radio', {name: strings.warpGrid}).check();
  await dragNode(page, 1, 1, 30, 20);        // grid index, at the default density
  const before = await nodeOffsetAt(page, 0.5, 0.5);   // surface parameter (u,v) — a different space
  await page.getByRole('button', {name: strings.gridDensity6}).click();   // density 6, not 4 — see R79 tolerance correction below
  const after = await nodeOffsetAt(page, 0.5, 0.5);
  // "preserved" means the surface is still displaced where it was, within a
  // node spacing — not merely "not exactly zero", which rounding noise satisfies
  expect(Math.abs(after[0] - before[0])).toBeLessThanOrEqual(2);
  expect(Math.abs(after[1] - before[1])).toBeLessThanOrEqual(2);
});
test('a node cannot be dragged outside the frame', async ({page}) => {
  await dropImage(page, 'receipt.jpg');
  await page.getByRole('radio', {name: strings.warpGrid}).check();
  await dragNode(page, 0, 0, -500, -500);
  const p = await nodeImagePos(page, 0, 0);
  expect(p[0]).toBeGreaterThanOrEqual(0); expect(p[1]).toBeGreaterThanOrEqual(0);
});
```

Every test drops an image and selects Grid first — neither state survives from the previous test. `dragNode` and `nodeImagePos` address nodes by **grid index**; `nodeOffsetAt` samples the surface at a **parameter** `(u,v)`. Two spaces in adjacent lines is how a passing test gets written against the wrong node, so the names say which is which. `nodeOffsetAt` and `dragNode` are appended to `tests/e2e/helpers.ts`.

**Wiring (controller amendment, R79):** In grid mode PinLayer renders one slider button per mesh node (corners included), `data-testid="grid-node-<col>-<row>"` with integer indices, `data-x/data-y` in image pixels at six decimals, `aria-label` = `` `${strings.gridNode} ${col + 1}, ${row + 1}` ``, `aria-valuemin=0`/`valuemax={bitmap.width}`/`valuenow={Math.round(x)}`/`valuetext` with both coordinates, positioned via `viewport.toScreen`. Dragging a node (pointer capture, `stopPropagation`) replaces it in a fresh mesh and dispatches `clampMeshNodes(mesh, {w: bitmap.width, h: bitmap.height})`; arrow keys nudge 1 px (10 with Shift) through the same clamp path. Density buttons render only in grid mode in a `role="group"` labelled `strings.gridDensity`, `aria-pressed` on the current density; choosing `n` resamples by evaluating the current `meshSampler` at the new node parameters `(col/(n-1), row/(n-1))`, then `clampMeshNodes`. Node fade-in is CSS-only (`.pin-btn--grid` opacity 0, opacity 1 on `:hover`/`:focus-visible`/`:active`); the density group sits below the mode radios and the status element moves below it. `nodeOffsetAt(page, u, v)` in helpers imports `meshSampler` from core, rebuilds the `MeshSpec` from the DOM nodes' parsed indices and `data-x/data-y` (throwing on gaps/duplicates), samples it at `(u, v)`, and returns the sample minus the bilinear interpolation of the four corner nodes — the surface's displacement from undistorted. `dragNode(page, col, row, dx, dy)` mirrors `dragPin` (image-pixel deltas via `readScale`). Default density stays 3×3 (R78), so node `(1, 1)` is the centre node the density test drags. **Tolerance correction (measured):** the original density-4 target at ≤2 px is mathematically incompatible with the Step 3 resample — a 3×3 centre displaced (30, 20), resampled to 4×4 and Catmull-Rom-sampled at (0.5, 0.5), drifts (−4.79, −3.19) px (computed by replicating `meshSampler`). Density 6 drifts (−1.07, −0.71) px, inside the unchanged ≤2 px assertion, while a reset-to-flat implementation drifts (30, 20) and still fails. The test therefore clicks `gridDensity6`; the implementer measures and reports the actual before/after offsets.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm run e2e -- grid.spec.ts`
Expected: FAIL — no nodes.

- [ ] **Step 3: Implement**

Nodes fade in on hover and stay while dragging. Density change resamples the existing surface by evaluating the old sampler at the new node positions, so deformation is preserved rather than reset. Node drags and resamples pass through `clampMeshNodes` (frame + no-fold sweep), and the density buttons / node slider semantics / `nodeOffsetAt` DOM reconstruction follow R79 above.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm run e2e -- grid.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/ui/PinLayer.tsx restorer/src/ui/PinLayer.css restorer/src/strings/en.ts restorer/tests/e2e/helpers.ts restorer/tests/e2e/grid.spec.ts
git commit -m "feat(ui): freeform grid nodes with density-preserving resample"
```

---

### Task 26: Adjustment panel

**Files:**
- Create: `restorer/src/ui/AdjustPanel.tsx`, `restorer/src/ui/Slider.tsx`, `restorer/src/ui/Slider.css`, `restorer/src/ui/AdjustPanel.css`, `restorer/src/ui/undo.ts`, `restorer/tests/ui/undo.test.ts`, `restorer/tests/e2e/adjust.spec.ts`
- Modify: `restorer/src/ui/App.tsx` (mode/ops state, document defaults on image load, mount AdjustPanel in the panel region), `restorer/src/strings/en.ts` (mode + slider labels, `reset`), `restorer/tests/e2e/helpers.ts` (append `pressEnd`)

**Interfaces:**
- Produces: `onOpsChange(ops: OpList)`; one slider per op parameter, each bound to `opDefaults` for Reset. **Undo lives here**, because this task is the first to create history: `src/ui/undo.ts` exports `pushHistory(id: string, ops: OpList): void` and `undoHistory(id: string): OpList | null`, keyed by job id so undo is per image, plus an additive `clearHistory(id: string): void`.

- [ ] **Step 1: Write the failing e2e test**

```ts
test('the flatten slider is on for documents and off for photos', async ({page}) => {
  await dropImage(page, 'receipt.jpg');
  expect(await sliderValue(page, strings.flatten)).toBeGreaterThan(0);
  await page.getByRole('radio', {name: strings.modePhoto}).check();
  expect(await sliderValue(page, strings.flatten)).toBe(0);
});
test('reset restores every op to its default', async ({page}) => {
  await setSlider(page, strings.sharpen, 1);
  await page.getByRole('button', {name: strings.reset}).click();
  expect(await sliderValue(page, strings.sharpen)).toBe(0);
});
test('a slider never leaves the valid range', async ({page}) => {
  await pressEnd(page, strings.sharpen);
  expect(await sliderValue(page, strings.sharpen)).toBe(1);
});
test('undo returns to the previous op list', async ({page}) => {
  await setSlider(page, strings.sharpen, 0.8);
  await page.keyboard.press('Control+z');
  expect(await sliderValue(page, strings.sharpen)).toBe(0);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm run e2e -- adjust.spec.ts`
Expected: FAIL — no panel.

- [ ] **Step 3: Implement**

`Slider` is a labelled range input with numeric readout, arrow/Home/End keyboard support, and `aria-valuetext` carrying the formatted number. Changing a slider pushes an undo entry (coalesced within 400 ms so a drag is one entry). Applying a preset writes one undo entry.

**The flatten slider edits `strength`, not `on`.** `FlattenOp` is `{on: boolean; strength: number}`, and the test reads one number. The readout shows 0 whenever `on` is false, and switching the job to photo mode sets `flatten.on = false` — so the photo case reads 0 without adding a second control. Bind the slider to `on` and the photo assertion passes for the wrong reason while document strength 0.6 becomes indistinguishable from off.

**`Ctrl+Z` flushes a pending coalesced entry before undoing it.** The 400 ms window exists so that dragging a slider is one undo step, not so that a keyboard undo has to wait for the window to close: a change followed immediately by `Ctrl+Z` returns the previous value. Two changes 40 ms apart deliberately collapse into a single entry, and one undo reverts both.

**Wiring (controller amendment, R80):** `App` owns `mode: 'document' | 'photo'` (default document) and `ops` state initialised to the document defaults — every op cloned from `opDefaults`, with flatten overridden to `{on: true, strength: 0.6}` — reset to those defaults (and `clearHistory('current')`, the single-image job id until Task 27) whenever a bitmap is accepted. `App` mounts `<AdjustPanel ops mode jobId="current" onOpsChange={setOps} onModeChange={setMode} />` inside the panel aside. AdjustPanel routes every change through one commit path: `pushHistory(jobId, currentOps)` **before** `onOpsChange(next)` — slider drags, mode-switch flatten adjustments, and whole-list replacements (Reset) each write exactly one entry. Reset applies a fresh clone of the full `opDefaults` list (strict identity, not the document defaults). Mode radios (`strings.modeDocument`/`modePhoto` in a group labelled `strings.mode`) live in AdjustPanel: switching to photo sets `flatten.on = false` (strength preserved), switching to document sets `flatten.on = flatten.strength > 0`; the derived slider value below makes the photo case read 0. `Slider` takes `{label, value, min, max, step, format?, onChange}`: a labelled range input (`useId`, visible label via `htmlFor`, `aria-label={label}`, `aria-valuetext` = formatted value) with a numeric `<output>` readout; its handler parses and clamps. Sliders (always rendered): rotate angle −45…45 step 0.1 (`strings.rotate`); flatten/paper/scan strength 0…1 (`strings.flatten`/`paper`/`scan`) with derived value `on ? strength : 0` and onChange setting `{on: v > 0, strength: v}`; tone black/white 0…255 step 1 (`strings.toneBlack`/`toneWhite`), exposure −4…4 step 0.1 (`strings.exposure`), highlights 0…1 (`strings.highlights`), shadows −1…1 (`strings.shadows`) — the core tone domains; clarity/vibrance/vignetteFix amounts and detail denoise/sharpen 0…1 step 0.01 (`strings.clarity`/`vibrance`/`vignette`/`denoise`/`sharpen`). WhiteBalance has no numeric parameter, so it gets a checkbox (`strings.whiteBalance`) bound to `op.on` only. Ctrl/Cmd+Z (no Shift; redo is out of scope) is handled by a window keydown listener in AdjustPanel calling `undoHistory(jobId)` and applying a non-null result. `undo.ts` semantics: per-id `{stack, pending, pendingAt}`; `pushHistory(id, opsBefore)` deep-clones (ops are JSON-safe) — if a pending entry exists and <400 ms elapsed since the last push, the original pending snapshot is kept but the timestamp refreshes (sliding window: a continuous drag is one entry however long; two changes 40 ms apart collapse); otherwise the pending entry commits to the stack (cap 100, oldest dropped) and the new snapshot becomes pending. `undoHistory` returns the pending clone and clears it (flush-then-pop), else pops the stack, else `null`. Unit tests (`tests/ui/undo.test.ts`, fake timers) cover single undo, 40 ms collapse, sliding-window drag (pushes at 0/300/600 ms still one entry), expiry committing the prior pending, per-id isolation, clone isolation, and `clearHistory`. `pressEnd(page, name)` in helpers focuses the named slider and presses End. No preset buttons in this task (this plan defines no test or strings for them); whole-list replacements go through the one-entry commit path so a future preset action inherits it — the missing preset/aspect UI is flagged for the final review.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm run e2e -- adjust.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/ui/AdjustPanel.tsx restorer/src/ui/Slider.tsx restorer/src/ui/Slider.css restorer/src/ui/AdjustPanel.css restorer/src/ui/undo.ts restorer/src/ui/App.tsx restorer/src/strings/en.ts restorer/tests/ui/undo.test.ts restorer/tests/e2e/helpers.ts restorer/tests/e2e/adjust.spec.ts
git commit -m "feat(ui): adjustment panel with reset and coalesced undo"
```

---

### Task 27: Session strip

**Files:**
- Create: `restorer/src/ui/Strip.tsx`, `restorer/src/ui/Strip.css`, `restorer/src/ui/session.ts`, `restorer/tests/ui/session.test.ts`, `restorer/tests/e2e/session.spec.ts`
- Modify: `restorer/src/ui/App.tsx` (session state replaces single bitmap/ops/mode; bitmap/thumbnail/dirty-baseline sidecars; per-job wiring), `restorer/src/strings/en.ts` (`removeJob`), `restorer/tests/e2e/helpers.ts` (append `selectJob`, `removeJob`)

**Interfaces:**
- Produces: `Session { jobs: DocJob[]; activeId: string | null }`, `addJobs(s: Session, files: File[]): Session`, `setActive(s: Session, id: string): Session`; adjustments live per job and survive switching. (R81: ingest is async, so `addJobs` takes already-built jobs — see wiring below.)

- [ ] **Step 1: Write the failing e2e tests**

```ts
test('several images load and each keeps its own adjustments', async ({page}) => {
  await dropFiles(page, ['receipt.jpg','blown.jpg','twelve-mp.png']);
  await expect(page.getByRole('listitem')).toHaveCount(3);
  await setSlider(page, strings.sharpen, 0.9);
  await selectJob(page, 2);
  expect(await sliderValue(page, strings.sharpen)).toBe(0);
  await selectJob(page, 1);
  expect(await sliderValue(page, strings.sharpen)).toBe(0.9);
});
test('an edited, unexported image is marked', async ({page}) => {
  await dropFiles(page, ['receipt.jpg']);
  await setSlider(page, strings.sharpen, 0.5);
  await expect(page.getByRole('listitem').first()).toHaveAttribute('data-dirty', 'true');
});
test('removing an image leaves the others intact', async ({page}) => {
  await dropFiles(page, ['receipt.jpg','blown.jpg']);   // R81: 'a.jpg'/'b.jpg' do not exist in tests/fixtures/
  await removeJob(page, 1);
  await expect(page.getByRole('listitem')).toHaveCount(1);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm run e2e -- session.spec.ts`
Expected: FAIL — no strip.

- [ ] **Step 3: Implement**

Files are ingested on drop (drag over the whole app, not just a zone), thumbnails come from the guarded bitmap, and `activeId` switches the canvas and the panel. Nothing persists to disk; a refresh loses the session by design.

The whole-app drop target is the `[data-testid="dropzone"]` element Task 21 puts on the app root: `tests/e2e/helpers.ts` dispatches `dragover`/`drop` to that element, so a handler on a nested zone means the helper's drop lands where nothing is listening. Three fixtures of three different shapes (a narrow receipt, a clipped highlight, a 12 MP page) exercise per-job state more honestly than three copies of one image would.

**Wiring (controller amendment, R81):** `session.ts` is pure and synchronous — `createSession()`, `addJobs(s, jobs: DocJob[])` (append; `activeId` becomes the first appended job only when none was active, so a multi-file drop on an empty session activates job 1 and later drops keep the current active job), `setActive(s, id)` (unknown id: unchanged), `removeJob(s, id)` (active removal activates the next job, else the previous, else `null`), and an additive `updateJob(s, id, patch)` returning fresh objects for the changed job only. Unit tests in `tests/ui/session.test.ts` cover those transitions and updateJob immutability/reference behaviour. Bitmaps, thumbnails and dirty baselines live in `App` sidecars keyed by job id (Maps mirror refs updated during render, as elsewhere): thumbnails are drawn from the guarded bitmap onto a 160 px-wide canvas and held as object URLs (revoked on remove/unmount; all bitmaps closed on remove/unmount). A job's dirty baseline is `JSON.stringify({ops, warp, mode, aspect, snapToPaper})` captured at creation via a `baselineOf(job)` helper reused for comparison — `data-dirty` is true exactly when the current job differs from its baseline (so undoing back to the start clears the mark). `App` drops ingest **sequentially** (all files, order preserved, per-file failures skipped, stale-batch seq guard closes fresh bitmaps), builds each job with a fresh `documentDefaults()` ops clone, document mode, full-frame corners warp, `aspect: 'auto'`, `snapToPaper: true`, and `crypto.randomUUID()` ids (counter fallback); the first job of the first batch triggers `viewport.fit`. Selecting a job fits its bitmap dims; removing the active job fits the newly active one. Canvas/PinLayer/AdjustPanel bind to the active job: bitmap from the sidecar, `warp` passed as `null` in photo mode (the job's own warp is untouched and returns in document mode), panel `jobId` is the active job's id (per-job undo from Task 26), and ops/mode/warp changes write back via `updateJob`. With no active job the panel renders inertly with document defaults and no-op handlers. `Strip` renders a `<ul>` of jobs: `<li data-dirty="true|false">` wrapping a select `<button aria-label={file.name} aria-current>` (thumbnail `<img alt="">` when available plus the file name) and a remove `<button aria-label={strings.removeJob + ' ' + file.name}>`; dirty items get a CSS dot. Helpers: `selectJob(page, n)` clicks the first button of the n-th (1-based) listitem; `removeJob(page, n)` clicks its `/remove/i` button. Removal also closes the bitmap, revokes the thumbnail, drops the baseline, and `clearHistory(id)`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm run e2e -- session.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/ui/Strip.tsx restorer/src/ui/Strip.css restorer/src/ui/session.ts restorer/src/ui/App.tsx restorer/src/strings/en.ts restorer/tests/ui/session.test.ts restorer/tests/e2e/helpers.ts restorer/tests/e2e/session.spec.ts
git commit -m "feat(ui): multi-image session with per-image state"
```

---

### Task 28: Export bar and PDF

**Files:**
- Create: `restorer/src/core/export/pdf.ts`, `restorer/src/ui/ExportBar.tsx`, `restorer/src/ui/ExportBar.css`, `restorer/tests/core/pdf.test.ts`, `restorer/tests/e2e/export.spec.ts`
- Modify: `restorer/src/ui/App.tsx` (mount ExportBar in the footer with session jobs + bitmap dims), `restorer/src/strings/en.ts` (export labels), `restorer/scripts/budget.mjs` (lazy-chunk assertion), `restorer/package.json` + lockfile (`jspdf` dependency, `pdf-lib` devDependency)

**Interfaces:**
- Produces: `buildPdf(pages: {jpeg: Blob; widthMm: number; heightMm: number}[]): Promise<Blob>` (dynamically imports jsPDF), `exportCurrent(job, format)`, `exportAllAsPdf(session)`.

- [ ] **Step 1: Write the failing tests**

```ts
// core — the two JPEGs are built in this file with `toJpeg(tiny ImageData)`
// (Task 9); do not fetch a fixture just to have a Blob.
const mmToPt = (mm: number): number => (mm * 72) / 25.4;   // PDF points; defined here, it exists nowhere else

it('writes every page in order with its own size', async () => {
  const pdf = await buildPdf([{jpeg: a4Jpeg, widthMm: 210, heightMm: 297}, {jpeg: receiptJpeg, widthMm: 80, heightMm: 300}]);
  const doc = await PDFDocument.load(await pdf.arrayBuffer());
  expect(doc.getPageCount()).toBe(2);
  expect(doc.getPage(1).getHeight()).toBeCloseTo(mmToPt(300), 1);
});
it('stays a separate lazy chunk', async () => {
  // `npm test` does not build, so dist/ may be absent. Skipping is honest;
  // passing without the artifact would be a false green. `npm run budget`
  // enforces the same property where a build is guaranteed to exist.
  const files = entryBundleFiles();
  if (files === null) test.skip(true, 'no dist/ — run npm run build first');
  expect(files!.some(f => f.includes('pdf'))).toBe(false);
});
```

```ts
// e2e
test('the export button states the resolution it will save', async ({page}) => {
  await dropImage(page, 'twelve-mp.png');
  await expect(page.getByRole('button', {name: /JPG/})).toContainText(/12\s*MP/i);
});
test('exporting all writes one multi-page file', async ({page}) => {
  await dropFiles(page, ['receipt.jpg','blown.jpg']);
  const dl = page.waitForEvent('download');
  await page.getByRole('button', {name: strings.pdfAll}).click();
  expect(await (await dl).path()).toBeTruthy();
});
```

The label test asserts **12 MP**, not "40 or 12 or MP": `twelve-mp.png` is the only large fixture (Task 20), so a label reading 40 would be a lie the test was written to tolerate. `entryBundleFiles()` reads `dist/assets` and returns `null` when the directory is absent.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/pdf.test.ts && npm run e2e -- export.spec.ts`
Expected: FAIL — modules missing.

- [ ] **Step 3: Implement**

Each page embeds its JPEG at 300 DPI with a `MediaBox` in points. `exportAllAsPdf` maps every job in strip order through `renderAsync({mode:'export'})`, then `toJpeg`, then `buildPdf`. The export button's label comes from the actual output size `renderAsync` reports, so it can never disagree with the file. **Add `pdf-lib` as a devDependency in this task** — the test parses the generated file with it, and nothing ships it to the browser.

**Also add the lazy-chunk assertion to `scripts/budget.mjs`.** The unit test skips when `dist/` is absent, which is honest but not enforcement; the budget script already reads the built output, so the same check there runs where a build is guaranteed. One assertion: no chunk referenced by `dist/index.html` contains jsPDF's identifying string.

**Wiring (controller amendment, R82):** `pdf.ts` exports `buildPdf(pages)` only (core stays free of UI/worker imports): it dynamically imports jsPDF, throws on an empty page list, converts each JPEG blob via FileReader to a data URL, creates the first page with `new jsPDF({orientation, unit:'mm', format:[widthMm, heightMm], compress:true})` and later pages with `addPage([w,h], orientation)`, embeds each image full-bleed (`addImage(dataUrl, 'JPEG', 0, 0, w, h)`), and returns `doc.output('blob')`. The export actions live in `ExportBar.tsx` (they need `renderAsync`): `exportSizeFor(job, dims)` returns `{outW, outH, widthMm, heightMm}` — photo mode or a null warp delivers the guarded bitmap dims with millimetres at 300 dpi; document mode with `aspect:'auto'` keeps the bitmap's long edge and derives the short edge from the pin aspect (spec: export is the file's real resolution, so `twelve-mp.png` with full-frame pins exports 4000×3000); any other preset uses `resolveOutputSize(job.aspect, pinAspect, {snap: job.snapToPaper, dpi: 300, receiptMaxMm: 508})` (receipt pages therefore cap at 508 mm scaled, never split). Pin aspect is the mean horizontal chord over the mean vertical chord of the warp's corners (`corners` quad directly; `curved` chords top/bottom and left/right; `grid` corner nodes 0, cols−1, last row start, last). `exportCurrent(job, dims, format)` renders via `renderAsync({mode:'export', file, warp: document ? job.warp : null, ops, outW, outH})` and encodes with `toJpeg`/`toPng` (fresh canvas blobs carry no EXIF, satisfying strip-by-default). `exportAllAsPdf(jobs, dimsOf)` renders every job in strip order, encodes JPEG, and calls `buildPdf` with each job's resolved millimetres. `ExportBar` props are `{jobs, activeId, dims}` with buttons labelled `strings.exportJpg`/`exportPng` plus the megapixel count from the same `exportSizeFor` (≥10 MP rounds to an integer, below that one decimal — so the label and the file use one computation), and `strings.pdfAll`; buttons disable with no active job/dims (PDF: no jobs) or while an export runs, and a failure shows `strings.exportFailed` in a `role="status"` element (Task 30 replaces this with the full warnings UI). Downloads use an object URL and revoke it after the click. Dependencies: add `jspdf` as a production dependency and `pdf-lib` as a devDependency (`npm install jspdf`, `npm install -D pdf-lib`), both in this task. The budget.mjs assertion is filename-based (a content search for `jsPDF` would false-positive on the entry-resident destructuring in `pdf.ts`): fail when any chunk referenced by `dist/index.html` has `pdf` in its name, or when no `pdf`-named chunk exists in `dist/assets` at all (jsPDF must have split lazily). `entryBundleFiles()` in the unit test returns the basenames referenced by `dist/index.html`, or `null` when `dist/` is absent.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/pdf.test.ts && npm run e2e -- export.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/export/pdf.ts restorer/src/ui/ExportBar.tsx restorer/src/ui/ExportBar.css restorer/src/ui/App.tsx restorer/src/strings/en.ts restorer/scripts/budget.mjs restorer/package.json restorer/package-lock.json restorer/tests/core/pdf.test.ts restorer/tests/e2e/export.spec.ts
git commit -m "feat: per-image page sizes in a lazy-loaded multi-page PDF"
```

---

### Task 29: WebGL preview accelerator

**Files:**
- Create: `restorer/src/core/render/webgl.ts`, `restorer/tests/core/webgl.test.ts`

**Interfaces:**
- Produces: `renderWebGL(src: ImageData, sample, outW: number, outH: number, opts?: { forceFail?: boolean }): { data: ImageData; warnings: Warning[] }` used only for the preview path; export never calls it.

`renderWebGL` returns warnings for the same reason `samplerFor` does: the fallback has to be *reportable*, or a machine with no context silently renders on the CPU and nobody can tell the accelerator never ran. `noWebGL` is already one of the eight `WarningCode`s.

- [ ] **Step 1: Write the failing test**

```ts
it('matches the CPU preview perceptually, but is not required to match bit for bit', () => {
  const gpu = renderWebGL(src, sample, 800, 600);
  // Without this guard the test compares CPU against CPU when the context
  // fails and passes green, which is the one result it must never fake.
  if (gpu.warnings.some(w => w.code === 'noWebGL')) test.skip(true, 'no WebGL context in this browser');
  const cpu = warpImage(src, 800, 600, sample);
  expect(meanAbsDiff(gpu.data, cpu)).toBeLessThan(2.5);   // 0-255 scale
});
it('falls back to the CPU renderer when no context is available', () => {
  const out = renderWebGL(src, sample, 400, 300, { forceFail: true });
  expect(out.data.data.length).toBe(400 * 300 * 4);
  expect(out.warnings.map(w => w.code)).toContain('noWebGL');
});
```

The fallback test runs unconditionally: `forceFail` makes it a property of this code, not of the machine. The perceptual test skips with a message rather than passing when there is no context — a green "verified" on a comparison that never happened is worse than an honest gap.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/core/webgl.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

A 32×32 quad mesh, per-vertex source UVs from the sampler, `LINEAR` filtering, and a fragment shader applying the tone LUT as a 256×1 texture plus vibrance/clarity uniforms. Check `MAX_TEXTURE_SIZE` and tile when the preview exceeds it. On any context failure, return the CPU result and record a `noWebGL` warning.

**Wiring (controller amendment, R83):** the interface wins over the Step 3 prose — `opts` carries only `forceFail`, so there is no tone/vibrance input to apply; `renderWebGL` does warp sampling only (the LUT/uniform sentence is dropped as a deviation, recorded here). Signature: `renderWebGL(src: ImageData, sample: (u: number, v: number) => Pt, outW: number, outH: number, opts?: { forceFail?: boolean }): { data: ImageData; warnings: Warning[] }`. CPU convention (`core/render/resample.ts`): output pixel `(x,y)` samples at `u=(x+0.5)/outW`, `v=(y+0.5)/outH`, and the sampler returns continuous source coordinates where pixel `j` spans `[j, j+1)`. Mesh vertices sit at `u=i/32`, `v=j/32` (NDC `x=u*2-1`, `y=1-v*2`); each vertex UV is `(p.x/srcW, 1 - p.y/srcH)` for `p=sample(u,v)` against a texture uploaded with `UNPACK_FLIP_Y_WEBGL=true`, `CLAMP_TO_EDGE`, `LINEAR` min/mag. Non-finite sample points resolve to source pixel (0,0)'s centre UV, matching `warpImage`. Render into an FBO of `outW×outH`; when either dimension exceeds `MAX_TEXTURE_SIZE`, render horizontal strips (each strip its own FBO texture height, vertex `v` restricted to the strip's output-row range) and stitch. `readPixels` rows are bottom-up: flip them into the `ImageData`. Fragment alpha is forced to 1.0 (CPU output is opaque). Every failure path — `forceFail`, no context, shader compile/link error, incomplete framebuffer — returns `{data: warpImage(src, outW, outH, sample), warnings: [{code: 'noWebGL'}]}` and deletes GL objects. Nothing calls `renderWebGL` yet (the preview path is not wired into `Canvas`/`useRenderer`); wiring is deferred to the final whole-branch review — this task ships the renderer and its perceptual test only. The test runs the perceptual comparison on a smooth deterministic pattern through a real homography sampler (`samplerFor` corners with an inset quad), skips via the vitest context (`skip('no WebGL context in this browser')`) when the context is unavailable, and logs the measured mean absolute difference; the `forceFail` test additionally asserts byte equality with the CPU result on a small size.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/core/webgl.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add restorer/src/core/render/webgl.ts restorer/tests/core/webgl.test.ts
git commit -m "feat(core): WebGL preview accelerator with CPU fallback"
```

---

### Task 30: Warnings, accessibility pass, performance and deploy

**Files:**
- Create: `restorer/src/ui/Warnings.tsx`, `restorer/src/ui/Warnings.css`, `restorer/tests/core/stats.test.ts`, `restorer/tests/e2e/a11y.spec.ts`, `restorer/vercel.json`, `restorer/README.md`
- Modify: `restorer/src/ui/App.tsx` (preview-warnings effect, heic surfacing, mount Warnings), `restorer/src/ui/ExportBar.tsx` (export `pinAspectOf`), `restorer/src/core/stats.ts` (`hasClippedHighlights`), `restorer/src/strings/en.ts` (seven `warn*` sentences + `error`), `restorer/tests/e2e/helpers.ts` (append `keyboardOnlyFlow`, `timeExport`), `restorer/package.json` + lockfile (`@axe-core/playwright` devDependency)

**Interfaces:**
- Produces: `<Warnings warnings={Warning[]}/>` rendering each code through `strings.warn*` in a `role="status"` region.

- [ ] **Step 1: Write the failing tests**

```ts
test('a blown highlight produces a visible, plain-language warning', async ({page}) => {
  await dropImage(page, 'blown.jpg');
  await expect(page.getByRole('status')).toContainText(strings.warnClipped);
});
test('no critical axe violations on the main screen', async ({page}) => {
  const r = await new AxeBuilder({page}).analyze();
  expect(r.violations.filter(v => v.impact === 'critical')).toEqual([]);
});
test('the whole document flow runs from the keyboard alone', async ({page}) => {
  await keyboardOnlyFlow(page);   // tab to drop zone, Enter, arrows to pins, export
  await expect(page.getByRole('status')).not.toContainText(strings.error);
});
test('a 12 MP export completes inside the budget', async ({page}) => {
  const ms = await timeExport(page, 'twelve-mp.png');
  expect(ms).toBeLessThan(6000);
});
```

`keyboardOnlyFlow` and `timeExport` are appended to `tests/e2e/helpers.ts`. `strings.error` is a **ninth** key, not one of the eight warning codes: `Warnings` renders `WarningCode`s only, and the keyboard test asserts that a whole flow produces no error region. Add it in this task alongside the eight `warn*` sentences — an assertion against a key that does not exist fails as `undefined`, which reads like a UI bug.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm run e2e -- a11y.spec.ts`
Expected: FAIL — no warning region.

- [ ] **Step 3: Implement**

Map all eight warning codes to plain sentences in `strings.en.ts`. **Add `@axe-core/playwright` as a devDependency in this task** for the accessibility assertion. Add `vercel.json` (static build, `restorer/` as project root, no rewrites). Write `README.md` with the one-paragraph promise ("nothing leaves your device, nothing is invented"), the two limits (blur cannot be restored, clipped highlights cannot be recovered), and the browser matrix.

**Wiring (controller amendment, R84):** nothing in the pipeline emits `clipped` today, so detection is added in `core/stats.ts` as `hasClippedHighlights(data: ImageData): boolean` — true when more than 0.5% of pixels have all three channels ≥ 254 (calibrated on the fixtures: `blown.jpg` carries a solid-255 patch over ~15% of pixels; `receipt.jpg` paper tops out at 235, so white paper never triggers it), with small unit tests in `tests/core/stats.test.ts`. `App` gains a warnings state fed by an effect on the active job: it calls `renderAsync({mode:'preview', file, warp: document ? warp : null, ops})` (the lane coalesces rapid changes; a cancelled flag drops stale results; a rejected render leaves previous warnings untouched), then merges deduped-by-code: the render's own warnings (`guardedResolution`, `degenerateQuad`, …), `clipped` when `hasClippedHighlights(result.data)`, and — for document jobs with a non-auto aspect — `receiptScaled`/`letterboxed` from `resolveOutputSize(job.aspect, pinAspectOf(job.warp), {snap: job.snapToPaper, dpi: 300, receiptMaxMm: 508})` (`pinAspectOf` becomes an additive export from `ExportBar.tsx`). Drop failures that are `IngestError` with code `heic` merge `{code:'heic'}` into the same state. `<Warnings/>` mounts in the footer above `ExportBar`. The preview pixels are **not** drawn to the canvas in this task (warnings-only wiring; `Canvas` still draws the raw bitmap) — pixel-preview wiring is deferred to the final whole-branch review and must not be smuggled in here. `Warnings` maps codes through `strings.warn*` (`lowConfidenceCorners` reuses the existing `strings.warnLowConfidence` key) inside one always-rendered `role="status"` region, deduping by code. Because several `role="status"` regions now exist (PinLayer, Warnings, ExportBar's failure span), the a11y.spec locators use `.filter({hasText: …})` — the asserted texts are unchanged. `keyboardOnlyFlow` tabs (bounded loops checking `document.activeElement`) to a corner pin, nudges it with arrow keys, tabs on to the JPG export button and presses Enter (download awaited); `timeExport` drops the fixture, clicks JPG, and measures click-to-download. Axe fixes, if any critical violations appear, are limited to semantics/labels in existing UI files — no redesign, and any remaining critical is reported, never filtered away.

- [ ] **Step 4: Run the full suite**

Run: `npm test && npm run e2e && npm run build && npm run budget`
Expected: all PASS, first-load under 250 KB gzipped.

- [ ] **Step 5: Commit**

```bash
git add restorer
git commit -m "feat: warnings, a11y and keyboard pass, performance budget, deploy config"
```

---

## Self-Review

Run against the spec before handing over.

- **Spec coverage:** §2 guarantee → Tasks 10, 16 (tests assert no spatial change and a bounded hue shift). §6.3 three warp models → Tasks 4, 5, 6, 7. §9 pipeline → Tasks 11–16. §9.1 snap → Task 17. §9.2 PDF pages → Tasks 17, 28. §10 screens → Tasks 21–28. §11 architecture → Tasks 1–20. §12 failures → Tasks 3, 7, 20, 30. §13 tests → distributed, plus Task 30's budgets. §8 calls (CPU export, lazy PDF, EXIF, guarded export) → Tasks 9, 20, 28. §4 non-goals → nothing to build; the absent service worker and absent AI dependency are checked by the budget script and the dependency list.
- **Gaps found and closed:** the "keep metadata" option needed an owner, now in Task 9; receipt page scaling needed a flag, now `scaled` in Task 17 and surfaced in Task 28; preview/export divergence needed a tolerance, now asserted in Task 29.
- **Type consistency:** `Quad` clockwise from top-left everywhere; `MeshSpec.nodes` row-major `row*cols+col` in Tasks 6 and 25; `Warning.code` spelled the same in `types.ts`, the pipeline and the UI; `resolveOutputSize` returns `{width,height,letterbox,distortion,scaled}` in Task 17 and is consumed unchanged in Task 28.
- **Review Focus:** five lines, each assigned a task above.
- **Proportion:** 30 tasks, ~450 lines, against a 452-line spec. Task bodies carry signatures and assertions, not implementations.
