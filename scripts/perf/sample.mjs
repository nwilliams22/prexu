#!/usr/bin/env node
// Process-tree sampler for Prexu perf scenarios (Linux, /proc only).
//
//   node scripts/perf/sample.mjs --root-pid <pid> --duration 600 --interval 2 \
//        --scenario idle-home --out results/idle-home.json [--data-dir DIR ...]
//
// Samples the root process and all descendants (UI, WebKitWebProcess,
// WebKitNetworkProcess, ...): RSS, process count, CPU %, voluntary+involuntary
// context switches/s (idle wake-up proxy), /proc/<pid>/io bytes, FD count.
// Records loadavg and /proc/pressure/cpu before and after, and marks the run
// `valid:false` when the machine was busy (see thresholds below), so a sample
// taken next to a cargo/vitest run is never mistaken for a baseline.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i < 0 ? d : args[i + 1]; };
const multi = (k) => args.flatMap((a, i) => (a === '--' + k ? [args[i + 1]] : []));
const rootPid = Number(opt('root-pid'));
const duration = Number(opt('duration', 60));
const interval = Number(opt('interval', 2));
const scenario = opt('scenario', 'unnamed');
const out = opt('out');
const dataDirs = multi('data-dir');
// A sample is "busy" if cpu PSI some avg10 exceeds this %, or 1-min load per
// core exceeds LOAD_PER_CORE. Override with env for experiments.
const PSI_MAX = Number(process.env.PERF_PSI_MAX ?? 10);
// Validity: >= PSI_OK_FRACTION of machine samples must have cpu PSI some avg10 < PSI_MAX,
// and average CPU steal over the run must be <= STEAL_MAX %. load1 is recorded, never gated
// (it counts the app under test, Xvfb/llvmpipe and idle-priority work).
const PSI_OK_FRACTION = Number(process.env.PERF_PSI_OK_FRACTION ?? 0.95);
const STEAL_MAX = Number(process.env.PERF_STEAL_MAX ?? 5);
// Two classes (board decision 2026-12-08): resource metrics (RSS, CPU time, wake-ups, bytes) are
// accepted when steal <= STEAL_MAX_RESOURCES whatever PSI says; timing metrics (start-up, frame
// times) need the strict gate above.
const STEAL_MAX_RESOURCES = Number(process.env.PERF_STEAL_MAX_RESOURCES ?? 10);
if (!rootPid) { console.error('--root-pid required'); process.exit(2); }

const CLK = 100; // USER_HZ
const cores = fs.readFileSync('/proc/cpuinfo', 'utf8').split('\n').filter((l) => l.startsWith('processor')).length;
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };

const psiOf = (r) => { const m = /some avg10=([\d.]+)/.exec(read(`/proc/pressure/${r}`) ?? ''); return m ? +m[1] : null; };
const cpuTimes = () => { const f = (read('/proc/stat') ?? '').split('\n')[0].split(/\s+/).slice(1).map(Number);
  return { total: f.slice(0, 8).reduce((a, b) => a + b, 0), steal: f[7] ?? 0 }; };
function machine() {
  const la = read('/proc/loadavg').split(' ');
  const some = /some avg10=([\d.]+) avg60=([\d.]+) avg300=([\d.]+)/.exec(read('/proc/pressure/cpu') ?? '');
  return {
    t: new Date().toISOString(), load1: +la[0], load5: +la[1], cores,
    psi_some_avg10: some ? +some[1] : null, psi_some_avg60: some ? +some[2] : null,
    mem_psi_some_avg10: psiOf('memory'), io_psi_some_avg10: psiOf('io'), cpu: cpuTimes(),
  };
}
const busy = (m) => m.psi_some_avg10 != null && m.psi_some_avg10 >= PSI_MAX;

function children() {
  const map = new Map(); // ppid -> [pid]
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    const s = read(`/proc/${d}/stat`); if (!s) continue;
    const rest = s.slice(s.lastIndexOf(')') + 2).split(' ');
    const ppid = +rest[1];
    (map.get(ppid) ?? map.set(ppid, []).get(ppid)).push(+d);
  }
  const all = []; const q = [rootPid];
  while (q.length) { const p = q.pop(); if (!fs.existsSync(`/proc/${p}`)) continue; all.push(p); q.push(...(map.get(p) ?? [])); }
  return all;
}

function proc(pid) {
  const s = read(`/proc/${pid}/stat`); if (!s) return null;
  const name = s.slice(s.indexOf('(') + 1, s.lastIndexOf(')'));
  const f = s.slice(s.lastIndexOf(')') + 2).split(' ');
  const st = read(`/proc/${pid}/status`) ?? '';
  const num = (k) => +(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(st)?.[1] ?? 0);
  const io = read(`/proc/${pid}/io`) ?? '';
  const ion = (k) => +(new RegExp(`^${k}: (\\d+)`, 'm').exec(io)?.[1] ?? 0);
  let fds = 0; try { fds = fs.readdirSync(`/proc/${pid}/fd`).length; } catch {}
  return {
    pid, name, cpu: (+f[11] + +f[12]) / CLK, rssKb: num('VmRSS'),
    ctx: num('voluntary_ctxt_switches') + num('nonvoluntary_ctxt_switches'),
    rbytes: ion('read_bytes'), wbytes: ion('write_bytes'), rchar: ion('rchar'), wchar: ion('wchar'), fds, threads: num('Threads'),
  };
}

function du(dir) {
  let n = 0;
  const walk = (d) => { let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) { const p = path.join(d, e.name); try { e.isDirectory() ? walk(p) : (n += fs.lstatSync(p).size); } catch {} } };
  walk(dir); return n;
}
const footprint = () => Object.fromEntries(dataDirs.map((d) => [d, du(d)]));

