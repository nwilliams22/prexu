#!/usr/bin/env python3
"""macOS process sampler for the Prexu perf baseline (runs inside the Mac VM).
Usage: macos-sample.py SCENARIO DURATION_S INTERVAL_S OUT.json [PID,PID,...]
Counts prexu plus the com.apple.WebKit.{WebContent,GPU,Networking} XPC services
(launchd children, not descendants, so matched by name). Pass the pid list
(prexu + its three WebKit services, from `ps`) when other WebKit processes exist. CPU is % of one core from cputime deltas."""
import json, subprocess, sys, time, os


def cpu_s(t):
    s = 0.0
    for x in t.split(':'):
        s = s * 60 + float(x)
    return s


ONLY = set(map(int, sys.argv[5].split(','))) if len(sys.argv) > 5 else None


def snap():
    out = subprocess.run(['ps', '-axo', 'pid=,rss=,cputime=,command='], capture_output=True, text=True).stdout
    r = {}
    for l in out.splitlines():
        f = l.split(None, 3)
        if len(f) < 4:
            continue
        c = f[3]
        if ONLY is not None and int(f[0]) not in ONLY:
            continue
        if '/Prexu.app/Contents/MacOS/prexu' in c:
            k = 'prexu'
        elif 'com.apple.WebKit.WebContent' in c:
            k = 'webcontent'
        elif 'com.apple.WebKit.GPU' in c:
            k = 'gpu'
        elif 'com.apple.WebKit.Networking' in c:
            k = 'networking'
        else:
            continue
        r[int(f[0])] = (k, int(f[1]) / 1024, cpu_s(f[2]))
    return r


def netbytes():
    for l in subprocess.run(['netstat', '-ib'], capture_output=True, text=True).stdout.splitlines():
        f = l.split()
        if f and f[0] == 'en0' and '<Link#' in l:
            return int(f[-5]), int(f[-2])
    return 0, 0


def du(d):
    d = os.path.expanduser(d)
    if not os.path.exists(d):
        return 0
    return round(int(subprocess.run(['du', '-sk', d], capture_output=True, text=True).stdout.split()[0]) / 1024, 2)


scen, dur, iv, outp = sys.argv[1], int(sys.argv[2]), float(sys.argv[3]), sys.argv[4]
dirs = ['~/Library/Application Support/com.prexu.client', '~/Library/Caches/com.prexu.client', '~/Library/WebKit/com.prexu.client']
d0 = {d: du(d) for d in dirs}
n0 = netbytes()
samples = []
prev = prevt = None
t0 = time.time()
while time.time() - t0 < dur:
    now = time.time()
    s = snap()
    rss = sum(v[1] for v in s.values())
    cpu = None
    if prev is not None:
        cpu = 100 * sum(v[2] - prev[p][2] for p, v in s.items() if p in prev) / (now - prevt)
    kinds = {}
    for v in s.values():
        kinds[v[0]] = kinds.get(v[0], 0) + v[1]
    samples.append({'t': round(now - t0), 'procs': len(s), 'rssMB': round(rss, 1), 'cpuPct': cpu,
                    'byKindMB': {k: round(x, 1) for k, x in kinds.items()}})
    prev, prevt = s, now
    time.sleep(iv)
n1 = netbytes()
cp = sorted(x['cpuPct'] for x in samples if x['cpuPct'] is not None)
r = [x['rssMB'] for x in samples]
res = {'scenario': scen, 'duration': dur, 'interval': iv, 'rssMB_avg': round(sum(r) / len(r), 1), 'rssMB_peak': max(r),
       'rssFirst': r[0], 'rssLast': r[-1], 'cpuPct_avg': round(sum(cp) / len(cp), 2),
       'cpuPct_p95': round(cp[int(len(cp) * .95)], 2), 'cpuPct_peak': round(cp[-1], 2),
       'procsLast': samples[-1]['procs'], 'byKindLast': samples[-1]['byKindMB'],
       'netRxBytes_vmWide': n1[0] - n0[0], 'netTxBytes_vmWide': n1[1] - n0[1],
       'diskMB_before': d0, 'diskMB_after': {d: du(d) for d in dirs}, 'samples': samples}
json.dump(res, open(outp, 'w'), indent=1)
print('done', outp)
