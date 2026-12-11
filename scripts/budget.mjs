// First-load payload budget gate.
//
// Sums the gzipped size of every JS chunk Vite emitted, except chunks whose
// file name contains "pdf" (that module is lazy and never part of first load).
// Exits 1 when the total exceeds BUDGET bytes.
//
// Reads dist/assets directly (via readdirSync) so a missing build fails with
// ENOENT rather than a silent pass.

import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BUDGET = 250 * 1024;

const assetsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'assets');

const kB = (bytes) => `${(bytes / 1024).toFixed(1)} kB`;

const files = readdirSync(assetsDir)
  .filter((name) => name.endsWith('.js'))
  .sort();

if (files.length === 0) {
  console.error(`budget: no JS chunks found in ${assetsDir}`);
  process.exit(1);
}

let total = 0;

// "First load" is an upper bound: we sum every non-pdf-named JS asset (some may
// be lazy non-pdf chunks). Only pdf-named chunks are excluded by name.
console.log('chunk'.padEnd(40), 'raw'.padStart(10), 'gzip'.padStart(10));
for (const name of files) {
  const raw = readFileSync(join(assetsDir, name));
  const gz = gzipSync(raw).length;
  const excluded = /pdf/i.test(name);
  if (!excluded) total += gz;
  console.log(
    name.padEnd(40),
    kB(raw.length).padStart(10),
    `${kB(gz)}${excluded ? '  (excluded)' : ''}`.padStart(10),
  );
}

console.log('-'.repeat(62));
console.log(`${'first load'.padEnd(40)} ${' '.repeat(10)} ${kB(total).padStart(10)}`);
console.log(`budget: ${kB(BUDGET)}`);

if (total > BUDGET) {
  console.error(`budget: FAIL — ${kB(total)} exceeds ${kB(BUDGET)} by ${kB(total - BUDGET)}`);
  process.exit(1);
}

const indexHtmlPath = join(assetsDir, '..', 'index.html');
let html = '';
try {
  html = readFileSync(indexHtmlPath, 'utf8');
} catch (err) {
  console.error(`budget: FAIL — could not read ${indexHtmlPath}: ${err.message}`);
  process.exit(1);
}
// Catch any JS reference from index.html (script src, modulepreload href, etc.)
// so a lazily-loaded chunk cannot sneak into entry load via a non-src attribute.
const referenced = [...html.matchAll(/(?:src|href)="([^"]+\.js)"/g)].map((m) => m[1].split('/').pop() ?? '');
if (referenced.some((n) => /pdf/i.test(n))) {
  console.error('budget: FAIL — PDF chunk in entry load');
  process.exit(1);
}
if (!files.some((n) => /pdf/i.test(n))) {
  console.error('budget: FAIL — no lazy pdf chunk emitted (jsPDF must split)');
  process.exit(1);
}

console.log(`budget: PASS — ${kB(BUDGET - total)} headroom`);
