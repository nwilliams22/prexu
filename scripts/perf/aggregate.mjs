#!/usr/bin/env node
// Aggregate repeated scenario runs: node scripts/perf/aggregate.mjs <dir-with-run*.json> [--out file.json]
// Uses only valid runs. Reports median and spread ((max-min)/median); spread > 20% => indicative.
import fs from 'node:fs';
import path from 'node:path';
const dir = process.argv[2];
const outI = process.argv.indexOf('--out');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } };
// run<i>-frames.json (scenarios.mjs --frames) is attached to its run as r.frames.
const runs = fs.readdirSync(dir).filter((f) => /^run\d+\.json$/.test(f)).sort().map((f) => ({ f, r: { ...readJson(f), frames: readJson(f.replace('.json', '-frames.json')) } }));
const cls = process.argv.includes('--timing') ? 'timing' : 'resources'; // resources: steal<=10%; timing: strict PSI+steal<=5%
const valid = runs.filter((x) => (cls === 'timing' ? x.r.valid : (x.r.validResources ?? (x.r.machine.stealPct <= 10))));
const med = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
const metrics = {
  'rssMb.avg': (r) => r.rssMb.avg, 'rssMb.peak': (r) => r.rssMb.peak, 'pssMb.avg': (r) => r.pssMb?.avg, 'pssMb.peak': (r) => r.pssMb?.peak, 'procs.peak': (r) => r.procs.peak,
  'cpuPct.avg': (r) => r.cpuPct.avg, 'cpuPct.peak': (r) => r.cpuPct.peak, 'wakeupsPerS.avg': (r) => r.wakeupsPerS.avg,
  'frames.fpsActive': (r) => r.frames?.fpsActive, 'frames.p50Ms': (r) => r.frames?.frameMs.p50, 'frames.p95Ms': (r) => r.frames?.frameMs.p95,
  'frames.p99Ms': (r) => r.frames?.frameMs.p99, 'frames.over33Pct': (r) => r.frames?.slowPct.over33_3,
  'mpv.renderMsP95': (r) => r.frames?.mpv?.renderMsP95Median, 'mpv.frameDrops': (r) => r.frames?.mpv?.frameDrops,
  'io.rchar': (r) => r.ioDelta.rchar, 'io.wchar': (r) => r.ioDelta.wchar, 'fds.peak': (r) => r.fds.peak,
};
const out = { dir, gateClass: cls, runs: runs.map((x) => ({ file: x.f, valid: x.r.valid, invalidReason: x.r.invalidReason })), nValid: valid.length, metrics: {} };
for (const [k, fn] of Object.entries(metrics)) {
  const v = valid.map((x) => fn(x.r)).filter((x) => x != null);
  const m = med(v); const spread = m ? (Math.max(...v) - Math.min(...v)) / m : null;
  out.metrics[k] = { values: v, median: m, spreadPct: spread == null ? null : spread * 100, indicative: spread != null && spread > 0.2 };
}
out.note = valid.length < 3 ? `only ${valid.length} valid run(s); fewer than 3 => indicative` : 'ok';
const s = JSON.stringify(out, null, 2);
if (outI > 0) fs.writeFileSync(process.argv[outI + 1], s);
console.log(s);
