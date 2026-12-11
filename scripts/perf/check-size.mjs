#!/usr/bin/env node
// Size regression gate (BAD-643, bead prexu-wl3b.4). Budgets: scripts/perf/budgets.json, justified in docs/performance.md.
//   node scripts/perf/check-size.mjs bundle [--dist dist]            # after `npm run build`
//   node scripts/perf/check-size.mjs installers --bundle <tauri bundle dir>
// Exit 1 when any measured value exceeds measured-baseline * (1 + marginPct/100). Prints one line per metric.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BUDGETS = join(dirname(fileURLToPath(import.meta.url)), 'budgets.json');

export const limitOf = (b) => b.measured * (1 + b.marginPct / 100);

/** Gzip (level 9) totals of dist/assets JS and CSS, plus the critical path: the files index.html loads before first paint. */
export function measureBundle(dist) {
  const assets = join(dist, 'assets');
  const gz = (f) => gzipSync(readFileSync(join(assets, f)), { level: 9 }).length;
  const out = { jsGzipBytes: 0, cssGzipBytes: 0, criticalGzipBytes: 0 };
  for (const f of readdirSync(assets)) {
    if (f.endsWith('.js')) out.jsGzipBytes += gz(f);
    else if (f.endsWith('.css')) out.cssGzipBytes += gz(f);
  }
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const critical = new Set([...html.matchAll(/(?:src|href)="\/?assets\/([^"]+\.(?:js|css))"/g)].map((m) => m[1]));
  if (critical.size === 0) throw new Error('index.html references no assets/*.js|css; cannot measure the critical path');
  for (const f of critical) out.criticalGzipBytes += gz(f);
  return out;
}

export function measureInstallers(bundle) {
  const one = (sub, re) => {
    const d = join(bundle, sub);
    const f = existsSync(d) ? readdirSync(d).find((n) => re.test(n)) : undefined;
    if (!f) throw new Error(`no ${re} in ${d}`);
    return statSync(join(d, f)).size;
  };
  return { appImageBytes: one('appimage', /\.AppImage$/), debBytes: one('deb', /\.deb$/) };
}

/** Compare measured values against a budget section. Returns { ok, lines }. */
export function compare(measured, section) {
  const lines = []; let ok = true;
  for (const [k, v] of Object.entries(measured)) {
    const b = section[k];
    if (!b) { ok = false; lines.push(`FAIL ${k}: ${v} has no budget in budgets.json`); continue; }
    const limit = Math.floor(limitOf(b)), pass = v <= limit; // whole bytes
    ok &&= pass;
    const delta = (((v - b.measured) / b.measured) * 100).toFixed(2);
    lines.push(`${pass ? 'PASS' : 'FAIL'} ${k}: ${v} B (baseline ${b.measured} B, ${delta >= 0 ? '+' : ''}${delta}%; limit ${limit} B = +${b.marginPct}%)`);
  }
  return { ok, lines };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, ...rest] = process.argv.slice(2);
  const opt = (k, d) => { const i = rest.indexOf('--' + k); return i < 0 ? d : rest[i + 1]; };
  const budgets = JSON.parse(readFileSync(opt('budgets', BUDGETS), 'utf8'));
  let r;
  if (mode === 'bundle') r = compare(measureBundle(opt('dist', 'dist')), budgets.bundle);
  else if (mode === 'installers') r = compare(measureInstallers(opt('bundle')), budgets.linuxInstallers);
  else { console.error('usage: check-size.mjs bundle [--dist dist] | installers --bundle <dir>'); process.exit(2); }
  console.log(r.lines.join('\n'));
  if (!r.ok) console.log('Size budget exceeded. If the growth is intended, update scripts/perf/budgets.json and the justification in docs/performance.md in the same commit.');
  process.exit(r.ok ? 0 : 1);
}