const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

const before = machine(); const fpBefore = footprint();
const samples = []; const machineMid = [];
let prev = null; let prevT = Date.now();
const ioFirst = {}; const ioLast = {};
const end = Date.now() + duration * 1000;
while (Date.now() < end) {
  const pids = children(); const procs = pids.map(proc).filter(Boolean); const now = Date.now();
  const cur = { rss: procs.reduce((a, p) => a + p.rssKb, 0), n: procs.length, fds: procs.reduce((a, p) => a + p.fds, 0),
    thr: procs.reduce((a, p) => a + p.threads, 0), byName: Object.fromEntries(procs.map((p) => [`${p.name}:${p.pid}`, p])) };
  if (prev) {
    const dt = (now - prevT) / 1000; let cpu = 0, ctx = 0;
    for (const [k, p] of Object.entries(cur.byName)) { const q = prev.byName[k]; if (q) { cpu += p.cpu - q.cpu; ctx += p.ctx - q.ctx; } }
    samples.push({ t: now, rssMb: cur.rss / 1024, procs: cur.n, fds: cur.fds, threads: cur.thr, cpuPct: (cpu / dt) * 100, wakeups: ctx / dt });
  }
  for (const [k, p] of Object.entries(cur.byName)) { ioFirst[k] ??= p; ioLast[k] = p; }
  machineMid.push(machine());
  prev = cur; prevT = now; await sleep(interval);
}
const after = machine(); const fpAfter = footprint();
// Delta over the run, including processes that exited (last seen minus first seen).
const sumIo = (k) => Object.keys(ioLast).reduce((a, n) => a + (ioLast[n][k] - ioFirst[n][k]), 0);
const rss = samples.map((s) => s.rssMb);
// RSS slope in MB/hour by least squares over the run (leak indicator).
let slope = null;
if (samples.length > 2) {
  const x = samples.map((s) => (s.t - samples[0].t) / 3.6e6); const mx = avg(x), my = avg(rss);
  slope = x.reduce((a, xi, i) => a + (xi - mx) * (rss[i] - my), 0) / (x.reduce((a, xi) => a + (xi - mx) ** 2, 0) || 1);
}
const allM = [before, ...machineMid, after];
const busySamples = allM.filter(busy).length;
const okFraction = 1 - busySamples / allM.length;
const stealPct = (after.cpu.total - before.cpu.total) > 0 ? ((after.cpu.steal - before.cpu.steal) / (after.cpu.total - before.cpu.total)) * 100 : 0;
const valid = okFraction >= PSI_OK_FRACTION && stealPct <= STEAL_MAX; // timing class
const validResources = stealPct <= STEAL_MAX_RESOURCES;
const mx = (k) => Math.max(...allM.map((m) => m[k] ?? 0));
const reasons = [];
if (okFraction < PSI_OK_FRACTION) reasons.push(`only ${(okFraction * 100).toFixed(1)}% of machine samples had cpu PSI some avg10 < ${PSI_MAX}% (need ${PSI_OK_FRACTION * 100}%)`);
if (stealPct > STEAL_MAX) reasons.push(`cpu steal averaged ${stealPct.toFixed(2)}% (max ${STEAL_MAX}%)`);
const result = {
  scenario, rootPid, durationS: duration, intervalS: interval, nSamples: samples.length,
  rssMb: { avg: avg(rss), peak: Math.max(...rss, 0), slopeMbPerHour: slope },
  procs: { avg: avg(samples.map((s) => s.procs)), peak: Math.max(...samples.map((s) => s.procs), 0) },
  cpuPct: { avg: avg(samples.map((s) => s.cpuPct)), peak: Math.max(...samples.map((s) => s.cpuPct), 0), p95: pct(samples.map((s) => s.cpuPct), 0.95) },
  wakeupsPerS: { avg: avg(samples.map((s) => s.wakeups)), peak: Math.max(...samples.map((s) => s.wakeups), 0) },
  fds: { first: samples[0]?.fds ?? null, last: samples.at(-1)?.fds ?? null, peak: Math.max(...samples.map((s) => s.fds), 0) },
  ioDelta: { readBytes: sumIo('rbytes'), writeBytes: sumIo('wbytes'), rchar: sumIo('rchar'), wchar: sumIo('wchar') },
  footprintBytes: { before: fpBefore, after: fpAfter },
  machine: { before, after, busySamples, totalMachineSamples: allM.length, psiOkFraction: okFraction, stealPct,
    load1: { avg: avg(allM.map((m) => m.load1)), max: mx('load1') },
    cpuPsiSomeAvg10: { avg: avg(allM.map((m) => m.psi_some_avg10 ?? 0)), max: mx('psi_some_avg10') },
    memPsiSomeAvg10Max: mx('mem_psi_some_avg10'), ioPsiSomeAvg10Max: mx('io_psi_some_avg10'),
    thresholds: { psiSomeAvg10Max: PSI_MAX, psiOkFraction: PSI_OK_FRACTION, stealPctMax: STEAL_MAX, stealPctMaxResources: STEAL_MAX_RESOURCES, load1: 'recorded only' } },
  machineSamples: allM.map(({ t, load1, psi_some_avg10, mem_psi_some_avg10, io_psi_some_avg10 }) => ({ t, load1, psi_some_avg10, mem_psi_some_avg10, io_psi_some_avg10 })),
  valid, validTiming: valid, validResources,
  invalidReason: reasons.length ? reasons.join('; ') : null,
  note: 'Xvfb/llvmpipe software rendering; numbers are not GPU numbers.',
};
if (out) { fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(out, JSON.stringify(result, null, 2)); }
console.log(JSON.stringify(result, null, 2));
process.exit(result.validResources ? 0 : 3); // 3 = measured but discarded as busy
