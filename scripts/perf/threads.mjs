#!/usr/bin/env node
// Per-process / per-thread CPU over a window: node threads.mjs --root-pid P --duration S --out file.json
import fs from 'node:fs';
const a = process.argv; const opt = (k, d) => { const i = a.indexOf('--' + k); return i < 0 ? d : a[i + 1]; };
const root = Number(opt('root-pid')); const dur = Number(opt('duration', 60)); const out = opt('out');
const rd = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
function tree(r) { const all = fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x)); const kids = {};
  for (const p of all) { const s = rd(`/proc/${p}/stat`); if (!s) continue; const pp = +s.slice(s.lastIndexOf(')') + 2).split(' ')[1]; (kids[pp] ??= []).push(+p); }
  const o = [r], q = [r]; while (q.length) for (const c of kids[q.shift()] ?? []) { o.push(c); q.push(c); } return o; }
function snap() { const m = new Map(); for (const p of tree(root)) { const comm = (rd(`/proc/${p}/comm`) ?? '').trim();
  const cmd = (rd(`/proc/${p}/cmdline`) ?? '').split('\0')[0].split('/').pop();
  for (const t of fs.existsSync(`/proc/${p}/task`) ? fs.readdirSync(`/proc/${p}/task`) : []) { const s = rd(`/proc/${p}/task/${t}/stat`); if (!s) continue;
    const f = s.slice(s.lastIndexOf(')') + 2).split(' '); const tn = (rd(`/proc/${p}/task/${t}/comm`) ?? '').trim();
    const st = rd(`/proc/${p}/task/${t}/status`) ?? ''; const cs = +(/voluntary_ctxt_switches:\s+(\d+)/.exec(st)?.[1] ?? 0) + +(/nonvoluntary_ctxt_switches:\s+(\d+)/.exec(st)?.[1] ?? 0);
    m.set(`${p}/${t}`, { pid: p, proc: cmd || comm, thread: tn, ticks: +f[11] + +f[12], cs }); } } return m; }
const t0 = Date.now(); const A = snap(); await new Promise((r) => setTimeout(r, dur * 1000)); const B = snap(); const secs = (Date.now() - t0) / 1000;
const rows = []; for (const [k, b] of B) { const x = A.get(k); if (!x) continue; rows.push({ pid: b.pid, proc: b.proc, thread: b.thread, cpuPct: (b.ticks - x.ticks) / 100 / secs * 100, ctxPerS: (b.cs - x.cs) / secs }); }
const byProc = {}; for (const r of rows) { const e = (byProc[`${r.proc}:${r.pid}`] ??= { cpuPct: 0, ctxPerS: 0 }); e.cpuPct += r.cpuPct; e.ctxPerS += r.ctxPerS; }
rows.sort((p, q) => q.cpuPct - p.cpuPct);
const res = { windowS: secs, byProcess: byProc, topThreads: rows.slice(0, 15), psi: rd('/proc/pressure/cpu')?.split('\n')[0] };
if (out) fs.writeFileSync(out, JSON.stringify(res, null, 2)); console.log(JSON.stringify(res, null, 2));
