#!/usr/bin/env node
// Headless runtime regression gate (BAD-643, bead prexu-wl3b.4). Run it through gate-headless.sh, which applies the
// low-end cgroup profile (4 CPUs, CPUQuota=200%, MemoryMax=3G) when the host allows it.
//
//   node scripts/perf/headless-gate.mjs [--profile signedOut|qaHome] [--runs 3] [--settle 20] [--duration 60] [--out DIR]
//
// signedOut (GitHub CI, no credential): fresh profile, release app, Xvfb software GL, sign-in screen.
// qaHome (lab only, needs PREXU_QA_PLEX_AUTH and the QA Plex server): sign in, cold relaunch, Home, then the Movies grid.
// Each run: cold-start timings, then idle CPU / RSS / PSS sampled from /proc for --duration seconds after --settle.
// The gate compares the MEDIAN of --runs runs with scripts/perf/budgets.json `headless.<profile>`; exit 1 on a miss.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { startSession, sleep } from './session.mjs';
import { BUDGETS, limitOf } from './check-size.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i < 0 ? d : args[i + 1]; };
const profile = opt('profile', 'signedOut');
const runs = Number(opt('runs', 3)), settle = Number(opt('settle', 20)), duration = Number(opt('duration', 60));
const outDir = opt('out', 'perf-gate'); mkdirSync(outDir, { recursive: true });
const budgets = JSON.parse(readFileSync(opt('budgets', BUDGETS), 'utf8')).headless;
if (!budgets[profile]) { console.error(`no headless budget for profile ${profile}`); process.exit(2); }

export const median = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };

function cgroupInfo() {
  const cg = '/sys/fs/cgroup' + readFileSync('/proc/self/cgroup', 'utf8').trim().split(':').at(-1);
  const one = (f) => { try { return readFileSync(`${cg}/${f}`, 'utf8').trim(); } catch { return null; } };
  return { path: cg.replace('/sys/fs/cgroup', ''), cpuMax: one('cpu.max'), memoryMax: one('memory.max'), memoryPeakBytes: Number(one('memory.peak')) || null,
    memoryEvents: one('memory.events'), nproc: Number(spawnSync('nproc', { encoding: 'utf8' }).stdout.trim()) };
}

async function oneRun(i) {
  const s = await startSession({ login: profile === 'qaHome' });
  const shot = `${s.root}/f.png`;
  const hash = () => { s.shot(shot); try { return createHash('md5').update(readFileSync(shot)).digest('hex'); } catch { return null; } };
  try {
    if (profile === 'qaHome') {
      await s.windowId(); await sleep(2500);
      s.x('xdotool', 'mousemove', '800', '596', 'click', '1');           // "Sign in with Plex"
      for (let k = 0; k < 60 && !s.linked; k++) await sleep(500);
      if (!s.linked) throw new Error('PIN never linked');
      await sleep(8000);
      await s.relaunch();                                                 // cold start with a stored session
    }
    // Cold start: window mapped, app_ready logged, screen settled (differs from the first frame, then unchanged x3 at 500 ms).
    const w = await s.windowId(); const windowMs = w ? Date.now() - s.t0 : null;
    let readyMs = null, first = null, last = null, same = 0, settledMs = null;
    for (let k = 0; k < 240 && settledMs == null; k++) {
      if (readyMs == null && /app_ready/.test(readFileSync(`${s.root}/app.log`, 'utf8'))) readyMs = Date.now() - s.t0;
      const h = hash(); first ??= h;
      if (h && h !== first && h === last) { if (++same >= 3) settledMs = Date.now() - s.t0 - 1500; } else same = 0;
      last = h; await sleep(500);
    }
    s.shot(`${outDir}/run${i}-start.png`);
    if (settledMs == null) throw new Error('first screen never settled');
    const pid = s.appPid(); if (!pid) throw new Error('app pid not found');
    // Idle CPU, RSS (3 processes), PSS and web-process RSS over `duration` seconds, after `settle` seconds.
    const sample = async (label) => {
      await sleep(settle * 1000);
      const json = `${outDir}/run${i}-${label}.json`;
      spawnSync('node', ['scripts/perf/sample.mjs', '--root-pid', String(pid), '--duration', String(duration), '--interval', '1',
        '--scenario', `gate-${profile}-${label}`, '--out', json], { stdio: ['ignore', 'ignore', 'inherit'] });
      const smp = JSON.parse(readFileSync(json, 'utf8'));
      if (smp.complete === false) throw new Error(`app exited while sampling ${label}`);
      const web = Object.entries(smp.perProcessMb || {}).find(([n]) => /WebKitWeb/.test(n))?.[1];
      return { idleCpuPct: smp.cpuPct.avg, rssMb: smp.rssMb.avg, pssMb: smp.pssMb?.avg ?? null, webRssMb: web?.rssAvg ?? null,
        webPssMb: web?.pssAvg ?? null, stealPct: smp.machine?.stealPct ?? null };
    };
    const out = { run: i, windowMs, appReadyMs: readyMs, settledMs, ...(await sample('start')) };
    if (profile === 'qaHome') {                                           // Movies grid: film icon in the collapsed rail
      s.x('xdotool', 'mousemove', '198', '484', 'click', '1'); await sleep(8000); s.shot(`${outDir}/run${i}-movies.png`);
      const m = await sample('movies');
      Object.assign(out, { moviesRssMb: m.rssMb, moviesPssMb: m.pssMb, moviesWebRssMb: m.webRssMb, moviesCpuPct: m.idleCpuPct });
    }
    return out;
  } finally { await s.stop(); }
}

