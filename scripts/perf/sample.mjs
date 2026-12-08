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
const LOAD_PER_CORE = Number(process.env.PERF_LOAD_PER_CORE ?? 0.5);
if (!rootPid) { console.error('--root-pid required'); process.exit(2); }

const CLK = 100; // USER_HZ
const cores = fs.readFileSync('/proc/cpuinfo', 'utf8').split('\n').filter((l) => l.startsWith('processor')).length;
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };

function machine() {
  const la = read('/proc/loadavg').split(' ');
  const psi = read('/proc/pressure/cpu') ?? '';
  const some = /some avg10=([\d.]+) avg60=([\d.]+) avg300=([\d.]+)/.exec(psi);
  return {
    t: new Date().toISOString(), load1: +la[0], load5: +la[1], cores,
    psi_some_avg10: some ? +some[1] : null, psi_some_avg60: some ? +some[2] : null,
  };
}
const busy = (m) => (m.psi_some_avg10 != null && m.psi_some_avg10 > PSI_MAX) || m.load1 / m.cores > LOAD_PER_CORE;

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
const busySamples = [before, ...machineMid, after].filter(busy).length;
const result = {
  scenario, rootPid, durationS: duration, intervalS: interval, nSamples: samples.length,
  rssMb: { avg: avg(rss), peak: Math.max(...rss, 0), slopeMbPerHour: slope },
  procs: { avg: avg(samples.map((s) => s.procs)), peak: Math.max(...samples.map((s) => s.procs), 0) },
  cpuPct: { avg: avg(samples.map((s) => s.cpuPct)), peak: Math.max(...samples.map((s) => s.cpuPct), 0), p95: pct(samples.map((s) => s.cpuPct), 0.95) },
  wakeupsPerS: { avg: avg(samples.map((s) => s.wakeups)), peak: Math.max(...samples.map((s) => s.wakeups), 0) },
  fds: { first: samples[0]?.fds ?? null, last: samples.at(-1)?.fds ?? null, peak: Math.max(...samples.map((s) => s.fds), 0) },
  ioDelta: { readBytes: sumIo('rbytes'), writeBytes: sumIo('wbytes'), rchar: sumIo('rchar'), wchar: sumIo('wchar') },
  footprintBytes: { before: fpBefore, after: fpAfter },
  machine: { before, after, busySamples, totalMachineSamples: machineMid.length + 2,
    thresholds: { psiSomeAvg10Max: PSI_MAX, loadPerCoreMax: LOAD_PER_CORE } },
  valid: busySamples === 0,
  invalidReason: busySamples === 0 ? null : `${busySamples} machine samples exceeded busy thresholds; re-run on a quiet machine`,
  note: 'Xvfb/llvmpipe software rendering; numbers are not GPU numbers.',
};
if (out) { fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(out, JSON.stringify(result, null, 2)); }
console.log(JSON.stringify(result, null, 2));
process.exit(result.valid ? 0 : 3); // 3 = measured but discarded as busy
