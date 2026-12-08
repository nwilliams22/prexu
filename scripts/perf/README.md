# Prexu perf harness (Linux / Xvfb)

Status: **work in progress** (bead `prexu-wl3b.1`). The sampler and the mixed-session
driver exist; `docs/performance.md` is not written yet.

## sample.mjs

Samples a process tree from `/proc` (no root needed) and writes a JSON summary:
RSS avg/peak/slope (MB/h), process count, CPU % avg/p95/peak, context switches/s
(idle wake-up proxy), FD / socket-FD / timerfd / thread counts (first, last, peak),
`/proc/<pid>/io` bytes, and on-disk footprint of `--data-dir` paths before/after.
`--pid-file F` waits (`--pid-wait`, default 900 s) for a launcher to write the root pid;
`--app-stats F.jsonl` summarises in-page counters a driver appends (first/last/peak per key).
If the root process exits before `--duration`, sampling stops and the run is invalid
(`complete: false`).

```bash
node scripts/perf/sample.mjs --root-pid <prexu pid> --duration 600 --interval 2 \
  --scenario idle-home --out scripts/perf/results/idle-home.json \
  --data-dir ~/.local/share/<app-data> --data-dir ~/.cache/<webkit-cache>
```

### Busy-machine gate

Every run records `/proc/loadavg`, `/proc/pressure/cpu` and CPU steal before, after and at
every sample. Steal is the `steal` share of the aggregate `/proc/stat` cpu line between two
consecutive samples (time the hypervisor gave to other guests). If any sample has CPU PSI
`some avg10` > 10 %, 1-min load per core > 0.5, or steal > 5 % (`PERF_PSI_MAX`,
`PERF_LOAD_PER_CORE`, `PERF_STEAL_MAX` override), the result is written with
`"valid": false` and the process exits **3**. Discard and re-run those; never put them
in a baseline table. `machine.busyBy` counts which gate tripped; `steal` holds avg/peak %.
(Reason: BAD-641 monitoring note, 2026-12-07 — cargo/vitest from other tasks saturated the
VM; steal added for BAD-698.)

## Mixed-session leak run (mixed-session.sh)

Drives the real debug app in Xvfb against the Prexu QA Test Server and samples it:

```bash
# 2 h run for BAD-697 (sampled window = seconds - 30)
PREXU_QA_PLEX_AUTH=... scripts/perf/mixed-session.sh 7230 <outdir> mixed-2h
# equivalent by hand:
PREXU_JOURNEY_MIXED_SESSION=1 PREXU_JOURNEY_MIXED_SECONDS=7230 PREXU_JOURNEY_PIDFILE=$OUT/pid \
  PREXU_JOURNEY_STATS=$OUT/app-stats.jsonl PREXU_JOURNEY_REPORT=$OUT/journey.json \
  node scripts/real-journeys/native.mjs &
node scripts/perf/sample.mjs --pid-file $OUT/pid --app-stats $OUT/app-stats.jsonl \
  --duration 7200 --interval 10 --scenario mixed-2h --out $OUT/mixed-2h.json
```

`scripts/real-journeys/mixed-session-driver.js` signs in through the real PIN flow, then
loops without reloading the page: home (scrolled), every library section (scrolled), the
*Prexu QA Seasons* (17) and *Prexu QA Pattern* (2) detail pages, play QA Pattern for ~8 s
and Stop, Settings → Playback → Appearance, then 30 s idle on home. After each cycle it
appends `{cycle, errors, plays, jsTimeouts, jsIntervals, scrolledPx, domNodes}` to `app-stats.jsonl`
(live JS timers are counted from when the driver loaded). Single failed steps are counted
and the loop continues; the `mixed-session` row fails if more than max(2, 5 %) steps failed.

The launcher writes the pid of the app's `dbus-run-session` wrapper after sign-in, so the
sampled tree is that wrapper, its `dbus-daemon`, `prexu` and the WebKit processes; sign-in
is not in the window. QA Pattern is stopped before 60 s, so its watched state is kept, and
the launcher restores and checks it at the end (`service-state-restored`). The QA account
must be idle; the launcher refuses an active session. Port 1420 (or `PREXU_JOURNEY_PORT`)
must be free. Frontend is served by Vite in dev mode unless `PREXU_JOURNEY_DIST` is set, so
these are debug-build numbers. Use `PREXU_JOURNEY_APP` to pick the binary. The launcher refuses a binary
whose baked-in devUrl port is not its own (`dev-url-port`): such a binary would load
whichever Vite holds that port, possibly another agent's journey.

bd-server's own steal was 6.3 % avg / 9.6 % peak during the 2026-12-08 dry run (load per
core was over 0.5 on every sample), so a run there today is recorded `valid: false`. Pick a
quiet window; do not raise the thresholds to make a run pass.

### Running politely
Before a run: `cat /proc/pressure/cpu; uptime` and make sure no cargo/vitest is running.
Cap your own builds: `cargo build -j 4`, `vitest --maxWorkers=4`.
Always stop sessions you start: `scripts/qa-desktop-session.sh stop`.

Xvfb/llvmpipe frame numbers are software numbers, not GPU numbers.
