# Prexu performance baseline

Status: **partial** (bead `prexu-wl3b.1`, BAD-641). Measured scenarios are listed below; the unmeasured ones are named at the end.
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


### All measured scenarios (build `b9b690c`, 3 x 10 min each, medians, spread in brackets)

Each scenario: `bash scripts/perf/repeat.sh <scenario> 3`, then `node scripts/perf/aggregate.mjs scripts/perf/results/<scenario>`.
Raw per-run JSON (including per-sample machine data) is in `scripts/perf/results/<scenario>/`. All 3 runs of each row pass
the resource-class gate (steal <= 10%). Most fail the strict timing gate (PSI), so **no frame or timing figures** are given
for them. All 3 processes: UI, web, network. CPU figures are Mesa llvmpipe software GL, **not GPU numbers**.
A spread over 20% (marked *) makes that figure indicative.

| Scenario | RSS avg MB | RSS peak MB | CPU avg % | CPU peak % |
|---|---|---|---|---|
| idle-home | 638 (0.6%) | 646 | 0.89 (6%) | 13 (27%*) |
| minimised | 641 (0.4%) | 651 | 0.90 (10%) | 12 (27%*) |
| grid-scroll (QA Grid, 520 movies) | 655 (0.2%) | 673 | 36.1 (3%) | 116 (32%*) |
| movies-scroll (Movies, 13 items) | 644 (0.3%) | 659 | 8.8 (18%) | 83 (75%*) |
| tv-scroll (QA TV Grid, 320 shows) | 667 (2%) | 686 | 36.2 (2%) | 138 (16%) |
| search (query, clear, every 20 s) | 657 (8%) | 680 | 25.4 (8%) | 173 (10%) |
| filters (Unwatched toggle every 10 s) | 652 (0.3%) | 669 | 72.3 (6%) | 199 (4%) |
| detail (open show, hold 20 s, back) | 660 (0.2%) | 684 | 19.4 (28%*) | 167 (11%) |
| downloads (3 movies, ~28 MB each) | 676 (0.5%) | 730 | 6.4 (7%) | 184 (12%) |
| offline (QA server unreachable) | 586 (0.5%) | 601 | 2.0 (18%) | 15 (13%) |

Findings: RSS is flat in every scenario (no growth over 10 min), so no leak bead from these. Offline uses ~55 MB less
than online idle. Filters cost about twice the CPU of a scroll soak (72% vs 36%) under software GL; the cause was not
isolated. Downloads grew the app data directory by 61 MB for 3 files of ~28 MB (matches the files). Network bytes
per endpoint were not counted (no counting proxy yet); `rchar`/`wchar` per run are in the raw JSON.

### Cold start (3 runs on `b9b690c`, Xvfb software GL)

| Run | window ms | app_ready ms | home settled ms |
|---|---|---|---|
| 1 | 819 | 1476 | 7983 |
| 2 | 1102 | 1742 | 7897 |
| 3 | 796 | 1438 | 7218 |

Median window 819, app_ready 1476, home settled 7897 (spread of settled ~10%). Steal averaged 4.9% over the three runs,
but CPU PSI some avg10 was 7-7.3 at both ends and not sampled per run, so this is **indicative**, not strict-gate timing.
Home-settled has ~1.5 s granularity. Raw: `scripts/perf/results/cold-start-b9b690c/`.

### GPU lab reading (BAD-704)

Idle Home 5 min on nvidia-pc (RTX 5090, hardware GL): CPU 2.99% of one core, 168.6 context switches/s, RSS avg 824 MB,
PSS avg 488 MB, GPU util avg 1.8%. Fix ticket BAD-704 covers it.

### Build comparison (software GL)

Build `25e1799` (before `005ed0e` "use WebKit's CPU renderer on software GL") measured idle Home at 36-42 % CPU,
~160 context switches/s, ~1.07 GB RSS and ~0.5 MB/10 min data-dir growth (3 runs, resource class). Current main
shows 0.89 %, 15/s, 638 MB, 1.3 KB. The idle CPU waste was the software-GL path and is fixed on main; it is not a
carousel, timer or polling problem. Raw 25e1799 JSONs were not kept, so treat those figures as historical.

## Not yet measured

- **Watch Together** with the QA guest account: needs a release relay (built), the release app as host driven through the
  lobby, and a guest native client; script not written.
- **Downloads pause/resume**: QA fixtures finish in seconds; needs a larger QA movie fixture.
- **2 h session**: BAD-697.
- Network request count and bytes per endpoint (no counting proxy yet).
