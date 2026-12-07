# Prexu perf harness (Linux / Xvfb)

Status: **work in progress** (bead `prexu-wl3b.1`). Only the sampler exists so far;
scenario drivers and `docs/performance.md` are not written yet.

## sample.mjs

Samples a process tree from `/proc` (no root needed) and writes a JSON summary:
RSS avg/peak/slope (MB/h), process count, CPU % avg/p95/peak, context switches/s
(idle wake-up proxy), FD count, `/proc/<pid>/io` bytes, and on-disk footprint of
`--data-dir` paths before/after.

```bash
node scripts/perf/sample.mjs --root-pid <prexu pid> --duration 600 --interval 2 \
  --scenario idle-home --out scripts/perf/results/idle-home.json \
  --data-dir ~/.local/share/<app-data> --data-dir ~/.cache/<webkit-cache>
```

### Busy-machine gate

Every run records `/proc/loadavg` and `/proc/pressure/cpu` before, after and at every
sample. If any sample has CPU PSI `some avg10` > 10 % or 1-min load per core > 0.5
(`PERF_PSI_MAX`, `PERF_LOAD_PER_CORE` override), the result is written with
`"valid": false` and the process exits **3**. Discard and re-run those; never put them
in a baseline table. (Reason: BAD-641 monitoring note, 2026-12-07 — cargo/vitest from other
tasks saturated the VM.)

### Running politely
Before a run: `cat /proc/pressure/cpu; uptime` and make sure no cargo/vitest is running.
Cap your own builds: `cargo build -j 4`, `vitest --maxWorkers=4`.
Always stop sessions you start: `scripts/qa-desktop-session.sh stop`.

Xvfb/llvmpipe frame numbers are software numbers, not GPU numbers.
