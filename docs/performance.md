# Prexu performance baseline

Status: **partial** (bead `prexu-wl3b.1`, BAD-641). Only the scenarios listed below have been measured.
Harness: `scripts/perf/` (see its README). All numbers are Linux, release build with
`--features tauri/custom-protocol`, Xvfb 1600x1000 with Mesa llvmpipe **software rendering** (not GPU numbers),
QA Plex server, isolated profile per run.

## Validity gate (and why)

paperclip-vm shares bd-server with video encodes and other agents' builds, so every run records CPU PSI
(`some avg10`), steal time (`/proc/stat`), load1, memory and IO PSI per sample. load1 is recorded only: it counts
the app, Xvfb/llvmpipe and idle-priority work, so it cannot show whether something else slowed the app.

| Metric class | Examples | Accept a run when |
|---|---|---|
| Resource | RSS, CPU time, wake-ups, disk/network bytes | average steal <= 10%, whatever PSI says; 3-run spread < 20% |
| Timing | start-up, home settled, frame times, scroll | >= 95% of samples with PSI < 10% **and** average steal <= 5% |

Reason: steal and PSI barely change resource totals over 10 minutes (runs agree within 1%), but they stretch
wall-clock timings. Timing figures that cannot pass the strict gate are published as indicative, with the spread.
A spread over 20% marks a figure indicative. Machine data is stored per run in the JSON.

## Linux baseline (Xvfb), measured on `b9b690c`

Command: `bash scripts/perf/repeat.sh idle-home 3` (then `node scripts/perf/aggregate.mjs scripts/perf/results/idle-home`).

| Scenario | Runs accepted | RSS avg / peak (MB, 3 procs) | CPU avg % | CPU peak % | Context switches/s | FDs peak | rchar / wchar (10 min) | App data growth |
|---|---|---|---|---|---|---|---|---|
| Idle on Home, 10 min | 3/3 resource class (1/3 also passes timing gate) | 638 / 646 | 0.89 (spread 6%) | 13.3 (indicative, spread 27%) | 15.1 (spread 9%) | 133 | 257 KB / 247 KB | ~1.3 KB |

Per-run machine data: steal 6.38 / 7.07 / 4.39 %, PSI-ok samples 84 / 84 / 100 %, load1 avg 8.8 / 9.4 / 6.2.
Per-thread trace (`node scripts/perf/scenarios.mjs idle-threads --duration 90`): web process 0.44 %, network
process 0.07 %, UI process 0.04 % total; no thread above 0.25 %.

### Build comparison (software GL)

Build `25e1799` (before `005ed0e` "use WebKit's CPU renderer on software GL") measured idle Home at 36-42 % CPU,
~160 context switches/s, ~1.07 GB RSS and ~0.5 MB/10 min data-dir growth (3 runs, resource class). Current main
shows 0.89 %, 15/s, 638 MB, 1.3 KB. The idle CPU waste was the software-GL path and is fixed on main; it is not a
carousel, timer or polling problem. Raw 25e1799 JSONs were not kept, so treat those figures as historical.

## Not yet measured

Cold start on current main, minimised 10 min, Movies/TV grid + scroll soak, search, filters, detail page, Watch
Together, downloads queue, offline mode, 2 h session (BAD-697). Idle Home on the GPU lab PC was not measured; with
idle CPU at ~1 % on software GL there is no known GL-specific idle cost to separate.
