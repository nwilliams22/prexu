#!/usr/bin/env node
/**
 * Measure WCAG contrast of the Home hero label and title over the real hero
 * art (prexu-dy1a). Reads a PREXU_JOURNEY_HOME=1 report and its screenshots:
 *
 *   node scripts/real-journeys/measure-hero-contrast.mjs REPORT.json SHOTS_DIR [--json OUT]
 *
 * home-driver.js captures every hero slide in dark and light twice: as shown,
 * and "-bare" with the label and title transparent. Here, for each text, the
 * text colour is compared with every pixel of the bare capture inside the
 * text's glyph box, i.e. the art and scrim the glyphs actually sit on. The
 * worst pixel ("min") and the 5th percentile are reported. AA is 4.5:1, or
 * 3:1 for large text (>= 24px, or >= 18.66px bold).
 *
 * Exit 1 when any stable pair is below AA, 2 on bad input. A pair whose slide
 * changed between the two captures is reported as "not verified".
 * Needs ImageMagick's `convert` to decode PNG; devicePixelRatio must be 1.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const [reportPath, shotsDir, ...rest] = process.argv.slice(2);
if (!reportPath || !shotsDir) {
  console.error('usage: measure-hero-contrast.mjs REPORT.json SHOTS_DIR [--json OUT]');
  process.exit(2);
}
const jsonOut = rest[0] === '--json' ? rest[1] : null;
const full = JSON.parse(readFileSync(reportPath, 'utf8'));
const report = full.effectsReport ?? full;
if (!Array.isArray(report.heroText) || !report.heroText.length) {
  console.error('report has no heroText captures (run the home journey from this revision)');
  process.exit(2);
}
if (report.dpr && report.dpr !== 1) throw new Error(`devicePixelRatio ${report.dpr} not supported`);

function load(file) {
  const [w, h] = execFileSync('identify', ['-format', '%w %h', file], { encoding: 'utf8' }).trim().split(' ').map(Number);
  const data = execFileSync('convert', [file, '-depth', '8', 'rgb:-'], { maxBuffer: 64 * 1024 * 1024 });
  return { w, h, px: (x, y) => { const i = (y * w + x) * 3; return [data[i], data[i + 1], data[i + 2]]; } };
}
const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a, b) => { const [x, y] = [a, b].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const round = n => Math.round(n * 100) / 100;
const rgb = css => { const m = css.match(/[\d.]+/g)?.map(Number); if (!m || m.length < 3) throw new Error(`colour ${css}`); return css.startsWith('color(') ? m.slice(0, 3).map(v => v * 255) : m.slice(0, 3); };
const large = (size, weight) => size >= 24 || (size >= 18.66 && weight >= 700);

const rows = [];
for (const entry of report.heroText) {
  const file = resolve(shotsDir, `shell-${report.size}-${entry.shot}-bare.png`);
  const img = load(file);
  for (const t of entry.text) {
    const fg = lum(rgb(t.color));
    const { x, y, w, h } = t.box;
    const list = [];
    for (let py = Math.max(0, y); py < Math.min(img.h, y + h); py++)
      for (let px = Math.max(0, x); px < Math.min(img.w, x + w); px++) list.push(ratio(fg, lum(img.px(px, py))));
    list.sort((a, b) => a - b);
    const size = parseFloat(t.fontSize), weight = Number(t.fontWeight);
    const need = large(size, weight) ? 3 : 4.5;
    const min = round(list[0]);
    rows.push({ size: report.size, theme: entry.theme, slide: entry.slide, role: t.role, text: t.text, color: t.color,
      font: `${t.fontSize} ${t.fontWeight}`, need, min, p5: round(list[Math.floor(list.length * 0.05)]),
      verdict: !entry.stable ? 'not verified' : min >= need ? 'pass' : 'fail' });
  }
}
for (const r of rows) console.log(`${r.size} ${r.theme.padEnd(5)} slide ${String(r.slide).padStart(2)} ${r.role.padEnd(5)} need ${r.need} min ${r.min.toFixed(2)} p5 ${r.p5.toFixed(2)} ${r.verdict}  ${r.text}`);
const worst = {};
for (const r of rows.filter(r => r.verdict !== 'not verified')) {
  const k = `${r.theme} ${r.role}`;
  if (!worst[k] || r.min < worst[k].min) worst[k] = r;
}
console.log('\nworst per theme and role:');
for (const [k, r] of Object.entries(worst)) console.log(`  ${k.padEnd(12)} ${r.min.toFixed(2)}:1 (need ${r.need}, slide ${r.slide}, ${r.color})`);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ size: report.size, rows, worst }, null, 2));
process.exit(rows.some(r => r.verdict === 'fail') ? 1 : 0);
