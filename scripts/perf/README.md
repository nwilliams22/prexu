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

### Validity gate (two classes; board decision 2026-12-08)

Every run records `/proc/loadavg`, CPU/memory/IO PSI and CPU steal (from `/proc/stat`) before, after and at
every sample. load1 is recorded only (it counts the app, Xvfb/llvmpipe and idle-priority work).

- `validResources` (RSS, CPU time, wake-ups, bytes): average steal over the run <= 10 % (`PERF_STEAL_MAX_RESOURCES`).
- `validTiming` / `valid` (start-up, frame times, scroll): >= 95 % of samples with CPU PSI `some avg10` < 10 %
  (`PERF_PSI_MAX`, `PERF_PSI_OK_FRACTION`) **and** average steal <= 5 % (`PERF_STEAL_MAX`).
  Under `lowend.sh` (`PERF_SCOPE_CGROUP` set) that PSI is the pressure **outside** the run: the sum of
  `cpu.pressure some avg10` over all cgroups disjoint from the run's scope. The pinned, quota-limited app's own
  queueing otherwise dominates machine-wide PSI (see docs/performance.md, "Validity gate"). An unreadable value
  counts as busy.

The process exits **3** when `validResources` is false, or the root exited early (`complete: false`).
Discard those; never put them in a baseline table. `ioDelta` has per-run `read_bytes`/`write_bytes`/`rchar`/`wchar`.

## Scenarios

`session.mjs` starts a private Xvfb/profile and signs in; `scenarios.mjs <name>` drives one scenario
(`cold-start`, `idle-home`, `minimised`, `grid-scroll`, `movies-scroll`, `tv-scroll`, `search`, `filters`,
`detail`, `downloads`, `offline`); `repeat.sh <scenario> 3` runs it three times and `aggregate.mjs` prints
medians and spread (> 20 % marks a figure indicative). Results: `docs/performance.md`.

Visual effects: Auto resolves to Reduced under Xvfb, so set `PERF_FX_LEVEL=full|reduced` to measure a level, and
`PERF_FX_OVERRIDES='{"backdrops":false}'` (switches `animations`, `blur`, `backdrops`) to turn single effects off on
top of it. `lowend.sh` passes both into its scope; `LOWEND_OUT` changes its results directory.

Frame times: add `--frames` (`lowend.sh <scenario> 3 --frames`) to record every screen update on the session's Xvfb
display while the scenario samples. `xframes.c` (built with `cc` into the run's profile; needs the libX11/libXdamage/
libXfixes headers) timestamps X DAMAGE on the root window; `frames.mjs` splits the recording at still gaps over 250 ms
and reports `fpsActive`, frame-interval p50/p95/p99/max and the share over 16.7/33.3/50 ms to `<scenario>-frames.json`
(`run<i>-frames.json` under `lowend.sh`, folded into `summary.json` as `frames.*`). Nothing is injected into the app.
These are delivered-update intervals of software rendering without vsync, not GPU frame times. The recorder costs a
little CPU in the cgroup (not in the app's `cpuPct`), so compare CPU between runs with the same flag.

`player-overlay`: Movies library > first card > Play in the native player (software decode, llvmpipe), then every
15 s the mouse moves over the video so the overlay shows and is left still so it hides; playback that ends is restarted.
With `--frames` the frames file also carries the app's own `[player:stats]` mpv figures (`mpv.renderMsP95Median`,
`mpv.frameDrops`, `mpv.plays`).
A run must keep playing to count (`playback-gate.mjs`, BAD-800): if the sampling window has no `[player:stats]`
line, or the clip was never restarted (`plays` <= 1; the QA clips are ~14 s), the run is written with `valid` and
`validResources` false, a `playback:` `invalidReason` and a `playback` block, the last `[player:*]` log lines go to
`run<i>-player-log.txt` (token values blanked) so the stall can be diagnosed, and the scenario exits 3. `aggregate.mjs` applies the same check to older
runs from their frames file.

## CI regression gates (check-size.mjs, gate-headless.sh)

Budgets: `budgets.json` (one file), justified in `docs/performance.md` "CI regression gates".
`check-size.mjs bundle` (after `npm run build`) and `check-size.mjs installers --bundle <dir>` gate gzip JS/CSS and
AppImage/.deb sizes; `check-size.test.mjs` holds the negative controls. `gate-headless.sh [--profile signedOut|qaHome]`
runs `headless-gate.mjs` in the BAD-674 low-end cgroup scope (3 runs, median): cold start, idle CPU, RSS/PSS, web RSS.
`signedOut` runs in GitHub CI; `qaHome` needs `PREXU_QA_PLEX_AUTH` and the QA server, so it is a bd-server lab run.
Set `PERF_APP` to the release binary (`cargo build --release --features tauri/custom-protocol`).

Scenarios that play video (`watch-together`, `player-overlay`) need a libmpv with the scaler LUT fix
(`docs/linux-dev.md`). A `cargo build` links the host library; bd-server's mpv 0.37.0 renders those
captures black while the logs report frames. Set `LD_LIBRARY_PATH` to a directory holding the bundle's
`libmpv.so.2` and the `libav*`, `libsw*` and `libplacebo` libraries it needs, taken from an extracted
release AppImage's `usr/lib`. Check `/proc/<pid>/maps` to confirm the app loaded that copy.
`watch-together` also needs `PREXU_QA_PLEX_GUEST_AUTH` and a release relay built from the same revision
(`PERF_RELAY`; the default is `relay-server/target/release/prexu-relay`).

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
