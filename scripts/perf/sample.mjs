#!/usr/bin/env node
// Process-tree sampler for Prexu perf scenarios (Linux, /proc only).
//
//   node scripts/perf/sample.mjs --root-pid <pid> --duration 600 --interval 2 \
//        --scenario idle-home --out results/idle-home.json [--data-dir DIR ...]
//   node scripts/perf/sample.mjs --pid-file F [--pid-wait 900] [--app-stats F.jsonl] ...
//
// --pid-file waits for a launcher to write the root pid (the mixed-session
// driver writes it after sign-in). --app-stats reads the in-page counters the
// driver appends (live JS timers, DOM nodes, cycles). Sampling stops early if
// the root process exits; that run is recorded as incomplete and invalid.
//
// Samples the root process and all descendants (UI, WebKitWebProcess,
// WebKitNetworkProcess, ...): RSS, process count, CPU %, voluntary+involuntary
// context switches/s (idle wake-up proxy), /proc/<pid>/io bytes, FD count,
// socket FDs and timerfds (native timers).
// Records loadavg and /proc/pressure/cpu before and after, and marks the run
// `valid:false` when the machine was busy or the VM lost CPU to steal (see
// thresholds below), so a sample
// taken next to a cargo/vitest run is never mistaken for a baseline.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i < 0 ? d : args[i + 1]; };
const multi = (k) => args.flatMap((a, i) => (a === '--' + k ? [args[i + 1]] : []));
const pidFile = opt('pid-file');
const pidWait = Number(opt('pid-wait', 900));
const appStats = opt('app-stats');
const duration = Number(opt('duration', 60));
const interval = Number(opt('interval', 2));
const scenario = opt('scenario', 'unnamed');
const out = opt('out');
const dataDirs = multi('data-dir');
// A sample is "busy" if cpu PSI some avg10 exceeds this %, or 1-min load per
// core exceeds LOAD_PER_CORE. Override with env for experiments.
const PSI_MAX = Number(process.env.PERF_PSI_MAX ?? 10);
const LOAD_PER_CORE = Number(process.env.PERF_LOAD_PER_CORE ?? 0.5);
// Steal %: CPU time the hypervisor gave to other guests, from /proc/stat deltas
// between samples. Above this the VM's numbers are not comparable.
const STEAL_MAX = Number(process.env.PERF_STEAL_MAX ?? 5);
// Two classes (board decision 2026-12-08). Timing metrics (start-up, frame times): >= PSI_OK_FRACTION of
// samples with cpu PSI < PSI_MAX and average steal <= STEAL_MAX. Resource metrics (RSS, CPU time, wake-ups,
// bytes): accepted when average steal <= STEAL_MAX_RESOURCES whatever PSI says. load1 is recorded only.
const PSI_OK_FRACTION = Number(process.env.PERF_PSI_OK_FRACTION ?? 0.95);
const STEAL_MAX_RESOURCES = Number(process.env.PERF_STEAL_MAX_RESOURCES ?? 10);
if (!opt('root-pid') && !pidFile) { console.error('--root-pid or --pid-file required'); process.exit(2); }

const CLK = 100; // USER_HZ
const cores = fs.readFileSync('/proc/cpuinfo', 'utf8').split('\n').filter((l) => l.startsWith('processor')).length;
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

let rootPid = Number(opt('root-pid'));
if (!rootPid) {
  const until = Date.now() + pidWait * 1000;
  while (!rootPid && Date.now() < until) { rootPid = Number(read(pidFile)?.trim()); if (!rootPid) await sleep(1); }
  if (!rootPid) { console.error(`no pid in ${pidFile} after ${pidWait}s`); process.exit(2); }
}

// /proc/stat aggregate cpu line: user nice system idle iowait irq softirq steal.
let prevCpu = null;
function steal() {
  const f = read('/proc/stat').split('\n')[0].trim().split(/\s+/).slice(1, 9).map(Number);
  const total = f.reduce((a, b) => a + b, 0);
  const cur = { total, steal: f[7] };
  const d = prevCpu ? { total: cur.total - prevCpu.total, steal: cur.steal - prevCpu.steal } : null;
  prevCpu = cur;
  return d && d.total > 0 ? (d.steal / d.total) * 100 : null;
}