// A run that throws (Xvfb, window or sign-in setup) is retried, at most 2 extra attempts in total, and the
// failure is printed. Budgets are only judged on completed runs; fewer than `runs` completed runs fails the gate.
const results = [], setupFailures = [];
for (let i = 1, extra = 0; results.length < runs; i++) {
  try { const r = await oneRun(i); results.push(r); console.log(JSON.stringify(r)); }
  catch (e) {
    console.log(`run ${i} FAILED (setup, not a budget): ${e.message}`); setupFailures.push({ run: i, error: e.message });
    if (++extra > 2) { results.push({ run: i, error: e.message }); break; }
  }
}
const cg = cgroupInfo();
const constrained = cg.cpuMax === '200000 100000';
const b = budgets[profile];
// Unconstrained host: scale each limit by the BAD-674 unconstrained/low-end ratio for that metric (budgets.json).
const scale = (k) => (constrained ? 1 : (b.unconstrainedScale?.[k] ?? 1));
const lines = []; let ok = results.every((r) => !r.error);
if (!ok) lines.push(`FAIL only ${results.filter((r) => !r.error).length}/${runs} runs completed (${setupFailures.length} setup failures)`);
else if (setupFailures.length) lines.push(`INFO ${setupFailures.length} setup failure(s) retried: ${setupFailures.map((f) => f.error).join('; ')}`);
const summary = {};
for (const [k, bud] of Object.entries(b.metrics)) {
  const m = median(results.map((r) => r[k]));
  const limit = limitOf(bud) * scale(k);
  const pass = m != null && m <= limit; ok &&= pass;
  summary[k] = { median: m, values: results.map((r) => r[k]), baseline: bud.measured, limit };
  lines.push(`${pass ? 'PASS' : 'FAIL'} ${k}: median ${m == null ? 'n/a' : +m.toFixed(2)} [${summary[k].values.map((v) => (v == null ? 'n/a' : +v.toFixed(2))).join(', ')}]` +
    ` (baseline ${bud.measured}, limit ${+limit.toFixed(2)} = +${bud.marginPct}%${scale(k) !== 1 ? ` x${scale(k)} unconstrained` : ''})`);
}
for (const k of b.reportOnly || []) lines.push(`INFO ${k}: median ${+(median(results.map((r) => r[k])) ?? NaN).toFixed(2)} (reported, not gated)`);
const report = { profile, runs, settle, duration, constrained, cgroup: cg, results, setupFailures, summary, ok };
writeFileSync(`${outDir}/headless-gate.json`, JSON.stringify(report, null, 2));
console.log(`profile ${profile}; cgroup ${cg.path} cpu.max=${cg.cpuMax} memory.max=${cg.memoryMax} nproc=${cg.nproc} ` +
  (constrained ? '(low-end profile applied)' : '(NOT constrained: limits scaled by budgets.json unconstrainedScale)'));
console.log(lines.join('\n'));
if (!ok) console.log('Headless budget missed. If the change is intended, update scripts/perf/budgets.json and docs/performance.md together.');
process.exit(ok ? 0 : 1);
