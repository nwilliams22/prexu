// Negative controls for the size gate: node --test scripts/perf/check-size.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { measureBundle, measureInstallers, compare, limitOf, BUDGETS } from './check-size.mjs';

function dist(extraJsBytes = 0) {
  const d = mkdtempSync(join(tmpdir(), 'size-gate-'));
  mkdirSync(join(d, 'assets'));
  writeFileSync(join(d, 'index.html'), '<script type="module" src="/assets/index-a.js"></script><link rel="stylesheet" href="/assets/index-b.css">');
  writeFileSync(join(d, 'assets/index-a.js'), 'export const a = 1;\n'.repeat(200));
  writeFileSync(join(d, 'assets/index-b.css'), 'body{margin:0}\n'.repeat(50));
  writeFileSync(join(d, 'assets/lazy-c.js'), 'export const c = 2;\n'.repeat(100));
  // Random bytes do not compress, so this inflates the gzip total by about extraJsBytes.
  if (extraJsBytes) writeFileSync(join(d, 'assets/bloat.js'), `export const x = "${randomBytes(extraJsBytes).toString('base64')}";`);
  return d;
}
const budgetFor = (m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { measured: v, marginPct: 5 }]));

test('limit is measured plus margin', () => {
  assert.equal(limitOf({ measured: 1000, marginPct: 5 }), 1050);
  // Fractional budgets (idle CPU %) must not be rounded down to 0.
  assert.equal(limitOf({ measured: 0.37, marginPct: 100 }), 0.74);
});

test('an unchanged bundle passes', () => {
  const m = measureBundle(dist());
  assert.ok(m.criticalGzipBytes > 0 && m.criticalGzipBytes < m.jsGzipBytes + m.cssGzipBytes);
  assert.equal(compare(m, budgetFor(m)).ok, true);
});

test('an inflated bundle fails the JS gate but not the critical path', () => {
  const base = measureBundle(dist());
  const r = compare(measureBundle(dist(20000)), budgetFor(base));
  assert.equal(r.ok, false);
  assert.match(r.lines.find((l) => l.includes('jsGzipBytes')), /^FAIL/);
  assert.match(r.lines.find((l) => l.includes('criticalGzipBytes')), /^PASS/);
});

test('a metric with no budget fails', () => {
  const r = compare({ newThing: 1 }, {});
  assert.equal(r.ok, false);
});

test('installer sizes are read from the tauri bundle layout', () => {
  const d = mkdtempSync(join(tmpdir(), 'size-gate-'));
  mkdirSync(join(d, 'appimage')); mkdirSync(join(d, 'deb'));
  writeFileSync(join(d, 'appimage/Prexu_0_amd64.AppImage'), Buffer.alloc(2000));
  writeFileSync(join(d, 'deb/Prexu_0_amd64.deb'), Buffer.alloc(100));
  const m = measureInstallers(d);
  assert.deepEqual(m, { appImageBytes: 2000, debBytes: 100 });
  assert.equal(compare(m, { appImageBytes: { measured: 1800, marginPct: 5 }, debBytes: { measured: 100, marginPct: 5 } }).ok, false);
});

test('the checked-in budget file has every gated metric', () => {
  const b = JSON.parse(readFileSync(BUDGETS, 'utf8'));
  for (const k of ['jsGzipBytes', 'cssGzipBytes', 'criticalGzipBytes']) assert.ok(b.bundle[k]?.measured > 0, k);
  for (const k of ['appImageBytes', 'debBytes']) assert.ok(b.linuxInstallers[k]?.measured > 0, k);
  for (const p of ['signedOut', 'qaHome']) for (const [k, v] of Object.entries(b.headless[p].metrics)) assert.ok(v.measured > 0 && v.marginPct > 0, `${p}.${k}`);
});
