#!/usr/bin/env node
/**
 * Measure WCAG contrast of the floating shell pills on rendered pixels
 * (BAD-706). Reads a PREXU_JOURNEY_SHELL_SEARCH=1 report and its screenshots:
 *
 *   node scripts/real-journeys/measure-shell-contrast.mjs REPORT.json SHOTS_DIR [--json OUT]
 *
 * For each capture (hero image x effects level x idle/active):
 *   - text and icons: the pill surface is the median colour of the element's
 *     box; the glyph colour is the box pixel with the most contrast against it.
 *   - pill edges: at the middle of the left, right and top sides, the most
 *     contrasting pixel in the 4 px straddling the edge against the image
 *     4 px outside it (the gap between pills is 8 px). The lowest side is reported.
 * Needs ImageMagick's `convert` to decode PNG. Screenshots are of the X root
 * window with the app window at 0,0 and devicePixelRatio 1 (as the runner
 * leaves it under Xvfb).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const [reportPath, shotsDir, ...rest] = process.argv.slice(2);
if (!reportPath || !shotsDir) {
  console.error('usage: measure-shell-contrast.mjs REPORT.json SHOTS_DIR [--json OUT]');
  process.exit(2);
}
const jsonOut = rest[0] === '--json' ? rest[1] : null;
const full = JSON.parse(readFileSync(reportPath, 'utf8'));
const report = full.effectsReport ?? full;
if (report.dpr && report.dpr !== 1) throw new Error(`devicePixelRatio ${report.dpr} not supported`);

function load(file) {
  const [w, h] = execFileSync('identify', ['-format', '%w %h', file], { encoding: 'utf8' }).trim().split(' ').map(Number);
  const data = execFileSync('convert', [file, '-depth', '8', 'rgb:-'], { maxBuffer: 64 * 1024 * 1024 });
  return { w, h, px: (x, y) => { const i = (y * w + x) * 3; return [data[i], data[i + 1], data[i + 2]]; } };
}
const lin = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const hex = c => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
const round = n => Math.round(n * 100) / 100;

function pixels(img, r, pad = 1) {
  const out = [];
  for (let y = Math.max(0, r.y - pad); y < Math.min(img.h, r.y + r.h + pad); y++)
    for (let x = Math.max(0, r.x - pad); x < Math.min(img.w, r.x + r.w + pad); x++) out.push(img.px(x, y));
  return out;
}
function median(list) {
  const sorted = [...list].sort((a, b) => lum(a) - lum(b));
  return sorted[Math.floor(sorted.length / 2)];
}
function glyph(img, r) {
  if (!r || r.w <= 0 || r.h <= 0) return null;
  const all = pixels(img, r);
  const bg = median(all);
  let fg = bg, best = 1;
  for (const p of all) { const c = contrast(p, bg); if (c > best) { best = c; fg = p; } }
  return { ratio: round(best), fg: hex(fg), bg: hex(bg) };
}
function edge(img, r) {
  if (!r) return null;
  const sides = {
    left: { at: x => [r.x + x, r.y + Math.floor(r.h / 2)], out: [r.x - 4, r.y + Math.floor(r.h / 2)] },
    right: { at: x => [r.x + r.w - 1 - x, r.y + Math.floor(r.h / 2)], out: [r.x + r.w - 1 + 4, r.y + Math.floor(r.h / 2)] },
    top: { at: y => [r.x + Math.floor(r.w / 2), r.y + y], out: [r.x + Math.floor(r.w / 2), r.y - 4] },
  };
  const result = {};
  for (const [name, s] of Object.entries(sides)) {
    const [ox, oy] = s.out;
    if (ox < 0 || oy < 0 || ox >= img.w || oy >= img.h) continue;
    const outside = img.px(ox, oy);
    let best = 1, at = outside;
    for (let d = -2; d <= 1; d++) {
      const [x, y] = s.at(d);
      const p = img.px(x, y);
      const c = contrast(p, outside);
      if (c > best) { best = c; at = p; }
    }
    const [ix, iy] = s.at(6);
    result[name] = { ratio: round(best), edge: hex(at), outside: hex(outside), surface: round(contrast(img.px(ix, iy), outside)) };
  }
  const ratios = Object.values(result).map(v => v.ratio);
  return { min: ratios.length ? Math.min(...ratios) : null, sides: result };
}

const rows = [];
for (const [name, capture] of Object.entries(report.captures || {})) {
  const file = resolve(shotsDir, `search-${report.size}-${name}.png`);
  let img;
  try { img = load(file); } catch { rows.push({ name, error: `missing ${file}` }); continue; }
  const g = capture.geometry;
  const navIcons = (g.navIcons || []).map(r => glyph(img, r)).filter(Boolean);
  rows.push({
    name,
    active: capture.style?.active,
    searchText: glyph(img, g.searchText),
    searchIcon: glyph(img, g.searchIcon),
    invitesText: glyph(img, g.invitesText),
    invitesIcon: glyph(img, g.invitesIcon),
    navIcons: navIcons.length ? Math.min(...navIcons.map(n => n.ratio)) : null,
    navDisabledIcons: (g.navDisabledIcons || []).map(r => glyph(img, r)?.ratio ?? null),
    searchEdge: edge(img, g.searchPill),
    invitesEdge: edge(img, g.invitesPill),
    navEdge: edge(img, g.navPill),
  });
}

const pass = r => !r.error
  && r.searchText?.ratio >= 4.5 && r.invitesText?.ratio >= 4.5
  && r.searchIcon?.ratio >= 3 && r.invitesIcon?.ratio >= 3 && (r.navIcons ?? 3) >= 3
  && r.searchEdge?.min >= 3 && r.invitesEdge?.min >= 3 && r.navEdge?.min >= 3;
console.log(`size ${report.size}${report.baseline ? ' (baseline)' : ''}`);
console.log('capture'.padEnd(20), 'srch-txt', 'srch-ico', 'wt-txt', 'wt-ico', 'nav-ico', 'srch-edge', 'wt-edge', 'nav-edge', 'verdict');
for (const r of rows) {
  if (r.error) { console.log(r.name.padEnd(20), r.error); continue; }
  console.log(r.name.padEnd(20), ...[r.searchText?.ratio, r.searchIcon?.ratio, r.invitesText?.ratio, r.invitesIcon?.ratio, r.navIcons, r.searchEdge?.min, r.invitesEdge?.min, r.navEdge?.min].map(v => String(v ?? '-').padStart(8)), pass(r) ? 'PASS' : 'FAIL');
}
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ size: report.size, baseline: report.baseline, rows }, null, 2));
process.exitCode = rows.every(pass) ? 0 : 1;