const psiOf = (r) => { const m = /some avg10=([\d.]+)/.exec(read(`/proc/pressure/${r}`) ?? ''); return m ? +m[1] : null; };
// Pressure from everything except the run itself (BAD-677). Under the low-end profile the app is pinned to
// 4 CPUs at CPUQuota=200%, and its own llvmpipe threads queue on those CPUs. That stall is the test's own
// load, yet it shows up in machine-wide /proc/pressure/cpu almost one for one with the run scope's
// cpu.pressure (measured 2026-12-11: scope 17.9/20.7/14.6 vs machine 14.8/17.6/12.3), so a heavy scenario
// such as `detail` could never pass the quiet-machine gate however quiet the VM was. lowend.sh exports
// PERF_SCOPE_CGROUP (the run's own scope); the gate then uses the SUM of cpu.pressure some avg10 over every
// cgroup that is disjoint from that scope (at each level of its path, the siblings of the next step).
// PSI "some" of disjoint groups is not additive, so the sum is an upper bound on outside pressure: the gate
// is never looser than measuring outside pressure exactly. Without the env (non-scoped runs) the machine
// value is used as before. Kernel threads in the root cgroup are not counted.
const SCOPE = process.env.PERF_SCOPE_CGROUP || null;
const cgSome = (dir) => { const m = /some avg10=([\d.]+)/.exec(read(`${dir}/cpu.pressure`) ?? ''); return m ? +m[1] : null; };
function externalPsi() {
  if (!SCOPE || !SCOPE.startsWith('/sys/fs/cgroup/')) return null;
  let cur = '/sys/fs/cgroup'; let sum = 0;
  for (const part of SCOPE.slice(cur.length).split('/').filter(Boolean)) {
    let es; try { es = fs.readdirSync(cur, { withFileTypes: true }); } catch { return null; }
    for (const e of es) if (e.isDirectory() && e.name !== part) sum += cgSome(`${cur}/${e.name}`) ?? 0;
    cur = `${cur}/${part}`;
  }
  return Math.round(sum * 100) / 100;
}
const cpuTimes = () => { const f = (read('/proc/stat') ?? '').split('\n')[0].split(/\s+/).slice(1).map(Number);
  return { total: f.slice(0, 8).reduce((a, b) => a + b, 0), steal: f[7] ?? 0 }; };
function machine() {
  const la = read('/proc/loadavg').split(' ');
  const psi = read('/proc/pressure/cpu') ?? '';
  const some = /some avg10=([\d.]+) avg60=([\d.]+) avg300=([\d.]+)/.exec(psi);
  return {
    t: new Date().toISOString(), load1: +la[0], load5: +la[1], cores,
    psi_some_avg10: some ? +some[1] : null, psi_some_avg60: some ? +some[2] : null,
    scope_psi_some_avg10: SCOPE ? cgSome(SCOPE) : null, ext_psi_some_avg10: externalPsi(),
    stealPct: steal(),
    mem_psi_some_avg10: psiOf('memory'), io_psi_some_avg10: psiOf('io'), cpu: cpuTimes(),
  };
}
// The pressure the gate judges: outside-the-run pressure when the run is scoped, else machine-wide.
// Fails closed: a scoped run whose outside pressure cannot be read counts that sample as busy.
const gatePsi = (m) => (SCOPE ? (m.ext_psi_some_avg10 ?? Infinity) : m.psi_some_avg10);
const busy = (m) => (gatePsi(m) != null && gatePsi(m) > PSI_MAX) || m.load1 / m.cores > LOAD_PER_CORE
  || (m.stealPct != null && m.stealPct > STEAL_MAX);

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
  let fds = 0, sockets = 0, timerfds = 0;
  try {
    for (const fd of fs.readdirSync(`/proc/${pid}/fd`)) {
      fds++;
      let link = ''; try { link = fs.readlinkSync(`/proc/${pid}/fd/${fd}`); } catch { continue; }
      if (link.startsWith('socket:')) sockets++;
      else if (link === 'anon_inode:[timerfd]') timerfds++;
    }
  } catch {}
  return {
    pid, name, cpu: (+f[11] + +f[12]) / CLK, rssKb: num('VmRSS'),
    pssKb: +(/^Pss:\s+(\d+)/m.exec(read(`/proc/${pid}/smaps_rollup`) ?? '')?.[1] ?? 0),
    ctx: num('voluntary_ctxt_switches') + num('nonvoluntary_ctxt_switches'),
    rbytes: ion('read_bytes'), wbytes: ion('write_bytes'), rchar: ion('rchar'), wchar: ion('wchar'), fds, sockets, timerfds, threads: num('Threads'),
  };
}

function du(dir) {
  let n = 0;
  const walk = (d) => { let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) { const p = path.join(d, e.name); try { e.isDirectory() ? walk(p) : (n += fs.lstatSync(p).size); } catch {} } };
  walk(dir); return n;
}
const footprint = () => Object.fromEntries(dataDirs.map((d) => [d, du(d)]));

const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

const before = machine(); const fpBefore = footprint();
const samples = []; const machineMid = [];
let prev = null; let prevT = Date.now(); let rootExited = false;
const ioFirst = {}; const ioLast = {}; const byProc = {};
const end = Date.now() + duration * 1000;
while (Date.now() < end) {
  if (!fs.existsSync(`/proc/${rootPid}`)) { rootExited = true; break; }
  const pids = children(); const procs = pids.map(proc).filter(Boolean); const now = Date.now();
  const cur = { rss: procs.reduce((a, p) => a + p.rssKb, 0), pss: procs.reduce((a, p) => a + p.pssKb, 0), n: procs.length, fds: procs.reduce((a, p) => a + p.fds, 0),
    sockets: procs.reduce((a, p) => a + p.sockets, 0), timerfds: procs.reduce((a, p) => a + p.timerfds, 0),
    thr: procs.reduce((a, p) => a + p.threads, 0), byName: Object.fromEntries(procs.map((p) => [`${p.name}:${p.pid}`, p])) };
  if (prev) {
    const dt = (now - prevT) / 1000; let cpu = 0, ctx = 0;
    for (const [k, p] of Object.entries(cur.byName)) { const q = prev.byName[k]; if (q) { cpu += p.cpu - q.cpu; ctx += p.ctx - q.ctx; } }
    samples.push({ t: now, rssMb: cur.rss / 1024, pssMb: cur.pss / 1024, procs: cur.n, fds: cur.fds, sockets: cur.sockets, timerfds: cur.timerfds, threads: cur.thr, cpuPct: (cpu / dt) * 100, wakeups: ctx / dt });
  }
  for (const [k, p] of Object.entries(cur.byName)) { ioFirst[k] ??= p; ioLast[k] = p; }
  // Per process name (PSS apportions shared pages; summed RSS double-counts them).
  const perName = {};
  for (const p of procs) { const e = (perName[p.name] ??= { rssKb: 0, pssKb: 0 }); e.rssKb += p.rssKb; e.pssKb += p.pssKb; }
  for (const [n, e] of Object.entries(perName)) { const a = (byProc[n] ??= { rss: [], pss: [] }); a.rss.push(e.rssKb / 1024); a.pss.push(e.pssKb / 1024); }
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
const allMachine = [before, ...machineMid, after];
const busySamples = allMachine.filter(busy).length;
const stealS = allMachine.map((m) => m.stealPct).filter((v) => v != null);
const series = (k) => ({ first: samples[0]?.[k] ?? null, last: samples.at(-1)?.[k] ?? null, peak: Math.max(...samples.map((s) => s[k]), 0) });
// In-page counters from the driver (JSONL), if any: first/last/peak per numeric key.
let app = null;
if (appStats) {
  const rows = (read(appStats) ?? '').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  app = { rows: rows.length };
  for (const k of new Set(rows.flatMap(Object.keys))) {
    if (k === 't') continue;
    const v = rows.map((r) => r[k]).filter(Number.isFinite);
    app[k] = { first: v[0] ?? null, last: v.at(-1) ?? null, peak: v.length ? Math.max(...v) : null };
  }
}
const complete = !rootExited;
const okFraction = 1 - allMachine.filter((m) => gatePsi(m) != null && gatePsi(m) >= PSI_MAX).length / allMachine.length;
const machineOkFraction = 1 - allMachine.filter((m) => m.psi_some_avg10 != null && m.psi_some_avg10 >= PSI_MAX).length / allMachine.length;
const dTotal = after.cpu.total - before.cpu.total;
const stealRun = dTotal > 0 ? ((after.cpu.steal - before.cpu.steal) / dTotal) * 100 : 0;
const validTiming = complete && okFraction >= PSI_OK_FRACTION && stealRun <= STEAL_MAX;
const validResources = complete && stealRun <= STEAL_MAX_RESOURCES;
const over = { psi: allMachine.filter((m) => gatePsi(m) != null && gatePsi(m) > PSI_MAX).length,
  load: allMachine.filter((m) => m.load1 / m.cores > LOAD_PER_CORE).length,
  steal: allMachine.filter((m) => m.stealPct != null && m.stealPct > STEAL_MAX).length };
const invalid = [];
if (okFraction < PSI_OK_FRACTION) invalid.push(`timing class: only ${(okFraction * 100).toFixed(1)}% of machine samples had ${SCOPE ? 'outside-the-run' : 'machine'} cpu PSI some avg10 < ${PSI_MAX}% (need ${PSI_OK_FRACTION * 100}%)`);
if (stealRun > STEAL_MAX) invalid.push(`timing class: cpu steal averaged ${stealRun.toFixed(2)}% (max ${STEAL_MAX}%)`);
if (stealRun > STEAL_MAX_RESOURCES) invalid.push(`resource class: cpu steal averaged ${stealRun.toFixed(2)}% (max ${STEAL_MAX_RESOURCES}%)`);
if (!complete) invalid.push('root process exited before the sampling duration ended');
const result = {
  scenario, rootPid, durationS: duration, intervalS: interval, nSamples: samples.length,
  pssMb: { avg: avg(samples.map((s) => s.pssMb)), peak: Math.max(...samples.map((s) => s.pssMb), 0) },
  perProcessMb: Object.fromEntries(Object.entries(byProc).map(([n, a]) => [n, { rssAvg: avg(a.rss), rssPeak: Math.max(...a.rss), pssAvg: avg(a.pss), pssPeak: Math.max(...a.pss), samples: a.rss.length }])),
  rssMb: { avg: avg(rss), peak: Math.max(...rss, 0), slopeMbPerHour: slope },
  procs: { avg: avg(samples.map((s) => s.procs)), peak: Math.max(...samples.map((s) => s.procs), 0) },
  cpuPct: { avg: avg(samples.map((s) => s.cpuPct)), peak: Math.max(...samples.map((s) => s.cpuPct), 0), p95: pct(samples.map((s) => s.cpuPct), 0.95) },
  wakeupsPerS: { avg: avg(samples.map((s) => s.wakeups)), peak: Math.max(...samples.map((s) => s.wakeups), 0) },
  fds: series('fds'), sockets: series('sockets'), timerfds: series('timerfds'), threads: series('threads'),
  app,
  ioDelta: { readBytes: sumIo('rbytes'), writeBytes: sumIo('wbytes'), rchar: sumIo('rchar'), wchar: sumIo('wchar') },
  footprintBytes: { before: fpBefore, after: fpAfter },
  steal: { avgPct: avg(stealS), peakPct: stealS.length ? Math.max(...stealS) : null, maxPct: STEAL_MAX,
    samplesOver: stealS.filter((v) => v > STEAL_MAX).length, runPct: stealRun },
  machine: { before, after, busySamples, busyBy: over, totalMachineSamples: allMachine.length, psiOkFraction: okFraction, psiGate: SCOPE ? 'outside-run (sum of cgroups disjoint from the run scope)' : 'machine', psiScope: SCOPE, machinePsiOkFraction: machineOkFraction, stealPct: stealRun,
    load1: { avg: avg(allMachine.map((m) => m.load1)), max: Math.max(...allMachine.map((m) => m.load1)) },
    memPsiSomeAvg10Max: Math.max(...allMachine.map((m) => m.mem_psi_some_avg10 ?? 0)), ioPsiSomeAvg10Max: Math.max(...allMachine.map((m) => m.io_psi_some_avg10 ?? 0)),
    thresholds: { psiSomeAvg10Max: PSI_MAX, psiOkFraction: PSI_OK_FRACTION, stealPctMax: STEAL_MAX, stealPctMaxResources: STEAL_MAX_RESOURCES, load1: 'recorded only' } },
  machineSamples: allMachine.map(({ t, load1, psi_some_avg10, scope_psi_some_avg10, ext_psi_some_avg10, mem_psi_some_avg10, io_psi_some_avg10, stealPct }) => ({ t, load1, psi_some_avg10, scope_psi_some_avg10, ext_psi_some_avg10, mem_psi_some_avg10, io_psi_some_avg10, stealPct })),
  complete, sampledS: samples.length > 1 ? (samples.at(-1).t - samples[0].t) / 1000 : 0,
  valid: validTiming, validTiming, validResources,
  invalidReason: invalid.length ? invalid.join('; ') : null,
  note: 'Xvfb/llvmpipe software rendering; numbers are not GPU numbers.',
};
if (out) { fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(out, JSON.stringify(result, null, 2)); }
console.log(JSON.stringify(result, null, 2));
process.exit(result.validResources ? 0 : 3); // 3 = measured but discarded (busy machine, steal, or root exited)
