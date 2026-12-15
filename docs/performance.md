# Prexu performance baseline

Status: **complete on Linux, partial cross-platform** (measurement beads `prexu-wl3b.1`, BAD-641; low-end
profile `prexu-wl3b.17`, BAD-674; CI gates `prexu-wl3b.4`, BAD-643). Every scenario in BAD-639 now has a low-end or
unconstrained Linux figure, or a stated reason it is not measured (see the summary table below). This audit describes
`origin/main` at **`e24ec54`** (hero-rotation decision BAD-809); individual sections name the commit each was
measured at.
Windows and macOS cover signed-in Home only, for the reasons in the platform notes below.
Harness: `scripts/perf/` (see its README). All runtime numbers are Linux, release build with
`--features tauri/custom-protocol`, Xvfb 1600x1000 with Mesa llvmpipe **software rendering** (not GPU numbers),
QA Plex server, isolated profile per run.

## Executive summary

Status is **complete on Linux, partial cross-platform**: every BAD-639 scenario has a low-end or unconstrained
Linux figure (or a named reason in the table), and cross-platform coverage is Home-only on Windows/macOS.

### Budgets / scenario coverage

Low-end = the cgroup-profiled Linux runs (BAD-674, `prexu-wl3b.17`). Unconstrained = the Xvfb baseline (build
`b9b690c`) or the GPU-lab reading. `budget` and `enforcement` are only set where `scripts/perf/budgets.json`
(BAD-643, `prexu-wl3b.4`) defines a limit; `n/a` means the scenario is measured but not gated. Rows not measured on
a platform say **not measured** plus the reason.

| Scenario | Platform | Low-end measured | Unconstrained measured | Budget | Enforcement point | Justification |
|---|---|---|---|---|---|---|
| Cold start (to Home) | Linux Xvfb llvmpipe | settled 7541 ms, window 804, appReady 1443 | settled 7897, window 819, appReady 1476 | window≤1206, appReady≤2165, settled≤11312 ms | qaHome lab profile (lab only) | BAD-674 low-end, median of 3 |
| Idle Home (Auto FX) | Linux Xvfb llvmpipe | CPU 1.0%, RSS 644, PSS 441 MB | CPU 0.89%, RSS 638 MB | CPU≤2.0%, RSS≤708, PSS≤485 MB | qaHome lab profile (Auto FX) | BAD-674; Full FX over budget (prexu-wl3b.23, BAD-809) |
| Minimised | Linux Xvfb llvmpipe | CPU 0.9%, RSS 645 MB | CPU 0.90%, RSS 641 MB | n/a (tracked with idle) | n/a | BAD-674 |
| Movies/TV grid + scroll soak | Linux Xvfb llvmpipe | movies CPU 12.0%, RSS 648, PSS 444 MB; grid/tv ~33–36% | grid CPU 36.1%, RSS 655 MB | movies RSS≤713, PSS≤488 MB | qaHome lab profile | BAD-674; heaviest work, CPU throttling present |
| Search | Linux Xvfb llvmpipe | CPU 27.8%, RSS 669, PSS 457 MB | CPU 25.4%, RSS 657 MB | n/a (peak CPU 161% under quota) | n/a | BAD-674 |
| Detail | Linux Xvfb llvmpipe | CPU 18.9%, RSS 659, PSS 452 MB | CPU 19.4%, RSS 660 MB | n/a | n/a | BAD-674 |
| Playback H.264/HEVC10/AV1/transcode/paused | Linux RTX 5090 hw GL | not in low-end cgroup | nvdec direct ~10% CPU; software-GL fallback ~63% CPU, 1.6–2.3 GB RSS (pre-`prexu-wl3b.13`); paused ~0.4% CPU | no client budget; transcode cost is server-side (not measured); no paused power budget (`prexu-wl3b.15`) | n/a | "GPU lab reading (BAD-704)"; `prexu-wl3b.13`/`.14` |
| Playback fullscreen | Linux RTX 5090 hw GL | not in low-end cgroup | nvdec 6/6 (`prexu-wl3b.13`) | n/a | n/a | BAD-672 |
| Watch Together (host) | Linux Xvfb llvmpipe | CPU 12.7%, RSS 852–868, PSS 631–647 MB; throttled 41–48 s/10 min | CPU 18.5%, RSS 865–882 MB | n/a | n/a | BAD-674; relay protocol not gated |
| Downloads | Linux Xvfb llvmpipe | CPU 5.6%, RSS 665 MB (pause 662); app-data +61 MB/3 files | CPU 6.4%, RSS 676 MB | `prexu_downloads` <5 MB, JSON.parse <50 ms (`prexu-wl3b.10`) | n/a | BAD-674; store cap BAD-742 |
| Offline | Linux Xvfb llvmpipe | CPU 1.4%, RSS 584, PSS 382 MB | CPU 2.0%, RSS 586 MB | n/a | n/a | BAD-674 |
| Long session (2 h mixed) | Linux (bd-server) | run 2026-12-12, see "2 h mixed session" (BAD-697) | n/a | n/a | n/a | BAD-697 |
| Bundle size (js/css/critical, gzip) | Linux CI (linux-build) | js 607,899, css 12,046, critical 211,909 B (`7dbc006`) | n/a (build-time) | js≤638,294, css≤12,648, critical≤222,504 B | linux-build bundle gate | BAD-643 |
| Installer size (AppImage, deb) | Linux CI (release.yml) | AppImage 117,271,032, deb 9,248,728 B (`bb64281`) | n/a (build-time) | AppImage≤123,134,584, deb≤9,711,164 B | release.yml installer gate | BAD-643 |
| Windows (win11-test) | Home only | visible 10 min: CPU 0.35%, Private 161.8 MB; minimised 3 min: 0.31%, 165.7 MB | n/a | no budget set | n/a | BAD-644; no low-end cgroup, no keyboard driver |
| macOS (macOS 26 VM) | Home only | visible 10 min: CPU 1.80%, RSS 428 MB; minimised 3 min: 1.35%, 375 MB | n/a | 0.5% (over — `prexu-wl3b.22`) | n/a | BAD-644; software GL, WKWebView |

Rows above with a named "not measured" platform: playback, Watch Together, downloads, offline and the 2 h session were
each run in the Linux baseline / low-end profile but not on the Windows or macOS VMs — those VMs had no keyboard driver
for navigation (Windows) and the native player was not exercised (macOS, no `PREXU_QA_SOFTWARE_GL` in the release build).

### Platform notes

- **Linux Xvfb + RTX 5090 lab.** Xvfb/Mesa llvmpipe = software rendering, so CSS/compositing cost shows up as CPU;
  it is the worst case for the GPU side, not a measure of an integrated GPU. The RTX 5090 lab is the hardware-GL
  playback reference (BAD-704, `prexu-wl3b.13`/`.14`). Both run on `paperclip-vm` (shares `bd-server` with encodes and
  other builds), hence the resource-class (steal ≤10%) and strict timing (PII/PSI) validity gates on every run.
- **Windows `win11-test`.** 4 vCPU / 8 GB, no GPU (software rendering), no low-end cgroup; sign-in is via the PIN link
  only and clicks are not driven, so navigation scenarios need a keyboard driver; RSS is `WorkingSet`, which Windows trims
  when idle. Only signed-in Home was measured.
- **macOS 26 VM.** Software GL (WebKit GPU process software-rendered), WKWebView; macOS compresses idle memory so RSS
  falls over time and is not comparable with Linux/Windows; no `PREXU_QA_SOFTWARE_GL` in the release build, so the native
  player was not exercised; only signed-in Home was measured.

### Fixed (closed `prexu-wl3b.*` with a code change)

| Bead | Ticket | Commit | Before → after |
|---|---|---|---|
| `prexu-wl3b.6` | BAD-639 | `fee6bc7` | shipped binary 31.77 MB unstripped → 23.85 MB stripped (AppImage 118.46→117.22 MB) |
| `prexu-wl3b.7` | BAD-741 | `d6d426e` | stripped Linux binary 23,871,888 B → 18,424,104 B (−22.8%) |
| `prexu-wl3b.8` | BAD-639 | `6888756` | 2 unused deps (base64, uuid) removed (build time / supply-chain) |
| `prexu-wl3b.9` | BAD-639 | `24ffdc4` | WebKitCache 15,819,311 B → 8 B (DocumentViewer cache model) |
| `prexu-wl3b.10` | BAD-742 | `5b5c2c9` | unbounded `prexu_downloads` → 30-day age-based eviction; churn peak 1.91 MB |
| `prexu-wl3b.11` | BAD-769 | `9f73474` | unbounded `download-artwork.json` → LRU-bounded store |
| `prexu-wl3b.12` | BAD-805 | `bd7be56` | `prexu_cache:*` 704 keys/3.88 MB (400 expired) → 289 keys/2.09 MB after `cacheSweep()` |
| `prexu-wl3b.13` | BAD-672 | `f585c43` | 4K HEVC10 `hwdec-current=no` (2 of 4) → nvdec 10/10 windowed + 6/6 fullscreen |
| `prexu-wl3b.14` | BAD-771 | `b92dc68` | `mpv error: Raw(-15)` at clip end → gone (6/6 clean) |
| `prexu-wl3b.18` | BAD-639 | `f2e3d71` | no frame counters → `player://perf` event (dropped/delayed frames, `hwdec-current`) |
| `prexu-wl3b.19` | BAD-676 | `9977b19` | no sustained-drop fallback → offers/switches to a lower-res transcode |
| `prexu-wl3b.20` | BAD-677 | `042487c` | idle Home Full 9.3% → 3.9% (pagination-dot transition fix) |
| `prexu-wl3b.23` | BAD-809 | `e24ec54` | idle Home at Auto 1.12% median ≤ 2.0% budget (Full stays ~4%, out of scope) |

### Deferred (open `prexu-wl3b.*`, with return conditions)

| Bead | Ticket | Gap | Return condition |
|---|---|---|---|
| `prexu-wl3b.15` | BAD-640 | ~140 context-switches/s while paused (CPU ~0.4%, no budget exceeded) | a battery/power budget for playback is set, or a paused-playback power regression is reported |
| `prexu-wl3b.21` | BAD-640 | confirm no `Raw(-15)` at normal end of playback under NVDEC (hardware decode) | next GPU/NVDEC QA session runs `PREXU_JOURNEY_END_EXIT=1` real-journey; pass = all 6 tries ok and no `mpv error` (else reopen `prexu-wl3b.14`) |
| `prexu-wl3b.22` | BAD-644 | macOS idle Home 1.8% visible / 1.35% minimised (budget 0.5%) | next macOS native-GL perf session: repeat idle Home 10 min ×3, fix if still >0.5% |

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

**Low-end profile runs (`scripts/perf/lowend.sh`) judge PSI from outside the run, not machine-wide**
(2026-12-11). The profile pins the app to 4 CPUs at `CPUQuota=200%`, and its own llvmpipe threads queue on
those CPUs. That stall is the test's own load, but it shows up in `/proc/pressure/cpu` almost one for one with
the run scope's `cpu.pressure`. On a quiet VM a short `detail` run measured machine 9.6-11.8 vs scope
11.0-13.5 vs everything outside the scope 0.0-0.8. So `detail` failed the machine-wide gate on every attempt
however quiet the VM was. The gate threshold is unchanged. What changed is the pressure it reads: the sum of
`cpu.pressure some avg10` over every cgroup disjoint from the run's scope. "Some" pressure is not additive, so
that sum is an upper bound on outside pressure and never looser than an exact measure. Each sample still
records the machine-wide and scope values (`machineSamples[].psi_some_avg10`, `scope_psi_some_avg10`,
`ext_psi_some_avg10`; `machine.machinePsiOkFraction`). Runs outside a scope use machine-wide PSI as before.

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
| downloads-pause (queue of 3: 317 MB + 2 x ~28 MB, server throttled to 0.5 MB/s, Pause all 15 s / Resume all every 90 s) | 674 (0.3%) | 710 | 10.1 (7%) | 188 (7%) |
| offline (QA server unreachable) | 586 (0.5%) | 601 | 2.0 (18%) | 15 (13%) |
| watch-together (host + protocol guest, 10 min, 1 sync event/min) | 865 (0.3%) | 882 | 18.5 (7%) | 322 (12%) |

Findings: RSS is flat in every scenario (no growth over 10 min), so no leak bead from these. Offline uses ~55 MB less
than online idle. Filters cost about twice the CPU of a scroll soak (72% vs 36%) under software GL; the cause was not
isolated. Downloads grew the app data directory by 61 MB for 3 files of ~28 MB (matches the files). `downloads-pause`
passed both the resource and the strict timing gate in all 3 runs. Through `scripts/perf/throttle-proxy.mjs` (a forward proxy the app
reaches via `http_proxy`/`https_proxy`; throttles port 32500 and counts per host because the app uses HTTPS CONNECT tunnels, so there
are no per-path counts) each run moved 257.2-257.3 MB down and 0.13 MB up over 23-25 tunnels to the QA server, matching `wchar` 257.5-257.7 MB. 3 procs, 53
wake-ups/s, 133 FDs. Queue and pause state confirmed in screenshots (`run1-paused.png`: "All downloads paused", 70.1 / 317.7 MB). Per-path
network counts are not available for HTTPS; the other scenarios were not run through the proxy.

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

### Low-end profile (BAD-674, bead `prexu-wl3b.17`)

Profile: 4 slow cores, 8 GB RAM shared with the OS and a browser, integrated graphics, mapped on bd-server to one
transient cgroup scope per run holding the whole tree (Xvfb, driver, sampler, Prexu UI, WebKit web and network
processes, mpv). Same build as the baseline (`b9b690c`, release, `--features tauri/custom-protocol`), same scenarios,
same resource-class gate, 3 runs each, 13 scenarios, 39 runs. Command (from `scripts/perf/lowend.sh`):

```
systemd-run --user --scope -p AllowedCPUs=0-3 -p CPUQuota=200% -p MemoryMax=3G -p MemorySwapMax=1G \
  -- taskset -c 0-3 node scripts/perf/scenarios.mjs <scenario> --out <dir>
bash scripts/perf/lowend.sh <scenario> 3      # then: node scripts/perf/aggregate.mjs scripts/perf/results-lowend/<scenario>
```

The user manager on bd-server delegates only `cpu memory pids` (no `cpuset`), so **`AllowedCPUs=` is silently ignored**;
4-CPU pinning is done with `taskset -c 0-3` inside the scope. `cpu.max` = `200000 100000`, `memory.max` = 3 GiB,
`memory.swap.max` = 1 GiB were read back from each run's cgroup.

Median of 3 runs. PSS is from `/proc/<pid>/smaps_rollup`, summed over the 3 processes; summed RSS double-counts shared
pages (idle Home: RSS 644 vs PSS 441 MB). Cgroup columns are per-run values (run 1 / 2 / 3). `memory.events` high / max /
oom / oom_kill were **0 in all 39 runs**; swap peak was 0 except one `movies-scroll` run (52 MB). `throttled` is
`cpu.stat` `throttled_usec` over the run, in seconds.

| Scenario | RSS avg / peak MB | PSS avg / peak MB | CPU avg % | CPU peak % | cgroup memory.peak MB | throttled s |
|---|---|---|---|---|---|---|
| idle-home | 644 / 653 | 441 / 449 | 1.0 | 15 | 366 / 358 / 358 | 4.4 / 6.7 / 7.5 |
| minimised | 645 / 654 | 442 / 450 | 0.9 | 10 | 368 / 368 / 366 | 3.4 / 3.5 / 3.0 |
| grid-scroll | 659 / 688 | 452 / 484 (PSS avg spread 22%*) | 33.8 | 111 | 385 / 424 / 380 | 22 / 35 / 37 |
| movies-scroll | 648 / 665 | 444 / 461 | 12.0 | 100 | 362 / 365 / 362 | 9.9 / 4.3 / 8.5 |
| tv-scroll | 657 / 670 | 400 / 463 (PSS avg spread 8%) | 33.3 | 115 | 393 / 369 / 368 | 29 / 28 / 17 |
| search | 669 / 690 | 457 / 486 | 27.8 | 161 | 397 / 394 / 387 | 20 / 14 / 10 |
| filters | 649 / 660 | 445 / 456 | 59.7 | 150 | 367 / 369 / 368 | 29 / 93 / 68 |
| detail | 659 / 683 | 452 / 481 | 18.9 | 161 | 391 / 392 / 387 | 13 / 8.5 / 11 |
| downloads | 665 / 715 (RSS avg spread 12%) | 459 / 509 | 5.6 | 150 | 507 / 454 / 464 | 16 / 16 / 17 |
| downloads-pause | 662 / 705 | 457 / 500 | 8.3 | 152 | 625 / 641 / 631 | 6.5 / 5.7 / 6.1 |
| offline | 584 / 600 | 382 / 398 | 1.4 | 11 | 349 / 370 / 369 | 4.6 / 4.0 / 2.1 |
| watch-together (host only) | 852 / 868 | 631 / 647 | 12.7 | 185 | 554 / 553 / 553 | 41 / 48 / 48 |

| Cold start (3 runs) | window ms | app_ready ms | home settled ms |
|---|---|---|---|
| 1 / 2 / 3 | 804 / 1088 / 792 | 1442 / 1729 / 1443 | 7485 / 7877 / 7541 |

Cold start in the profile: median settled 7541 ms (baseline 7897 ms), throttled 3.5-4.4 s, cgroup peak 360-372 MB.
It is indicative (about 1.5 s granularity, no per-run PSI), as in the baseline. **No frame times are published**: the
strict timing gate was not applied to these runs.

Reading it:

- Memory is not a problem in this profile. Peak cgroup memory was 625-641 MB at most (`downloads-pause`) against a 3 GB
  limit; no `high`, `max` or OOM event in any run. RSS and PSS match the baseline within 1-3%, so the cap changes nothing
  about memory use, only proves headroom.
- CPU is the cost. Throttling was present in every run. The heaviest are `filters` (29-93 s throttled in 10 min) and
  `watch-together` (41-48 s). The baseline CPU peaks (`filters` 199%, `watch-together` 322%, downloads 184-188%) are cut
  to 150%, 185% and 150% by the 200% quota. CPU average is lower than baseline for `grid-scroll`, `tv-scroll`, `filters`
  and `watch-together` (for example `filters` 59.7% vs 72.3%), which means less work got done per second, not that the app
  became cheaper. Slower frames also stretch the scroll, so the scroll rows are not like-for-like with the baseline.
- No numeric budget for this profile exists in the repository, so no run is recorded as "missed a budget"; the throttled
  seconds are the figures to set one against.
- `tv-scroll` and `grid-scroll` have one run each with a lower PSS average (369 / 366 MB against 400-464 MB). The RSS
  of those runs does not differ, so this is a PSS accounting difference, not less memory; treat the PSS average of those two
  rows as indicative.

What this cannot reproduce: weak integrated GPUs (there is none; Xvfb with Mesa llvmpipe renders in software, so
compositing and CSS cost appear as CPU, the worst case for the GPU side and not a measure of an iGPU), slow disks and
eMMC (bd-server storage is fast), thermal throttling and sustained-clock loss, and slower memory bandwidth. The
200% quota with 4 pinned cores approximates an N100 by CPU time only. The host also shares CPU with other jobs; every
run passed the resource-class gate (steal <= 10%), but the timing gate was not used. Raw sampler output:
`scripts/perf/results-lowend/<scenario>/run<N>.json` (RSS and PSS total and per process, CPU, per-sample machine data),
`run<N>-cgroup.json` (memory.peak, memory.events, cpu.stat), screenshots, `summary.json`.

**Correction (BAD-804, 2026-12-12).** The committed `results-lowend/grid-scroll/run<N>-grid-scroll-grid.png` screenshots
show **Prexu QA Detail (2200 movies)**, not Prexu QA Grid (520 movies): by then the server had eight libraries and the
old sidebar click (258,614) hit QA Detail. The `grid-scroll` row in this table is a scroll of that library. The
`downloads` and `downloads-pause` screenshots there do show the Downloads page. In the BAD-677 table below, which was run
after the icon rail replaced the sidebar, `grid-scroll` still clicked (258,614). That point is outside the 76 px rail, and
no grid screenshot was kept, so what those rows scrolled is unknown (probably Home). `scenarios.mjs` now opens QA Grid
through the rail's "more below" chevron, re-checked by screenshot together with `downloads` and `downloads-pause`.

### Cinema design in the low-end profile, before/after, Full and Reduced (BAD-677, bead `prexu-wl3b.20`)

Builds: **before** = `7dbc006` (Cinema design as landed), **after** = `4b7ee76` (at most two hero backdrops
mounted, rotation paused while hidden or scrolled away, backdrop art requested at display size). Same profile and
command as BAD-674 (`PERF_APP=<build> PERF_FX_LEVEL=<full|reduced> bash scripts/perf/lowend.sh <scenario> 1`),
release builds, Xvfb 1600x1000, llvmpipe. **Full** is the default level; **Reduced** is the BAD-683 level
(animations, blur and moving backdrops off). Runs were taken 2026-12-11 in two rounds, 2-3 complete 10-minute runs
per cell, each from a fresh profile. Every run passed the resource-class gate (steal <= 10%, no OOM or `memory.high`
event, exit 0, cgroup JSON present). Runs voided by the OOM at 06:30Z and by the `lowend.sh` self-kill fixed in
this branch are not used. Medians, range in brackets. `throttled` is `cpu.stat` `throttled_usec` in seconds.

| Scenario | Build, level | Runs | CPU avg % | CPU p95 % | Wake-ups/s | PSS avg MB | cgroup memory.peak MB | throttled s |
|---|---|---|---|---|---|---|---|---|
| idle-home | before, Full | 2 | 9.3 (9.0-9.7) | 34.4 | 35.7 | 570 (564-577) | 504 (492-517) | 29.2 |
| idle-home | after, Full | 2 | 8.8 (8.6-8.9) | 31.7 | 49.5 | 446 / 589 | 368 / 634 | 14.1 (13.1-15.2) |
| idle-home | after, Reduced | 3 | 1.2 (0.9-1.2) | 2.9 | 15.9 | 441 (440-442) | 366 (365-369) | 8.5 |
| idle-home | after `042487c` (no dot transition), Full | 2 | 3.9 (3.87-3.89) | — (peak 16-19) | 31.1 | 446 (445-446) | 369 (367-371) | 9.7 (9.5-9.8) |
| grid-scroll | before, Full | 3 | 32.4 (31.4-32.8) | 98.5 | 130 | 532 (532-536) | 458 (451-470) | 50.9 (33.6-52.1) |
| grid-scroll | after, Full | 2 | 29.9 (29.3-30.6) | 98.3 | 125 | 455 (452-458) | 387 (378-397) | 34.2 (28.6-39.8) |
| grid-scroll | after, Reduced | 2 | 29.0 (28.2-29.9) | 94.3 | 131 | 449 (445-453) | 374 (372-376) | 28.6 (18.4-38.8) |
| detail | before, Full | 3 | 38.6 (38.3-39.5) | 142.5 | 165 | 439 (434-450) | 379 (378-401) | 53.2 (17.7-69.7) |
| detail | after, Full | 3 | 38.3 (38.0-38.7) | 142.2 | 158 | 433 (433-433) | 370 (366-372) | 60.4 (34.9-71.9) |
| detail | after, Reduced | 3 | 38.2 (36.6-38.2) | 136.9 | 161 | 444 (369-445) | 372 (371-375) | 58.4 (21.6-72.7) |

**No frame times are published.** These scenarios record CPU, wake-ups, memory and throttling, not frame timing.
The strict timing gate passed for most runs but has nothing to apply to.

Reading it:

- **Memory fell after 4b7ee76** in grid-scroll (PSS 532 -> 455 MB, cgroup peak 458 -> 387 MB) and slightly in
  detail (439 -> 433 MB). Idle Home is split: one after-Full run held 446 MB PSS / 368 MB peak (the Reduced level
  and the pre-Cinema baseline hold 441-445 MB), the other 589 / 634 MB. Two runs cannot say which is typical.
- **CPU in grid-scroll and detail did not change** between before and after, or between Full and Reduced
  (within 1-3 points). Under software GL their cost is the scroll and page work, not the Cinema effects.
- **Idle Home at the default level does not meet the idle budget.** Full costs 8.8-9.3% CPU before and after,
  against 1.0% in the BAD-674 baseline (`b9b690c`, pre-Cinema), 1.2% at Reduced, and the 0.5% idle budget in BAD-639.
  The pattern (p95 31-35% against an average of 9%, 2-second samples, about 34 extra wake-ups/s over Reduced) fits a
  burst of work every 8 s, which is the hero rotation's interval. Reduced holds the hero still and drops to the baseline. **Inference, not
  measured:** the per-rotation cost (decode, 240 ms cross-fade and dot transition repainting the full-bleed hero in
  WebKit's CPU renderer) is what grew with the Cinema hero. 4b7ee76 cuts what rotation holds in memory, not what each
  rotation repaints. This is the open item on BAD-677; the split below measures it.
- **After the dot fix (`042487c`, 2026-12-12 06:05-06:28Z, two full-length runs, both `valid: true`)** idle Home at
  Full is 3.9% CPU, peak 16-19% instead of 31-35%, about 18 fewer wake-ups/s, with memory unchanged. That is less than
  half the earlier cost but still over the 2.0% `qaHome` limit; the rest is bead `prexu-wl3b.23` (section below).
- The player overlay is not in this table. BAD-790 measured it with the `player-overlay` scenario (see "Full vs Reduced
  visual effects, low-end profile" below): Full and Reduced cost the same (about 173% vs 176% CPU), so the video decode, not the
  Cinema effects, sets its cost.

Screenshots, before vs after at Full (`scripts/perf/fx-shots.mjs`, home, TV grid, detail): at 1920x1080, 0 pixels differ
on all three pages. At 1280x800, detail is identical. Home and TV grid differ in 0.1% of pixels, all inside the backdrop
(art now requested at 1280x720 instead of 1920x1080 and resampled); the difference is not visible.

#### What a hero rotation costs at Full (BAD-677, 2026-12-11/12)

A scratch build of `2cd1b32` (never pushed) with a hidden switch froze one part of the rotation at a time. Same
profile, `PERF_FX_LEVEL=full`, idle-home shortened to 240 s, one run per variant, three batches. `valid` is the
timing gate; every run passed the resource gate and exited 0. CPU is the run's average, % of one core.

| Batch | Variant | What changes | valid | CPU avg % | CPU peak % | Wake-ups/s |
|---|---|---|---|---|---|---|
| 1 | control | nothing | yes | 9.28 | — | 54 |
| 1 | noimg | backdrop never swaps | yes | 8.40 | — | 49 |
| 1 | notext | title, text and active dot never change | yes | 3.95 | — | 36 |
| 1 | nodotfx | dot `transition` removed | yes | 4.22 | — | 32 |
| 1 | noimg+notext | both | yes | 1.79 | — | 21 |
| 2 | control | nothing | yes | 8.74 | 36.6 | 51 |
| 2 | nodotw | `width` transition removed, colour fade kept | yes | 8.36 | 31.3 | 49 |
| 2 | dotlayer | dot row on its own layer (`will-change`, `contain: layout paint`) | yes | 9.11 | 35.3 | 51 |
| 3 | control | nothing | no (outside load) | 8.51 | 33.3 | 54 |
| 3 | nodotfx | dot `transition` removed | yes | 3.72 | 18.1 | 31 |
| 3 | dotcomp | instant width; colour fade as an `opacity` transition on an overlay | yes | 9.90 | 41.7 | 45 |

- **About half of idle Home's CPU at Full was the 300 ms pagination-dot transition.** Removing it takes 8.5-9.3% to
  3.7-4.2%. Changing the title text is cheap; `notext` saves the same because it also freezes the dots.
- **Every cheaper way to keep the animation failed.** Colour alone costs as much as width and colour; an own-layer
  hint does nothing; an `opacity` overlay costs as much again. **Inference, not measured:** in WebKitGTK's CPU
  renderer any animated paint inside the hero repaints the hero area under it (backdrop and two full-width
  gradients) on every frame.
- **Fix shipped:** the dots change instantly. They look the same at rest; the 300 ms morph between dots is gone.
- **What remains at Full is still over budget.** With the dot fix, idle Home is about 4% against the 1.0% pre-Cinema
  baseline and the 2.0% `qaHome` limit; even freezing the backdrop and text as well leaves 1.79%. The remaining
  per-rotation cost (backdrop swap and its 240 ms cross-fade, text change) is tracked in bead `prexu-wl3b.23`.

#### Cheaper rotation attempts (prexu-wl3b.23 / BAD-809, 2026-12-12)

**For information only: Full on a software renderer is outside the budget.** These rows and the BAD-677 table above
force Full. The `qaHome` limits apply at Auto (see "CI regression gates"), which resolves to Reduced here.

Same profile, `PERF_FX_LEVEL=full`. The control is the release build of `fd0ea27` (same frontend as `main`). The
other rows are scratch release builds of a two-slot hero that was never pushed: two `<img>` layers that stay mounted,
the next slide loaded and `decode()`d into the hidden one, and the incoming slot fading in on top. Variants were picked
by a temporary runtime switch. Every run was `valid` and exited 0. CPU is the run's average, % of one core.

| Build | Variant | Length | CPU avg % | CPU peak % | Wake-ups/s |
|---|---|---|---|---|---|
| `fd0ea27` | control | 240 s | 4.00 | 15.0 | 31 |
| two-slot | `will-change: opacity` on both slots | 600 s | 10.10 | 47.2 | — |
| two-slot | no `will-change` | 240 s | 9.85 | 44.3 | 34 |
| two-slot | hidden slot `visibility: hidden` between fades | 240 s | 10.67 | 41.7 | 41 |
| two-slot | hidden slot hidden, instant swap (no cross-fade) | 240 s | 3.90 | 12.7 | 35 |

- **Two stable layers more than double the cost.** Keeping both slots mounted, with or without `will-change`, turns
  the cross-fade into about 6 extra points of CPU. The design was dropped.
- **Pre-decoding does not lower the total.** It moves the decode earlier, but the CPU is still spent. Backdrops are
  already requested at display size (`useBackdropWidth`, BAD-677).
- **Even with no cross-fade, a rotation still costs about 2 points.** That variant is a look change, and it still
  measures 3.9%, the same as the control. Only freezing the backdrop got near the limit: 1.79% (BAD-677). In this
  renderer, the backdrop swap itself (load, decode, full-hero repaint every 8 s) is what is over budget, not how it
  is animated.
- **Not measured:** a longer interval. At about 2.2 points per 8 s rotation, the limit needs one rotation every
  ~90 s or more. Auto picks Reduced under Xvfb/llvmpipe, so this profile only reaches Full when the user sets it.
- **Decision (BAD-809):** the `qaHome` limit applies at Auto, the default level. No look change was made.

**Idle Home at Auto, the level the budget applies to.** Release build of `d5a5d67`, `lowend.sh idle-home 3` with no
`PERF_FX_LEVEL`, 600 s each, all three `valid`, exit 0. Each result JSON now carries `fxEffects`: requested `auto`,
auto guess `reduced` (reasons `software-rendering`, `few-cores`; llvmpipe). Runs 1 and 2 predate that field; run 2's
app log shows the same guess. Run 3 is a rerun: the first run 3 was cut off before its sampler wrote a result.

| Level | Runs | CPU avg % (per run) | Median CPU % | Wake-ups/s | PSS avg MB | `qaHome` limit |
|---|---|---|---|---|---|---|
| Auto (= Reduced) | 3 | 1.40, 1.07, 1.12 | **1.12** | 15.5 | 439 | 2.0 |

Idle Home at Auto is within the limit; the 4% figure above is Full on a software renderer only. Full on a real GPU
cannot be measured on bd-server and stays unknown.

## Not yet measured

- **Watch Together** is measured (row above, `scripts/perf/scenarios.mjs watch-together`, 3 runs, resource-class gate, steal
  3.0/4.2/5.6%; wake-ups 122/s, rchar 0.40 MB / wchar 0.86 MB per run, 3 procs). Limits: the guest is a relay-protocol client
  using the QA guest account (`scripts/perf/wt-guest.mjs`), not a second Prexu app, so only the host is measured; the relay is
  a local release build, not the production relay; the Xvfb screenshot of the playing host is black, so video rendering was
  confirmed only by the relay events (invite, join, `session_started`), not visually. RSS is ~220 MB above idle Home (645 MB).
- **2 h session**: measured, see "2 h mixed session" below (resource class only; play/stop step broke after 15 plays).
- Network request count and bytes per endpoint: only the downloads-pause scenario is proxied, per host not per path (HTTPS).

## 2 h mixed session (BAD-697, 2026-12-12)

`scripts/perf/mixed-session.sh 7230 <outdir> mixed-2h`, debug build (`.bad676-target/debug/prexu`, Vite dev frontend),
Linux Xvfb/llvmpipe, Prexu QA Test Server, 07:32-09:42 UTC on bd-server, one run (no retry by design). 714 samples at 10 s,
sampled window 7185 s, `complete: true`. **`validResources: true`, `validTiming: false`** (`timing class: cpu steal averaged
5.45% (max 5%)`), so the sampler exited 0. Only resource-class numbers are quoted; CPU %, wake-ups and frame figures from
this run are not.

| Metric | Value |
|---|---|
| RSS, process tree (6 procs) | avg 1423 MB, peak 1571 MB, **slope +152 MB/h** (least squares over the window) |
| PSS | avg 1196 MB, peak 1344 MB |
| `prexu` RSS avg / peak | 770 / 818 MB |
| `WebKitWebProces` RSS avg / peak | 573 / 676 MB |
| File descriptors, first / last / peak | 195 / 190 / 195 (no growth) |
| Sockets, first / last / peak | 45 / 37 / 45 (no growth) |
| timerfds, first / last / peak | 8 / 8 / 8 (no growth) |
| Threads, first / last / peak | 130 / 154 / 157 |
| Live JS timeouts / intervals | 2 / 6 throughout |
| DOM nodes, first / last | 2180 / 2300 (steps once, flat after) |
| Steal | avg 5.45%, peak 12.2%; machine CPU PSI ok in 97.9% of samples |

- **RSS grows ~150 MB/h over 2 h; FDs, sockets, timerfds, JS timers and DOM nodes do not.** So the growth is not a handle,
  timer or DOM leak seen from the page. The per-process split of the slope was not recorded (the sampler stores averages
  and peaks per process, not a series), so this run does not say whether `prexu` or the WebKit web process grows.
  Not shown: whether it plateaus (a 2 h slope on a debug build cannot tell a leak from allocator/cache growth).
- **The mixed session did not exercise playback after cycle 15.** `mixed-session` row FAIL: 52 cycles, 37 errors, all of
  `play-stop` (`failedSteps: {play-stop: 37}`); 15 plays succeeded, then every later cycle failed that step (errors
  start at cycle 16, about 40 min in). The driver's failure reason is not logged, so driver vs product is undetermined;
  filed for diagnosis. About 70% of the window therefore had no play/stop load, and the slope above is for a session
  that was mostly home / libraries / detail / settings / idle.
- Not claimed: release-build numbers, GPU numbers, a 4 h run.

## CI regression gates (BAD-643, bead `prexu-wl3b.4`)

Budgets live in one file, `scripts/perf/budgets.json`: `limit = measured x (1 + marginPct/100)`. Change a value
only together with this section and say why in the commit. A miss fails the job and prints every metric.

| Gate | Where it runs | Command |
|---|---|---|
| JS / CSS / critical-path gzip | `ci.yml` `linux-build`, every push and PR | `node scripts/perf/check-size.mjs bundle` (after `npm run build`) |
| Size-gate negative controls | `ci.yml` `ci`, every push and PR | `node --test scripts/perf/check-size.test.mjs` |
| Headless, signed out | `ci.yml` `perf-gates`, every push and PR | `bash scripts/perf/gate-headless.sh --profile signedOut` |
| AppImage / `.deb` size | `release.yml` Linux job (main pushes that touch packaging, tags, manual runs) | `node scripts/perf/check-size.mjs installers --bundle <tauri bundle dir>` |
| Headless, signed-in Home + Movies | lab only, bd-server | `PREXU_QA_PLEX_AUTH=… bash scripts/perf/gate-headless.sh --profile qaHome` |

**Size budgets.** gzip level 9, so the measure is deterministic for a given build. Critical path = the JS/CSS files
`dist/index.html` loads before first paint (entry, `vendor-react`, `vendor-tauri`, CSS). Margin 5%: a build is
byte-stable, so 5% (about 30 KB of JS gzip, 5.6 MB of AppImage) is real growth, not noise.

| Metric | Measured | Source | Limit |
|---|---:|---|---:|
| JS gzip, all chunks | 607,899 B | `npm run build` on `7dbc006` | 638,293 B |
| CSS gzip | 12,046 B | same | 12,648 B |
| Critical path gzip | 211,909 B | same | 222,504 B |
| AppImage | 117,271,032 B | release run 48665059628 (`bb64281`) | 123,134,583 B |
| `.deb` | 9,248,728 B | same | 9,711,164 B |

The AppImage is only built by `release.yml` (it compiles LGPL mpv/FFmpeg, about 15 min), which does not run on every
push or PR. So the installer gate runs whenever a Linux candidate is built, not per PR.

**Headless budgets.** `gate-headless.sh` starts one systemd scope with the BAD-674 low-end limits (`CPUQuota=200%`,
`MemoryMax=3G`, `MemorySwapMax=1G`, `taskset -c 0-3`): the user manager on bd-server, root systemd through `sudo -n`
on GitHub runners. `headless-gate.mjs` runs the release app (`--features tauri/custom-protocol`) in Xvfb with Mesa
software GL, 3 runs, fresh profile each, and gates the **median**. Per run: cold-start timings (window mapped,
`app_ready` logged, first screen settled = differs from the first frame and then unchanged for 3 polls at 500 ms), then
20 s settle and 60 s of `/proc` sampling at 1 s: idle CPU % of one core, RSS and PSS summed over the UI, web and
network processes, web-process RSS (web-process PSS reported, not gated). A run that fails during setup (Xvfb, window, sign-in) is
retried, at most 2 extra attempts, and printed as `setup, not a budget`; fewer than 3 completed runs fails the gate. The
first `main` run lost one run to a 5 s Xvfb start-up wait, now 30 s. If no scope can be created, the output says
`NOT constrained` and limits are multiplied by the BAD-674 unconstrained/low-end ratio (`unconstrainedScale`: CPU 0.89,
RSS 0.99, settled 1.05).

Margins: memory 10% (3-run spread under 1% in every measurement, so 10% is about 60 MB of growth); timings 50% (home
settled has about 1.5 s granularity and the window time spread 34% across 3 clean runs, 815-1093 ms); idle CPU 100% (values under 1.2% where one stray
wake-up moves the figure by 0.1 point; a real idle-work regression is several times larger, see the demo below).

| Profile | Metric | Measured (median of 3) | Source | Limit |
|---|---|---:|---|---:|
| signedOut | window / app_ready / settled ms | 1068 / 2422 / 4395 | BAD-643 low-end run on `7dbc006` (BAD-674 did not measure signed out) | 1602 / 3633 / 6593 |
| signedOut | idle CPU % | 0.37 | same | 0.74 |
| signedOut | RSS / PSS / web RSS MB | 588 / 384 / 287 | same | 647 / 422 / 316 |
| qaHome | window / app_ready / settled ms | 804 / 1443 / 7541 | BAD-674 low-end cold start | 1206 / 2165 / 11312 |
| qaHome | idle CPU % on Home | 1.0 | BAD-674 low-end `idle-home` | 2.0 |
| qaHome | RSS / PSS on Home MB | 644 / 441 | BAD-674 low-end `idle-home` | 708 / 485 |
| qaHome | web RSS on Home MB | 337 | BAD-643 low-end run (not in the BAD-674 table) | 371 |
| qaHome | RSS / PSS after Movies grid MB | 648 / 444 | BAD-674 low-end `movies-scroll` | 713 / 488 |
| qaHome | web RSS after Movies grid MB | 334 | BAD-643 low-end run | 367 |

**Effects level.** Every `qaHome` limit applies at the **Auto** visual-effects level: a fresh profile with no stored
choice, which resolves to Reduced under Xvfb/llvmpipe. A `PERF_FX_LEVEL=full` run measures a level a software-rendered
user only gets by choosing it, and is not compared with these limits (decision on BAD-809, 2026-12-12; Full costs
about 4% idle CPU here, see "Cheaper rotation attempts").

BAD-643's own qaHome low-end run on `7dbc006` (3 runs) gave settled 9233 ms, idle CPU 1.09%, RSS 647 / PSS 444 MB on
Home and 644 / 440 MB after the Movies grid: within every limit above, and within 1% of BAD-674 on memory. Home
settled is slower than BAD-674's 7541 ms on this build; that is inside the 50% margin and was not investigated here.

First GitHub run (ubuntu-24.04 runner, run 48708827298, commit `58fd4ba`): the runner's user manager created the
scope (`cpu.max=200000 100000`, `memory.max=3G`), so limits were not scaled. Medians: window 524 ms, app_ready 1223 ms,
settled 2757 ms, idle CPU 0.14%, RSS 566 / PSS 379 / web RSS 281 MB. The runner starts faster than bd-server, so the
timing limits there have more headroom than the 50% margin; the memory figures are within 4% of the budget baseline.

**Why signed out in CI.** GitHub runners have neither the QA credential (`PREXU_QA_PLEX_AUTH` is not a repository
secret, and PR runs from forks would not receive it) nor a route to the QA Plex server. The signed-out gate still
covers the app shell, startup path, WebKit processes and anything that runs on a timer at the root; Home and Movies-grid
budgets run on bd-server with `--profile qaHome`. Extending CI to a signed-in Home needs a credential-free Plex stand-in
and is not done.

**Failing-gate demonstrations (bd-server, low-end scope, 2026-12-11).**

- Inflated build: a 64 KB random-string module imported from `src/main.tsx`. `check-size.mjs bundle` exit 1:
  `FAIL jsGzipBytes: 674315 B (+10.93%; limit 638293 B)`, `FAIL criticalGzipBytes: 278305 B (+31.33%; limit 222504 B)`.
- Planted idle timer: `setInterval` that busy-waits 20 ms every 250 ms in `src/main.tsx`, release rebuild. Gate exit 1:
  `FAIL idleCpuPct: median 8.29 [8.23, 8.29, 8.32] (limit 0.74)`; every other metric passed. The unmodified build
  passed all metrics in the same session (idle CPU 0.35).

**GPU-only scenarios (manual lab check, not CI).** Playback CPU/GPU, dropped frames and frame times need a real GPU and
compositor, which no CI runner has. Before a release, or after a change to the player, compositor or WebKit flags,
run on the GPU lab (nvidia-pc) and compare with the tables in "Linux GPU playback, RTX 5090" and "Dropped-frame
fallback" below: `scripts/perf/gpu-lab-idle5.sh` (idle Home, hardware GL), `scripts/perf/linux-gpu-scroll-soak.sh` and
`linux-gpu-detail-soak.sh` (scroll and detail soaks), and the BAD-673 playback runs. Record the result in this file.
A figure worse than the published one by more than the margins above (memory 10%, CPU or frame time 50%) is a
regression bead.

---

# Static footprint (BAD-642, bead `prexu-wl3b.3`)

Audited 2026-12-07 from `main` @ `22f73c2` (CI run
[47759153950](https://github.com/nwilliams22/prexu/actions/runs/47759153950), Linux
bundle artifact `linux-bundles-22f73c2751e29b98cd6dabeb75c81cdfd92a6958`). Build host:
bd-server, node v26.3.1, cargo 1.94.1. All sizes in bytes unless noted. No application
code was changed; this is measurement.

## 1. JS/CSS bundle

`npm run build` on the audited commit: 52 files in `dist/assets`,
1,828,677 B raw (1.74 MiB), 579,089 B gzip (0.55 MiB).

| chunk | raw B | gzip B | share (raw) |
| --- | ---: | ---: | ---: |
| `hls-D02re3bK.js` (hls.js, dynamic `import` from `useHlsLoader.ts:43`) | 521,929 | 160,901 | 29% |
| `index-DeRUMDlf.js` (entry: App shell, routes, shared context/hooks) | 505,188 | 154,916 | 28% |
| `Player-DBOCGMg_.js` (lazy chunk, loaded via `lazy(() => import("../pages/Player"))` in `src/components/PlayerOverlay.tsx:38`) | 175,581 | 51,115 | 10% |
| `vendor-react-BD-vx4DW.js` (react + router + query) | 106,631 | 35,982 | 6% |
| `ItemDetail-BpMByxWx.js` | 60,483 | 17,278 | 3% |
| `Settings-CvPx_IBV.js` | 55,677 | 17,834 | 3% |
| `LibraryView-CegsrbKP.js` | 42,721 | 14,283 | 2% |
| `usePlayAction--6fkQ4pG.js` (shared hook chunk) | 34,001 | 10,300 | 2% |
| `Dashboard-CTFPBdG6.js` | 32,529 | 10,738 | 2% |
| `Requests-BO16bDEs.js` | 30,784 | 9,816 | 2% |
| 42 remaining files (incl. 4 CSS) | 403,690 | 71,190 | 22% |

**Verified chunk placement** (each string literal mapped to the chunk that defines
it, at the audited commit):

| module | chunk |
| --- | --- |
| `src/App.tsx`, `src/components/PlayerOverlay.tsx` | `index` |
|     `src/hooks/player/useNativePlayer.ts` (47,491 B source), `src/hooks/usePlayer.ts` (30,365 B), `src/pages/Player.tsx` (44,819 B), `src/components/player/ControlsBottomBar.tsx`, `src/services/plex-playback.ts`, `src/services/tauri-loader.ts` (via `useHlsLoader`) | `Player-DBOCGMg_.js` |
| `src/services/api-cache.ts`, `src/utils/dashboardPrefetch.ts`, `src/services/plex-api.ts`, `src/hooks/usePreferences.ts`, `src/services/logger.ts`, `src/contexts/PlayerContext.tsx` | `index` |
| `src/hooks/usePlayAction.tsx` (9,172 B source) | own chunk `usePlayAction--6fkQ4pG.js` (34,001 B compiled; Vite auto-split; imported by LibraryView, Dashboard, CollectionDetail, PlaylistDetail, WatchHistory) |
| `hls.js` | own chunk `hls-D02re3bK.js`, only loaded by `await import("hls.js")` at `src/hooks/player/useHlsLoader.ts:43` |
| react/react-dom, react-router-dom, @tanstack/react-query | `vendor-react-BD-vx4DW.js` |

Consequently the critical path (`index` 505 KB + `vendor-react` 107 KB) does **not**
contain the player engine, and hls.js only loads when the HTML5 branch is actually
used. `usePlayAction.tsx` is already isolated in its own chunk because it is shared
between the lazy page chunks and the entry.

**Code-split candidates (ordered by saving):**

1. **Split the `Player-DBOCGMg_.js` subgraph into two chunks** —
    `src/pages/Player.tsx` (44,819 B source) currently ships both the native-mpv engine
    path and the HTML5 fallback path (`useNativePlayer.ts` 47,491 B source,
    `usePlayer.ts` 30,365 B source) in one lazy chunk (175,581 B compiled). The HTML5
   branch is a runtime fallback and never runs on native-capable sessions; putting
   `useHlsLoader`-dependent code behind a second dynamic import would save
   ~40–60 KB raw out of the lazy `Player` chunk.
 2. **Largest modules in the critical `index` chunk** (verified placement in the
    table above; largest raw source size first): `src/services/plex-api.ts` (28.5 KB),
    `src/hooks/useDownloads.ts` (20.6 KB), `src/contexts/PlayerContext.tsx` (18.7 KB),
    `src/services/api-cache.ts` (7.2 KB), `src/hooks/usePreferences.ts` (1.5 KB).
    `src/hooks/usePlayAction.tsx` (9,172 B source) is already auto-split into its own chunk
    and `src/pages/Settings.tsx` into the `Settings` page chunk. A `manualChunks`
    split of `plex-api.ts` (+ its `api-cache.ts` helper) into a `vendor-plex` chunk
    would not change first-paint weight but would isolate the largest single API
    surface from entry churn (cache-stability gain on every plex-api edit).
 3. **`zod`** appears in the entry graph (used by `src/types/preferences.ts` and the
    settings schema). A `manualChunks: { "vendor-zod": ["zod"] }` split would not
    change the critical-path size but would isolate it from future entry churn.
 4. **Not candidates (already optimal):** `hls.js` (521,929 B) loads only via
    `await import("hls.js")` at `src/hooks/player/useHlsLoader.ts:43` on the HTML5
    path; the 4 Tauri plugins all use dynamic `import` and land in
    `vendor-tauri-Dly70u2_.js` (17,484 B);     `usePlayAction.tsx` is already auto-split
    into its own 34,001 B chunk; react/react-router/react-query are already in
    `vendor-react-BD-vx4DW.js` (106,631 B).

## 2. Linux installers (CI artifact, commit 22f73c2)

| artifact | size B |
| --- | ---: |
| `Prexu_0.9.0_amd64.AppImage` | 118,262,264 |
| `Prexu_0.9.0_amd64.deb` | 10,430,834 |
| `Prexu-0.9.0-1.x86_64.rpm` | 10,431,592 |
| artifact total (incl. `evidence/` + docs) | 153,136,512 |

Windows (NSIS/MSI) and macOS artifacts are not built by the CI run for this commit
(`release.yml` currently uploads `linux-bundles-*` only); the Windows candidate comes
from the separate `windows-candidate.yml` workflow — see `docs/windows-candidate.md`.

### AppImage largest contents (uncompressed: 339,811,517 B = 323.6 MiB)

| path | bytes | % of AppImage |
| --- | ---: | ---: |
| `usr/lib/libwebkit2gtk-4.1.so.0` | 95,183,864 | 28.0% |
| `usr/lib/libjavascriptcoregtk-4.1.so.0` | 32,503,928 | 9.6% |
| `usr/lib/libicudata.so.74` | 30,798,984 | 9.1% |
| `usr/bin/prexu` | 30,500,752 | 9.0% |
| `usr/share/doc/prexu/media/ffmpeg.tar.xz` | 11,050,340 | 3.3% |
| `usr/lib/libavcodec.so.61` | 15,335,008 | 4.5% |
| `usr/lib/libplacebo.so.338` | 8,849,520 | 2.6% |
| `usr/lib/libgtk-3.so.0` | 8,349,408 | 2.5% |
| `usr/lib/librsvg-2.so.2.50.0` (+ `.so.2`, `.so` symlinks) | 6,714,296 × 3 | 6.0% |
| `usr/lib/libcrypto.so.3` | 5,426,480 | 1.6% |
| `usr/lib/libmpv.so.2` | 2,272,869 | 0.7% |
| `usr/share/doc/prexu/media/mpv.tar.gz` | 3,494,313 | 1.0% |
| `usr/share/doc/prexu/media/*` total | 15,292,177 | 4.5% |
| `usr/lib` total | 293,442,812 | 86.4% |
| `usr/share` total | 15,769,081 | 4.6% |
| `.` (squashfs) | 339,754,771 | 100% |

Bundled libraries (per `BUILD.txt`): LGPL-mode libmpv2 (mpv 2.50 / FFmpeg 7.1.5),
GTK3, WebKitGTK 4.1, ICU 74, dav1d/libaom/libdav1d decoder stack, glibc-compatible
libstdc++, libvulkan/va. No proprietary codecs.

**Debug symbols**: the shipped binary is **not stripped**. Measured with
`strip --strip-all` on a copy: 30,500,752 B → 22,589,896 B, a **saving of
7,910,856 B (7.54 MiB, 26%)** of symbol/dynamic-table overhead. Bundled shared
libraries (.so) *are* already stripped (`mpv`, `webkit2gtk`, `avcodec` all report
`stripped`). See §4 for the release-profile gap.

**Fixed by `fee6bc7` (bead `prexu-wl3b.6`, BAD-702):** `[profile.release] strip =
"symbols"` in `src-tauri/Cargo.toml`. Release run
[48101069117](https://github.com/nwilliams22/prexu/actions/runs/48101069117)
(`workflow_dispatch` on `fee6bc7`) against the previous `main` Release run
[48053846611](https://github.com/nwilliams22/prexu/actions/runs/48053846611)
(`29e8d38`, unstripped; `git log 29e8d38..fee6bc7^ -- src-tauri` is empty, so this is the only Rust change between them):

| artifact | `29e8d38` B | `fee6bc7` B | change |
| --- | ---: | ---: | ---: |
| `usr/bin/prexu` (AppImage, `file`: *stripped*) | 31,771,104 | 23,849,440 | −7,921,664 (−24.9%) |
| `usr/bin/prexu` (`.deb`) | — | 23,804,936 | — |
| `Prexu_0.9.0_amd64.AppImage` | 118,458,872 | 117,221,880 | −1,236,992 (−1.0%) |
| `Prexu_0.9.0_amd64.deb` | 10,636,352 | 9,213,788 | −1,422,564 (−13.4%) |
| `Prexu-0.9.0-1.x86_64.rpm` | 10,620,974 | 9,215,612 | −1,405,362 (−13.2%) |

The installed binary shrinks by the predicted ~7.9 MB, but the **AppImage only drops
~1.2 MB, not the ~8 MB estimated below**: the AppImage, `.deb` and `.rpm` are
compressed, and symbol tables compress far better than code. The download saving is
the compressed size of the symbols, not their raw size.

**Dead weight in the AppImage**: `usr/share/doc/prexu/media/` (15,292,177 B
uncompressed ≈ 15 MB) holds mpv + ffmpeg source tarballs, meson/config logs, and
LICENSE files. It is not runtime data. The `.deb` (verified: no `usr/share/doc` in its
file list) does **not** ship this tree, so the saving is AppImage-only — roughly
13–15 MB of the 118 MB AppImage, the largest single AppImage saving outside the
95 MB WebKitGTK stack. It is kept in the AppImage for LGPL compliance documentation;
a license-only README can replace the source tarballs if a smaller AppImage is wanted.

### `.deb` content (10,430,834 B, 17 files)

The `.deb` ships `usr/bin/prexu` (30,478,584 B, same unstripped binary) plus the
desktop-entry and 6 icon PNGs — 17 file-entries, 10,430,834 B compressed.
`libmpv`, `libavcodec`, and WebKit are *not* bundled — the deb's `Depends`
(`libmpv2, libssl3t64, libwebkit2gtk-4.1-0, libgtk-3-0`) resolve to distro
packages. The AppImage ships the full media stack bundled (339,811,517 B
uncompressed, dominated by the 95 MB WebKitGTK library), which is why it is
11× the .deb.

## 3. Dependencies

### npm (`npx depcheck`, commit 22f73c2)

| finding | package | note |
| --- | --- | --- |
| unused devDependency | `babel-plugin-react-compiler` | not imported anywhere in `src/`; still on the `@vitejs/plugin-react` babel pipeline config, so it *is* active at build time — depcheck's static-analysis verdict is a false positive. **Leave as-is.** |
| missing dependency | `playwright` (via `@playwright/test`) | imported by `scripts/real-journeys/relay.mjs`; covered by the `@playwright/test` peer-dep already in devDependencies. False positive. **Leave as-is.** |

Total genuine unused: **0**. 15 production packages, 10 dev packages, 192 node_modules
tree. No orphan transitive packages at the top level.

### `src-tauri` (21 direct crates at commit 22f73c2)

All 10 `tauri-plugin-*` plugins listed in `Cargo.toml` are referenced from
`src-tauri/src/` (each appears in at least one source file). `base64 = "0.22"` is
declared as a dependency but **no source file in `src-tauri/src/` imports it** —
flag for removal after re-checking the Windows-only `libmpv2`/`libmpv2-sys` paths
(they resolve base64 internally through their own dep, not this crate).

### `relay-server` (20 direct crates at commit 22f73c2)

| finding | crate | note |
| --- | --- | --- |
| unused dependency | `uuid = { version = "1", features = ["v4"] }` | not imported anywhere in `relay-server/src/` or `relay-server/tests/` at the audited commit (grep for `uuid`: 0 hits). **Candidate for removal** — no saving in a shipped binary (relay isn't shipped as a user artifact), it only reduces build deps and supply-chain surface. |
| used, keep | `urlencoding = "2"` | used 3× in `relay-server/src/tmdb_proxy.rs` (lines 109, 127, 145). Not a candidate. |

Relay builds in CI (`cargo clippy --all-targets -- -D warnings` + `cargo test`) but is
not shipped as a user artifact.

## 4. Release profile

**Neither Cargo manifest declares a `[profile.release]` section.** `grep -n profile
src-tauri/Cargo.toml relay-server/Cargo.toml` returns no match; `cargo build --release`
falls back to the Cargo defaults:

| setting | default | in-repo value today | effect when missing |
| --- | --- | --- | --- |
| `opt-level` | `3` | 3 (default) | n/a |
| `lto` | `false` | **`"fat"` since prexu-wl3b.7** (was false) | no cross-crate inlining / DCE; binary is 10–30% larger and 5–20% slower for the Tauri + wry + tokio graph |
| `codegen-units` | `16` | **1 since prexu-wl3b.7** (was 16) | more, smaller .o outputs; each module inlined independently — larger final binary |
| `strip` | `false` | **`"symbols"` since `fee6bc7`** (was false) | **7.91 MB (measured: `strip --strip-all` on the shipped 30.5 MB binary §2)** |
| `panic` | `unwind` | unwind | `panic="abort"` removes unwind tables (~5–10% for tokio-heavy crates); Tauri panics are fatal either way |
| `overflow-checks` | `false` (release) | off (default) | n/a |
| `debug` | `false` | `false` for release | CI builds the installer with `cargo build --release` (via `tauri build`), so `cfg(debug_assertions)` dev-only branches are NOT in the shipped binary — confirmed by the app-data dir's `logs/` holding only Info-level output |

**The shipped `usr/bin/prexu` is 30.5 MB and unstripped.** `strip --strip-all` of a
copy removes 7,910,856 B (7.54 MiB, 26%) — symbol tables plus the non-dynamic
strtab (measured §2).

**Concrete size-effect estimates of adding `[profile.release]` to `src-tauri/Cargo.toml`:**

| added setting | saving on the 30.5 MB binary | notes |
| --- | ---: | --- |
| `strip = "symbols"` | **7.91 MB (measured)** | smallest change, biggest single saving, zero behavioral change |
| `lto = "thin"` | est. ~1–3 MB | `lto = "fat"` gives slightly more at 2–5× longer link time |
| `codegen-units = 1` | est. ~0.5–1 MB | only worth enabling together with LTO |
| `panic = "abort"` | est. ~1–2 MB (unwind tables removed) | review Tauri's panic-handler path first |
| `opt-level = "z"` | est. ~0.5–1.5 MB, slower runtime | use only if AppImage size matters more than speed |

A strip-only change would take the 30.5 MB binary to **22.6 MB** and the AppImage
from 118 MB to ~110 MB. Strip + LTO-thin + codegen-units=1 together would
plausibly reach ~18–20 MB.

**Measured after `strip = "symbols"` landed (`fee6bc7`, §2):** the binary went from
31.77 MB to 23.85 MB (−7.92 MB, matching the estimate), but the AppImage went from
118.46 MB to only 117.22 MB (−1.24 MB) — the ~110 MB AppImage estimate above was wrong
because it subtracted uncompressed bytes from a compressed image. `.deb`/`.rpm` each
drop ~1.4 MB (−13%). `relay-server` is deliberately left unstripped: it is not a
user artifact, and keeping symbols preserves function names in server panic
backtraces. The remaining rows (LTO, codegen-units, panic) are bead `prexu-wl3b.7`.

**Measured LTO + `codegen-units = 1` (`prexu-wl3b.7`, BAD-741).** The three profiles were
built clean from the same source (`62a7b51`) on bd-server, one after another, each with
its own empty `CARGO_TARGET_DIR`. The command was `time cargo build --release --features
tauri/custom-protocol`, with `CARGO_PROFILE_RELEASE_LTO` / `CARGO_PROFILE_RELEASE_CODEGEN_UNITS`
overriding the profile. Each size is the stripped `target/release/prexu`:

| profile | binary (B) | vs base | clean build |
| --- | ---: | ---: | ---: |
| `strip` only (base) | 23,863,696 | — | 271 s |
| + `lto = "thin"`, `codegen-units = 1` | 20,222,112 | −15.3% | 630 s |
| + `lto = "fat"`, `codegen-units = 1` | **18,414,632** | **−22.8%** | 850 s |

`src-tauri/Cargo.toml` uses **fat**, which is 1.8 MB (9%) smaller than thin for about
3.7 min more build time. The release build runs on release tags, on Release workflow
dispatches, and in the CI `perf-gates` job (`cargo build --release`), so that job gets
longer by the extra link time. `panic = "abort"` is not adopted.

`relay-server/Cargo.toml` keeps the Cargo defaults on purpose. The relay is not a user
artifact and the release workflow does not build it. It is a small systemd service, so a
smaller binary gains almost nothing, and LTO would only slow its builds and deploys.

## 5. Storage growth (real `com.prexu.client` app-data dir on Linux)

App-data root per this install: `~/.local/share/com.prexu.client/`.

| path | size | cap / rotation | bounded? |
| --- | ---: | --- | --- |
| `logs/` (tauri-plugin-log) | 20,480 B (1 log + .prev) | `max_file_size(20,000,000)` + `RotationStrategy::KeepOne` (`src-tauri/src/lib.rs:704-716`) | **Yes** — hard 20 MB cap, 1-file rotation |
| `localstorage/*.localstorage` (Webkit2gtk SQLite KV) | 65,536 B on this install | WebKit SQLite table `kv`; app writes ~20 keys below | **No — key set grows per server / per library section** |
| `WebKitCache/Version 17/` (blob + record cache) | **15,728,640 B (15 MB)** on this install (audit) | Since prexu-wl3b.9 / BAD-729: WebKit cache model `DocumentViewer` (`src-tauri/src/webkit_stability.rs`), disk capacity 0 | **Yes** — measured 8 B (salt only) after an 8-min browse vs 15.8 MB with WebKit's default model; see below |
| `CacheStorage/salt` | 8 B | — | n/a (placeholder) |
| `storage/salt` (plugin-store salt) | 8 B | — | n/a |
| `secure-store.json` (plugin-store — auth tokens) | 2 B on this install | plugin-store, no size cap | **No — but keys are stable, bounded by login count** |
| `download-artwork.json` (plugin-store) | not present on this install | per-entry cap 256 KB (`MAX_BYTES`); LRU-bounded to 500 entries / 20 MB of data-URL text (`MAX_ARTWORK_ENTRIES`, `MAX_ARTWORK_STORE_CHARS`) | Yes (prexu-wl3b.11) — entry deleted with its download, unlisted entries pruned at launch, LRU eviction on every write |
| `hsts-storage.sqlite` | 12,288 B | WebKit-managed | bounded |
| `mediakeys/v1/` | ~4 KB | CDM-managed | bounded |

### localStorage keys written by this app (per `src/services/storage/backends.ts`)

`STORAGE_KEYS` (non-secure, `localStore`):

| key | purpose | bounded? |
| --- | --- | --- |
| `server_data` | remembered Plex server | yes (1 entry) |
| `client_identifier` | per-user UUID | yes |
| `prexu_relay_url` | relay URL override | yes |
| `prexu_preferences` | per-user prefs | yes (stable shape) |
| **`prexu_preferences_${userId}`** | per-user prefs (one key per user id) | **grows with the count of logged-in user ids** |
| `prexu_content_requests` | recent request list | **unbounded — append-only list** |
| `prexu_requests_last_read` | last read timestamp | yes |
| `prexu_dismissed_recommendations` | dismissed recs | **unbounded — append-only set** |
| `prexu_recent_searches` | search history | **unbounded — list, no max size** |
| `prexu_section_last_seen` | last-seen per section id | **unbounded — 1 entry per section id** |
| `prexu_app_last_launch` | last launch ts | yes |
| `prexu_parental` | parental controls | yes |
| **`prexu_downloads`** | **full DownloadItem[] list (artwork excluded)** | **unbounded — one entry per file downloaded, per server** |
| `prexu_pending_watch_sync` | outstanding watch-state syncs | **unbounded — grows if syncs fail and are not ack'd** |
| `prexu_invite_notification_volume` | volume | yes |
| `prexu_invite_notification_sound` | sound setting | yes |
| **`prexu_library_filters:${sectionId}`** | **playback position / filter state per section** | **unbounded — one entry per library section ever opened** |
| `prexu_secure_migration_done` | one-shot flag | yes |
| `prexu.lastNonPlayerRoute` | last non-player route | yes |

`STORAGE_KEYS.AUTH`, `ADMIN_AUTH`, `ACTIVE_USER` are **secure** (in `secure-store.json`)
per the `SECURE_KEYS` set in the same file.

`prexu_cache:${key}` (from `src/services/api-cache.ts:15` and
`src/utils/dashboardPrefetch.ts`):
- **per-server × per-section TTL cache** — `prexu_cache:dashboard:${uri}:${section}`
  (movies / shows / deck)
- `prexu_cache:library-sections:${uri}` (30 min TTL)
- item-detail and previews entries were listed here at the audit; they are memory-only
  now (prexu-wl3b.12 re-check), and the remaining keys are bounded by `cacheSweep()`

`prexu_scroll_<route>` (from `src/hooks/useScrollRestoration.ts:4`): one entry per
distinct route ever visited. Unbounded if routes contain ratingKeys (e.g.
`/library/:id/:section` style paths).

`prexu.volume` / `prexu_volume` (from `src/services/plex-playback.ts:375`): yes, bounded.

`mini-player.rect` (from `src/utils/mini-rect.ts:195`): yes, bounded.

### Unbounded / semi-unbounded stores (concrete list for bead filing)

1. **`WebKitCache/Version 17/`** — **15 MB on this install** (one 13 MB record set
   `35B92BE3.../Resource/*` holding 984 KB blobs × N + 1.6 MB blob store). HTTP response
   body cache. **Fixed (prexu-wl3b.9 / BAD-729):** WebKitGTK's default cache model
   (`WebBrowser`) sizes the network process's disk cache from free disk space, so it had
   no practical bound. Prexu now sets `WEBKIT_CACHE_MODEL_DOCUMENT_VIEWER` on its web
   context, which sets the disk cache capacity to 0. A smaller explicit cap is not
   possible: WebKitGTK exposes no disk-cache size setting, only the model. Turning the
   cache off costs nothing on a cold start (an empty cache is empty). After a restart,
   posters are fetched again from the Plex server instead of read from disk; metadata
   is still served from Prexu's own `prexu_cache:*` entries.
   Measured 2026-12-09, bd-server Xvfb, same debug binary, fresh profile per arm,
   `PREXU_JOURNEY_MIXED_SESSION=1 PREXU_JOURNEY_MIXED_SECONDS=480
   PREXU_JOURNEY_MIXED_DETAILS=20` against the Prexu QA Test Server (4 cycles of Home, every
   library scrolled, 20 + 2 detail pages, QA Pattern play/stop, settings; 0 errors in
   both): `du -sb <profile>/data/com.prexu.client/WebKitCache` was **15,819,311 B** at
   the end with `PREXU_WEBKIT_DEFAULT_CACHE_MODEL=1` (WebKit default, the pre-fix
   behaviour; 10.7 MB after 111 s), and **8 B** throughout with the fix.
2. **`prexu_downloads`** — the full `DownloadItem[]` array with all fields except
   `artworkDataUrl`. **Unbounded** — one row per download per server.
3. **`prexu_cache:*`** — TTL entries in localStorage, deleted on expiry only when the
   same key was read again. **Fixed (prexu-wl3b.12 / BAD-805):** `cacheSweep()` in
   `src/services/api-cache.ts` drops every expired or corrupt entry, then evicts the
   oldest live entries until the total is at most 2 MB (UTF-16 bytes of key + value). It
   runs at startup (`src/main.tsx`), after every 50 persistent `cacheSet`s, and once
   before retrying a write that hit the quota. Re-checked at that fix: only per-server
   keys persist (`library-sections:${uri}` and `dashboard:${uri}:{movies,shows,deck}`);
   item-detail and preview entries are memory-only, so a large browse no longer adds a
   key per item. Real-app measurement: `PREXU_JOURNEY_CACHE_SWEEP=1` in
   `scripts/real-journeys/native.mjs` (see its README).
4. **`prexu_recent_searches`** — unbounded append-only list.
5. **`prexu_dismissed_recommendations`** — unbounded append-only set.
6. **`prexu_library_filters:${sectionId}`** — 1 entry per section id ever opened.
7. **`prexu_preferences_${userId}`** — 1 entry per user id ever used.
8. **`prexu_scroll_<route>`** — 1 entry per distinct route.
9. **`prexu_content_requests`** — unbounded append-only list.
10. **`prexu_pending_watch_sync`** — unbounded if ack/sync fails silently.
11. ~~**`download-artwork.json`** (plugin-store) — one base64 data-URL entry per
    (server, ratingKey), unbounded in entry count.~~ Fixed (prexu-wl3b.11): the
    store is LRU-bounded to 500 entries and 20 MB of data-URL text, on top of
    per-download deletion and launch-time pruning. A unit test drives a
    1000-download churn at the 256 KB worst case and holds the file under 25 MB.

Bounded: logs (20 MB cap), `secure-store.json` (bounded by login count), HSTS, mediakeys.

---

# Linux GPU playback, RTX 5090, current main (BAD-673, bead `prexu-wl3b.16`)

Measured 2026-12-08 on the GPU lab PC (RTX 5090). This is the headline table; the v0.9.0
single-run table further down is kept as the "before" baseline.

**Build under test:** CI AppImage built from `01806c9` (includes the `f585c43` hardware
decode fix and the `[player:stats]` log line from BAD-685). 3 repeats per scenario, 30 s
measurement window after a 10 s lead-in. Same fixtures and setup as the baseline below.
Raw per-run CSV, `[player:stats]` logs, gate readings and driver scripts:
`docs/perf-data/bad673-2026-12-08/`.

**The GPU was shared.** Another user kept the lab GPU busy with other work in most runs
(`nvidia-smi` sm about 25-30 % instead of about 4 % when idle; the gate allowed runs
below the busy threshold). The **GPU sm column is therefore not Prexu alone** and must not
be compared with the baseline's 3-4 %. CPU, RSS, frame and drop figures are Prexu's own
process tree. 2 runs that ended busy were discarded and re-run (kept under `x-*-busy/`).

| Scenario (3 runs each) | hwdec-current | CPU avg / peak | RSS | NVDEC % | GPU sm % (shared) | frame interval p50 / p95 | drops / decoder drops / vo-delayed |
|---|---|---|---|---|---|---|---|
| H.264 1080p direct play | nvdec x3 | 9.8 / 13 | 936 MB | 0.0 | 20.9 | 32.8 / 49.0 ms | 0 / 0 / 0 |
| AV1 10-bit 1080p direct play | nvdec x3 | 6.4 / 15 | 929 MB | 0.5 | 18.4 | 32.9 / 49.0 ms | 0 / 0 / 0 |
| 4K HEVC Main10, windowed, overlay shown | nvdec x3 | 9.6 / 16 | 1293 MB | 2.3 | 13.4 | 32.8 / 49.1 ms | 0 / 0 / 0 |
| 4K HEVC Main10, windowed, overlay hidden | nvdec x3 | 9.8 / 17 | 1264 MB | 2.4 | 19.4 | 32.8 / 49.0 ms | 0 / 0 / 0 |
| 4K HEVC Main10, paused (30 s window) | not logged (1) | 0.8 / 3 | 1199 MB | 0.0 | 23.2 | n/a | n/a |
| 4K HEVC Main10, pop-out | nvdec x3 | 5.8 / 12 | 1286 MB | 2.5 | 27.6 | 32.8 / 49.0 ms | 0 / 0 / 0 |
| 4K HEVC Main10, **fullscreen** | **nvdec x3** | 15.2 / 21 | 1310 MB | 2.4 | 32.3 | 32.8 / 49.0 ms | 0 / 0 / 0 |
| 4K HEVC Main10, forced transcode (build `29e8d38`) (2) | nvdec x3 | 9.8 / 12 | 1020 MB | 0.7 | 3.9 | 32.7 / 49.4 ms | 0 / 0 / 0 |

Means of the 3 per-run values; CPU = prexu + WebKitWebProcess + WebKitNetworkProcess, % of
one core, 1 s `/proc` samples. Drops are the per-file totals from the last `[player:stats]`
line of each run.

1. The stats line is only emitted while frames are rendering, so the paused runs have no
   `hwdec-current` reading. Hardware decode before the pause is not shown by these runs.
2. On `01806c9` the QA server returned HTTP 400 on `start.m3u8` in 7 of 8 transcode starts.
   Cause was the client: it requested `start.m3u8` without first calling the transcode
   `/decision` endpoint (BAD-690, fixed in `c33f73d`). This row is a separate 3-run
   measurement of the CI AppImage from `main` `29e8d38` (Release run 48053846611), taken
   2026-12-08 13:20-13:23 UTC with the same driver (`run.sh hevc-transcode`, BAD-693):
   3 of 3 starts played. GPU sm read 3.5-4.2 %, consistent with an otherwise idle GPU. Each run still logs about 20 mpv `HTTP error 400` lines on HLS segment
   requests in the first seconds; mpv reconnects and no frames were dropped (bead
   `prexu-y2mq`).

Readings:

- **Fullscreen now hardware-decodes in 3 of 3 runs** (baseline: software, 63.4 % CPU,
  2310 MB). It costs more CPU than windowed (15.2 vs 9.6 %) but is far below the baseline.
- No dropped, decoder-dropped or vo-delayed frames in any measured run.
- Frame interval p50 of about 32.8 ms is the render cadence of the app (about 30 frames
  per second for 24 fps clips), not the display refresh rate and not a decode time.
- The paused window is 30 s, not the 30 min of the baseline, so the memory-stability
  finding of the baseline is not re-tested here.
- CPU figures are comparable to the baseline within run-to-run spread (baseline 8.8, 7.2,
  9.4, 9.4, 0.4, 4.9 for the same scenarios, single runs).

## Baseline: v0.9.0, single runs (BAD-640, bead `prexu-wl3b.2`)

Measured for BAD-640 / `prexu-wl3b.2` on the GPU lab PC (RTX 5090) on 2026-12-07/08.

**Build under test:** released v0.9.0 `Prexu_0.9.0_amd64.AppImage`,
SHA-256 `cfaaca4cfa255e574258ac2cf5346d5182d5eb2939947e9247f1c44b73d69b7f`.
This is the latest *release*, **not** a build of `main` at the time of writing.

**Setup:** hidden 1920x1080 input session, null audio, Prexu QA Test Server fixtures,
fresh profile. CPU = prexu + WebKitWebProcess + WebKitNetworkProcess, % of one core,
1 s `/proc` samples. ctx-sw/s = sum of per-thread context switches per second, an
approximation of wake-ups. GPU = `nvidia-smi dmon` sm. Each row is a **single run**.
The GPU also served other processes on some runs, so treat figures as indicative.

| Scenario | hwdec-current | CPU avg / peak | ctx-sw/s | RSS | GPU sm avg |
|---|---|---|---|---|---|
| H.264 1080p direct play, 42 s | nvdec | 8.8 / 11.5 | ~1377 | 1062 MB | 4 % |
| AV1 10-bit 1080p direct play, 26 s | nvdec | 7.2 / 14.4 | ~122 | 944 MB | 3 % |
| 4K HEVC Main10, windowed, 60 s, overlay shown | nvdec | 9.4 / 12.5 | ~1445 | 1331 MB | 4.1 % |
| 4K HEVC Main10, windowed, overlay hidden | nvdec | 9.4 / 16 | ~1438 | 1320 MB | 4.4 % |
| 4K HEVC Main10, paused 30 min | nvdec | 0.38-0.45 / 6 | ~142 | 1263 -> 1233 MB | 0.24 % |
| 4K HEVC Main10, pop-out (480x270), 24 s | nvdec | 4.9 / 6.8 | ~1217 | 1366 MB | 3.3 % |
| 4K HEVC Main10, forced transcode (Always transcode), 60 s | nvdec | 9.3 / 13.5 | ~1405 | 1114 MB | 3.3 % |
| 4K HEVC Main10, fullscreen | **no** (software) | 63.4 / 85.9 | - | 2310 MB | - |

Readings:

- Hardware decode engaged in every run except the fullscreen one.
- Paused: the 60 Hz frame pump costs about 0.4 % of a core and memory stayed flat for
  30 min. About 140 wake-ups/s remain (`prexu-wl3b.15`).
- Hiding the overlay changed nothing measurable.
- Pop-out is cheaper on CPU than the full window. The pop-out window was only 24 s long.
- Forced transcode costs the client the same as direct play; the transcode itself runs on
  the QA server and was not measured.

## Not measured / limits (v0.9.0 baseline)

- **Fullscreen with hardware decode** has no valid figure: the only fullscreen run fell
  back to software (`prexu-wl3b.13`). It needs a re-run.
- **Frame-time p50/p95, dropped frames and demuxer cache size** were not measured: the
  app log does not print them.
- All rows are single runs on a released build, not `main`. Wake-up counts can drift
  when threads exit.

## Findings filed

- `prexu-wl3b.13` 4K HEVC10 intermittently starts with `hwdec-current=no` (2 of 4 early runs).
- `prexu-wl3b.14` `mpv error: Raw(-15)` at clip end (2 occurrences).
- `prexu-wl3b.15` ~140 context switches/s while paused.

# Dropped-frame fallback (BAD-676, bead `prexu-wl3b.19`)

What Prexu does when the machine cannot decode or present a direct-play
stream fast enough (typically software decode of a codec the GPU does not
support). Code: `src/hooks/player/starvationPolicy.ts` (rules, unit-tested in
`starvationPolicy.test.ts`) and `src/hooks/player/useStarvationFallback.ts`
(lifecycle, `useStarvationFallback.test.ts`).

## Inputs

- Native (Linux/Windows mpv): `player://perf`, at most 1 Hz while playing and
  visible. Expected frames = `estimatedVfFps × intervalMs / 1000`; dropped =
  `droppedDelta` (output + decoder drops). Samples without an fps estimate are
  skipped.
- HTML5: `video.getVideoPlaybackQuality()` polled at 1 Hz while playing, not
  seeking and the document is visible. Expected = Δ`totalVideoFrames`,
  dropped = Δ`droppedVideoFrames`.

## Rule

| Parameter | Value |
| --- | --- |
| Trigger | dropped / expected **> 5 %** over the window |
| Window | sliding **10 s**; must cover **≥ 8 s** of samples before it can trigger |
| Start grace | samples in the first **5 s** after a source loads are ignored |
| Seek / resume grace | a seek or resume from pause empties the window and ignores the next **3 s** |
| Resize / mode change (BAD-719) | a window `resize`, or entering/leaving pop-out or the mini player (`prexu:player-geometry`), skips samples that overlap it or the **1.5 s** after it. The window is **not** emptied |
| Resize budget | at most **10 s** of samples skipped for resizes in any **30 s**; past that they count, so steady drops during repeated resizes still trigger |

These are the values proposed on the ticket. They are kept after the GPU-lab
run below: they separated a starved 4K decode (55 %) from clean playback
(0 %) with a wide margin, and the offer appeared 15 s after Play. They have
not been tested against real-world content with occasional single-frame drops.

## Behaviour

- Never fires while paused (no samples), during a seek grace, or when the
  current source is already a transcode at the lowest preset (480p): that case
  logs `player:perf` INFO once and offers nothing.
- Next preset: direct play / local file → highest preset strictly below the
  source height (4K → 1080p, 1080p → 720p; SD → 480p). Transcode at a preset
  → one rung down (1080p → 720p → 480p).
- Default: a non-blocking prompt, "Switch to <preset> (server transcode)" /
  "Keep current quality". Accepting reloads the same item at the current
  position as a server transcode at that preset (it also overrides the
  preference for later audio/subtitle switches in that item). "Keep current
  quality" hides the offer for the rest of the item; the next item starts
  fresh.
- Settings → Playback → "Lower quality automatically when playback
  stutters" (`playback.autoLowerQuality`, default off) skips the prompt.
- Logging (`player:perf`): WARN on trigger with drop ratio, source kind,
  preset and offer; INFO on switch (accepted / automatic) and on dismiss.

## Measured tuning

### GPU lab (RTX 5090), software decode under a CPU quota — acceptance run (2026-12-08)

Release build of `89bd2cd` on the GPU lab PC (Ryzen 7 9850X3D, 16 threads,
RTX 5090 presenting through NVIDIA GL), hidden 1920×1080 KWin session,
`PREXU_MPV_HWDEC=no`, null audio, QA Test Server, Direct Play = Auto, driven
through the real UI (search → item → Play) with AT-SPI. Single runs. Drop
figures are summed from the `[player:perf]` samples.

| App limit | Title | Result |
| --- | --- | --- |
| `taskset -c 0-1` | 4K HEVC10 direct | 0 drops in 64 s, no offer (on time, burned-in timecode 00:01:04) |
| `taskset -c 0` | 4K HEVC10 direct | 0 drops in 65 s, no offer |
| `CPUQuota=40%`, CPUs 0-3 | 4K HEVC10 direct | **213 / 386 frames dropped (55.2 %)**; offer "Switch to 1080p (server transcode)" 15 s after Play |
| same | after accepting | `starvation-quality-override` → 1080p transcode resumed at ~12 s; **0 / 630 dropped** over 26 samples; no second offer |
| same | 1080p H.264 direct (control) | **0 / 1420 dropped** over 58 samples; no offer |

`CPUQuota` is a `systemd-run --user --scope` limit on the app, which stands in
for the BAD-674 low-end profile until that exists. The QA 4K fixture is a
low-complexity test pattern: one logical CPU of this machine decodes it in
software in real time, so only a quota below one core starves it. Evidence
is attached to BAD-676.

### bd-server, Xvfb, `PREXU_MPV_HWDEC=no` (2026-12-08, debug build, single runs)

`PREXU_JOURNEY_STARVATION=1 node scripts/real-journeys/native.mjs` (see
`scripts/real-journeys/README.md`). The ratio is the one the policy logged
when it triggered. Every drop was at the video output (`vo=`, `dec=0`).

| App CPU | 4K HEVC10 direct | after accepting 1080p transcode | 1080p H.264 direct (control) |
| --- | --- | --- | --- |
| `taskset -c 0-1` | offer at 48 % | offer again (720p) at 87 % | offer at 84 % |
| all 12 cores | offer at 84 % | no second offer within 15 s | offer at 56 % |

Not usable for tuning or acceptance. Xvfb has no GPU, so mpv's output and
WebKit both render on Mesa llvmpipe. Even 1080p H.264 on 12 cores cannot be
presented at 24 fps there, and a transcode does not help because the
bottleneck is rendering, not decoding. The journey mode is still useful as a
smoke test of the offer/accept path.

Known limit: the policy cannot tell decode-bound drops from render-bound drops
(the Xvfb case). On such a machine the offer steps down the ladder and stops
at 480p. If this shows up on real hardware, gate the offer on
`hwdecCurrent === "no"` or on drops improving after the first switch.

## Linux hardware-GL web-process memory, 2200 detailed posters, 3840×2160 (BAD-691)

Single run per build, 2026-12-08, RTX 5090 (`NVIDIA GeForce RTX 5090`, WebKit DMABUF
renderer), 3840×2160 hidden KWin session, window maximised. QA server section
`Prexu QA Detail` (key 5, 2200 movies, 1000×1500 noisy JPEG posters from
`scripts/qa/gen-detailed-poster-library.sh`). Each build: 10 min fast scroll
(~58k wheel clicks), then 5 min idle, sampled every 5 s by
`scripts/perf/linux-gpu-detail-soak.sh`. Builds: v0.9.0 release AppImage; `main` 29e8d38
CI AppImage. Raw series: `docs/perf-data/bad691/`.

| MB | v0.9.0 start / peak / final | main start / peak / final |
|---|---|---|
| WebKitWebProcess RSS | 703 / 1547 / 1309 | 589 / 1079 / 848 |
| WebKitWebProcess PSS | 524 / 1354 / 1115 | 411 / 899 / 667 |
| Whole tree RSS | 1270 / 2176 / 1900 | 963 / 1453 / 1222 |
| Whole tree PSS | 853 / 1716 / 1455 | 620 / 1107 / 876 |
| GPU memory, total | 5519 / 7596 / 6675 | 4935 / 5439 / 5149 |
| GPU memory, app | 1414 / 3459 / 2602 | 632 / 1233 / 1066 |
| Idle slope (web RSS, last 5 min) | −3 MB/min | −15 MB/min |

Verdict: **not reproduced as a freeze or ≥1.6 GB.** UI liveness probe (every 30 s) was
`yes` throughout for both builds; no watchdog hang event. v0.9.0 peaked at 1547 MB web
RSS, close to the owner's 1.6–1.9 GB, so the detailed-poster/4K combination does
reproduce most of the gap. `main` peaks about 30 % lower (web RSS) and 64 % lower in
app GPU memory, and releases memory when idle on both builds. Differences from the
owner's setup: single 15-minute run, QA library not the owner's Movies library, hidden
session rather than a real multi-output desktop, relay unreachable (repeated
`watch:sync` reconnect log lines, unrelated).
Not measured: `main` with `WEBKIT_SKIA_ENABLE_CPU_RENDERING=1`.

## Poster load order after a fast library scroll (BAD-707)

Journey: `PREXU_JOURNEY_GRID_MEMORY=1 PREXU_JOURNEY_POSTER_PRIORITY=1`
(`scripts/real-journeys/README.md`). Debug app under Xvfb (software
rendering), 1900x1000 window, 8 columns, 32 cards on screen. Prexu QA Detail
(2,200 unique posters) behind a run-owned proxy that holds every poster
request 115 ms (about 120 ms per poster in total). A 240 px-per-frame scroll
over 1,000 items, then a stop; then 10 s at 20 px per frame. bd-server,
2026-12-08. "Before" is origin/main `09ea436`; "after" adds the poster load
scheduler (`src/services/poster-load-scheduler.ts`).

| Profile | Build | Runs | On screen done after stop | Poster requests | Started for items already scrolled past | Off-screen finished before last on-screen | Blank card-frames per 1,000 px (normal scroll) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| bd-server | before | 3 | 9.25-10.50 s | 1,166-1,206 | 477-538 | 394-448 | 90-126 |
| bd-server | after | 3 | 0.90-0.97 s | 230-296 | 1-18 | 0 | 87-96 |
| BAD-674 low-end scope | before | 2 | 5.46-5.60 s | 1,126-1,136 | 591-683 | 191-207 | 63-72 |
| BAD-674 low-end scope | after | 2 | 1.03 s | 580-591 | 23-36 | 0 | 65-70 |

- WebKit kept 6 poster requests live (its HTTP/1.1 per-host limit) in every
  run and aborted none when a card unmounted, so before the change every
  row passed during the scroll stayed queued, and completed in order.
- What limits "after": the 32 on-screen posters need at least six rounds of
  6 connections at about 120 ms (~0.75 s), plus the 100 ms settle after the
  scroll stops. The low-end scope adds main-thread time on 2 cores.
- In the low-end scope the slower frame rate makes the measured scroll speed
  dip under the 2,000 px/s hold threshold more often, so more on-screen
  cards start during the scroll (580 requests), still nearly none behind the
  viewport.
- First-screen time at open was 3.3-4.3 s before and 4.0-4.7 s after on
  bd-server, 5.1-5.6 s and 4.6-5.3 s in the low-end scope: within run-to-run
  noise at this sample size, not shown to differ.
- Not measured: hardware GL, Windows/macOS WebView, the owner's real server
  (its log showed 12 live requests, so its connection limit may differ from
  the QA proxy's 6; the cap of 12 cards covers that case).

## Windows 11 VM, signed-in Home, software rendering (BAD-644 / `prexu-wl3b.5`)

Single run per row, 2026-12-10. **Build:** CI "Windows candidate" run 48631890141 on `main`
commit `643fb32`, unsigned NSIS `Prexu_0.9.0_x64-setup.exe`
(SHA-256 `04d4d165e3ea6b3abcf035051b2822b814547e698fb0005690f92b39d0ae6fbf`, matches the
artifact's `SHA256SUMS.txt`), installed silently on a freshly reset `win11-test`.
Signed in with the QA account (Prexu QA Test Server); Home showed the QA "Continue
Watching" row. Sampler: `scripts/perf/windows-sample.ps1` (2 s interval; each sample takes
about 2 s longer, so 600 s gives about 280 samples).

Limits of this method: 4 vCPU / 8 GB VM, **no GPU** (software rendering, WebView2 GPU
process runs on CPU), no SmartScreen, no low-end cgroup. RSS is `WorkingSet`, which Windows
trims when the window is idle, so it falls over time; private bytes are the steadier figure.
CPU is % of one core summed over the whole tree. Only the signed-in Home screen was
measured: library browse, playback, Watch Together, downloads and offline were not run.

Process model (all rows): 7 processes. `prexu.exe`, WebView2 browser, GPU, one renderer,
2 utility (network service + storage), crashpad handler.

| Scenario | Private MB avg / peak | WorkingSet MB avg (first -> last) | CPU avg / p95 / peak | Threads / handles |
|---|---|---|---|---|
| Home idle, window visible, 10 min | 161.8 / 165.3 | 102.9 (141 -> 82) | 0.35 / 1.49 / 5.8 % | 140 / 3337 |
| Home idle, minimised, 3 min | 165.7 / - | 150.5 (peak 177) | 0.31 / 1.47 / 2.9 % | 138 / 3327 |
| Login screen (signed out), 3 min (earlier run, build `8c9ab53`) | 128 | - | 0.28 avg | 7 procs |

Readings:

- Idle CPU is about 0.3 % of one core, below the 0.5 % budget in BAD-639. Minimising
  did not lower it (0.31 % vs 0.35 %): there is no background throttling beyond what
  WebView2 does itself.
- Private memory is flat (162 -> 166 MB) over 10 min; no leak visible at this length.
- The per-user data directory `AppData\Local\com.prexu.client` grew 33.6 -> 72.5 MB during
  the 10 min idle run. The largest files are WebView2 components (Widevine CDM 21.9 MB,
  component cache 16.9 MB, subresource-filter rules 5 MB) and the HTTP cache (6 MB), so
  this is WebView2 first-run housekeeping, not Prexu data. Not re-measured on a second run.
- Network bytes were not attributed to Prexu: the adapter counter is VM-wide (23 MB rx
  in the 10 min run) and includes Windows and Edge background traffic. Treat as unknown.
- Not comparable with the Linux rows above: different engine (WebView2), software GL, VM.

### Windows: not measured

- Cold start to usable Home, library browse and scroll soak, playback, Watch Together,
  downloads, offline, 4 h session. Sign-in works headlessly only through the PIN link
  (`PUT plex.tv/api/v2/pins/link` with the QA token) and keyboard focus; clicks are not
  driven, so scenarios needing navigation need a keyboard driver.

## macOS 26 VM, signed-in Home (BAD-644 / `prexu-wl3b.5`)

Single run per row, 2026-12-10. **Build:** CI "macOS candidate" run 48660296963 on `main`
commit `5ba9b76`, release profile, arm64, ad-hoc signed (not notarized), bundled LGPL libmpv.
`Prexu_0.9.0_aarch64.dmg` SHA-256 `25f1c2ee236a0d2ba7f580ff38d0daa1e6f856f89f1059cc6d4a34e845ee9d6e`
(matched `SHA256SUMS.txt` on bd-server and `shasum -a 256` inside the VM). Copied into a fresh
Mac test VM (macOS 26.6.2, 6 CPUs, 8 GB) and signed in with the QA account through the PIN link
(`PUT plex.tv/api/v2/pins/link`, driven from bd-server); Home showed the QA "Continue Watching"
row. Sampler: `scripts/perf/macos-sample.py` (`ps` rss and cputime every 2 s).

Limits: VM on an Apple M3 Pro host, **no real GPU** (WebKit GPU process uses Apple's software
renderer), no Gatekeeper/quarantine (the dmg was scp'd), no low-end cgroup. RSS is `ps` RSS
summed over `prexu` plus its WebKit XPC services (WebContent, GPU, Networking; these are launchd
children, so they are selected by pid, not by parent). macOS compresses idle memory, so RSS
falls over time and is not directly comparable with Windows private bytes. CPU is % of one core.
Only signed-in Home was measured.

Process model (all rows): 4 processes. `prexu`, `com.apple.WebKit.WebContent`,
`com.apple.WebKit.GPU`, `com.apple.WebKit.Networking`.

| Scenario | RSS MB avg / peak (first -> last) | CPU avg / p95 / peak | Last-sample RSS by process (MB) |
|---|---|---|---|
| Home idle, window visible, 10 min | 428.1 / 490.4 (477 -> 371) | 1.80 / 6.3 / 8.7 % | prexu 100, WebContent 206, GPU 38, Networking 26 |
| Home idle, minimised, 3 min | 374.7 / 381.0 (374 -> 381) | 1.35 / 3.4 / 5.3 % | prexu 102, WebContent 214, GPU 39, Networking 26 |

Readings:

- Idle CPU is **1.8 % of one core with the window visible and 1.35 % minimised**, above the
  0.5 % budget in BAD-639 and 5 times the Windows figure (0.35 %). Minimising helps only a
  little. Single run, VM with software GL, so it may overstate real hardware; it is a lead,
  not a verdict.
- WebContent is about half of total RSS (206-214 MB of 371-381 MB at the end).
- VM-wide network over the 10 min visible run: 31.1 MB rx / 1.0 MB tx; over the 3 min
  minimised run: 55 KB rx / 30 KB tx. The counter is the VM's `en0`, but the VM was otherwise
  idle, so the visible-window traffic is probably the app (about 3 MB/min while visible);
  not attributed per process.
- Disk: `~/Library/WebKit/com.prexu.client` grew 1.18 -> 2.55 MB; Application Support and
  Caches did not change (0 and 0.84 MB).
- Not comparable with the Linux rows above: different engine (WKWebView), software GL, VM.

### Not measured

- Cold start to usable Home, library browse and scroll soak, playback, Watch Together,
  downloads, offline, 4 h session, GPU. The release app has no `PREXU_QA_SOFTWARE_GL` switch,
  so the native player was not exercised. Navigation scenarios need `axui` driving.

## Full vs Reduced visual effects, low-end profile (BAD-790 / BAD-684 part 1)

Command as run: `PERF_APP=<release prexu> scripts/perf/lowend.sh <scenario> 3 --effects full|reduced`, from a BAD-790 branch whose `--effects` flag pinned `prexu.visualEffects.v1` (level, `userChose: true`) before the measured launch. That flag was not merged: `main` already had `PERF_FX_LEVEL` (BAD-677), which stores the same key, so the equivalent command on `main` is `PERF_FX_LEVEL=full|reduced LOWEND_OUT=scripts/perf/results-lowend-effects PERF_APP=<release prexu> scripts/perf/lowend.sh <scenario> 3`. Release build from origin/main 3e1d901. bd-server, Xvfb/llvmpipe software rendering, BAD-674 low-end CPU profile (CPUs 0-3). Run 2026-12-11 16:34-19:10Z. **These are not GPU numbers.**

`cpuPct.avg` per run, then how many of the 3 runs passed the harness validity gate (PSI some avg10 < 10% on 95% of samples, cpu steal ≤ 5%). The machine was shared with other agents' work, so most runs failed that gate.

| Scenario | Full cpuPct.avg (runs) | Valid | Reduced cpuPct.avg (runs) | Valid |
|---|---|---|---|---|
| Home idle | 10.4 / 10.0 / 9.6 | 1 of 3 | 1.1 / 1.2 / 1.3 | 0 of 3 |
| `movies-scroll` (actually: Home scroll, see correction) | 32.0 / 32.7 / 31.8 | 0 of 3 | 30.0 / 29.7 / 29.5 | 3 of 3 |
| `detail` (actually: Home hero item's detail page, see correction) | 38.4 / 38.2 / 38.7 | 2 of 3 | 38.5 / 37.8 / 40.1 | 0 of 3 |

Reading it: **no scenario has a gate-valid run in both arms**, so none of these is an accepted comparison. Within-arm spread is tight (under about 5%), which makes the direction credible but indicative only: Reduced idles at roughly a tenth of Full's CPU on Home; Home scroll is about 7% lower; the detail rows show no difference. Full result files: `scripts/perf/results-lowend-effects/*/summary.json`.

**Correction (BAD-799, 2026-12-11).** The scenario clicks for `movies-scroll` and `detail` predate the icon-rail sidebar and landed on Home's hero instead of a library; the committed `*-grid.png` / `*-page.png` screenshots show it. So the `movies-scroll` row is a scroll of **Home**, not the Movies grid, and the `detail` row is the detail page of **whichever hero item was showing** (Prexu QA Continue B in the Full run, Episode 2 in the Reduced run), so its two arms are not even the same page. Home idle is unaffected. `scenarios.mjs` now clicks the rail (Movies, TV Grid), re-checked by screenshot for `movies-scroll` and `filters`; these two rows need rerunning before they say anything about the library or a fixed detail page.

Not measured in these runs: frame time and the player overlay. The harness has both since BAD-799 (`--frames` and the `player-overlay` scenario, see `scripts/perf/README.md`); the numbers belong to the BAD-790 rerun.

### Rerun on the corrected harness (BAD-790, 2026-12-11 22:14Z to 2026-12-12 02:32Z)

Release build from origin/main 2cd1b32 (rail clicks fixed, `--frames`, `player-overlay`). Command as run, per scenario: `PERF_FX_LEVEL=full|reduced LOWEND_OUT=scripts/perf/results-lowend-effects2/<scenario>-<level> PERF_APP=<release prexu> scripts/perf/lowend.sh <scenario> 3 --frames`. Same machine and profile as above (bd-server, Xvfb/llvmpipe software rendering, BAD-674 low-end CPU profile). **Not GPU numbers.** This time the machine was quiet and all 24 runs exited 0 and passed the harness validity gate as it then stood (3 of 3 in every cell); the playback gate added afterwards (BAD-800) rejects Full player-overlay runs 2 and 3, see below. Frame times are X DAMAGE intervals on the Xvfb root (no vsync), so they compare the arms and are not display frame rates.

| Scenario | Full cpuPct.avg median (runs) | Reduced cpuPct.avg median (runs) | Frame p50 / p95 ms, active fps (Full, runs 1-3) | Same (Reduced) |
|---|---|---|---|---|
| Home idle | 9.9 (9.7 / 9.9 / 10.1) | 1.2 (1.3 / 1.2 / 1.2) | 33.7-39.8 / 73-82, 22-26 fps | frames file empty (no repaints) |
| Library scroll (Movies) | 12.8 (12.9 / 12.2 / 12.8) | 12.8 (12.6 / 13.1 / 12.8) | ~20 / 71-80, 34-35 fps | 22-25 / 107-196, 25-29 fps |
| Detail page | 1.3 (1.4 / 1.2 / 1.3) | 1.4 (1.4 / 1.4 / 1.4) | 21-34 / 65-81, 24-34 fps | 27-38 / 80-112, 22-26 fps |
| Player overlay | 173.2 (170.8 / 175.8 / 173.2) | 176.3 (175.5 / 180.2 / 176.3) | 92-95 / 145-154, 10.5-11.0 fps | 90-96 / 129-144, 10.7-11.6 fps |

Reading it:
- **Home idle:** Reduced idles at about 1/8 of Full's CPU (1.2% vs 9.9%), tight spread. This is the one clear effect.
- **Library scroll and detail:** no CPU difference between Full and Reduced (12.8 vs 12.8; 1.3 vs 1.4). Frame-interval p95 is not better in Reduced for library scroll (worse in the samples, with high spread), so these runs do not show a Reduced win there.
- **Player overlay (rerun 2026-12-12 03:05-03:50Z, origin/main 1d5f261 with the BAD-800 playback gate, Full arm only):** all three Full runs exited 0 and passed the playback gate (`plays` 34 each, `[player:stats]` present). CPU is about 173% Full vs 176% Reduced, i.e. no difference (the video decode on llvmpipe dominates). Frame-interval p95 is 145-154 ms Full vs 129-144 ms Reduced, p50 about the same; Reduced is slightly better at p95 but the ranges nearly touch, so this is indicative only. The earlier Full runs 2 and 3 that stalled (paused at 0:06) were not reproduced; their cause remains undiagnosed. The Full arm in this table is the rerun; `player-overlay-full/player-overlay/summary.json` holds the 3 new runs.
- Raw files: `scripts/perf/results-lowend-effects2/*/*/summary.json`, `run<i>.json`, `run<i>-frames.json`.

## Linux 4 h mixed session, release build (BAD-818 / `prexu-z8cf`)

Release `prexu` built from `main` with plain `cargo build --release` (LTO on), run under Xvfb
(llvmpipe software rendering, no GPU) against the Prexu QA Test Server by
`scripts/perf/mixed-session.sh`, 14 400 s, 10 s sampling, 1 425 samples. Follow-up to the 2 h
debug-build run that measured +152 MB/h process-tree RSS.

- Journey: 127 cycles, 126 plays, 0 errors, `failedSteps` empty, so playback stayed in the mix.
- Per-process series: `mixed-4h-release.procs.csv` (RSS and PSS per process per sample) and
  `mixed-4h-release.json` (`perProcessSlopeMbPerHour`). Slopes below were recomputed from the CSV
  by least squares over t < 2 h and t >= 2 h.

| Process | RSS slope first 2 h | RSS slope last 2 h | RSS start / at 2 h / end (MB) |
| --- | --- | --- | --- |
| `prexu` (main) | +484 MB/h | **+81 MB/h** | 247 / 1427 / 1583 |
| `WebKitWebProcess` | +21 MB/h | +12 MB/h | 379 / 477 / 486 |
| `WebKitNetworkProcess` | +0.1 MB/h | 0.0 MB/h | 72 / 72 / 72 |

`prexu` hourly mean RSS: 773, 1259, 1474, 1556 MB (increments 486, 215, 82). PSS tells the same
story (`prexu` last-2 h +80 MB/h). FDs 193 -> 186, sockets 43 -> 38, timerfds 8 -> 8, JS timers
and DOM nodes flat (2 207 -> 2 207).

**Verdict: not a plateau by the 20 MB/h criterion; the growing process is `prexu` (the Rust
main process), not the web process.** `WebKitWebProcess` is close to the criterion (12 MB/h) but
above it too. Growth is decelerating, so this may be allocator/cache warm-up rather than an
unbounded leak; 4 h cannot separate the two.

Limits:

- The sampler marked the run `valid: false` for timing class only: CPU steal averaged 6.0% (limit
  5%) and 95.0% of machine samples had CPU PSI some avg10 < 10% (limit 95%). Resource sampling
  was valid (`validResources: true`). Memory slope is not a timing measurement, but the run does
  not meet the stated host-quiet gate.
- Software rendering: llvmpipe frame buffers are allocated in the app process, which could
  inflate `prexu` RSS compared with a GPU session. Not isolated here.
- `binarySourceRevision` is "not independently verified".
- Not measured: GPU session, Windows, macOS, a run longer than 4 h.

## `prexu` main-process RSS growth attributed: glibc arena retention (BAD-829 / `prexu-9334`)

Follow-up to the BAD-818 verdict above. Same harness (`scripts/perf/mixed-session.sh`, Xvfb,
llvmpipe, QA Test Server), release build of `68a9290` with `CARGO_PROFILE_RELEASE_DEBUG=line-tables-only`
and `CARGO_PROFILE_RELEASE_STRIP=none` so heap profiles symbolize. A side watcher summarised
`/proc/<prexu>/smaps` every 5 min (anonymous, file-backed, memfd, and anonymous VMAs aligned to
64 MiB, which is how glibc lays out non-main arena heaps). Profiling used jemalloc 5.3.0 built with
`--enable-prof`, preloaded through the new `PREXU_JOURNEY_LD_PRELOAD` launcher switch with
`MALLOC_CONF=prof:true,prof_active:true,lg_prof_sample:19,lg_prof_interval:30`.

| Run (2026-12-14) | Allocator | Length | `prexu` RSS (anon, non-file) | Slope |
| --- | --- | --- | --- | --- |
| A: profiled | jemalloc (preload) | 2 h, 64 cycles, 63 plays, 0 errors | 106 -> 111 MB (total 329 -> 334, peak 408) | +4.0 / -18.5 MB/h (first / second hour) |
| B: baseline | glibc (default) | 25 min, stopped once attributed | 271 -> 543 MB | +848 MB/h |
| C: fix | glibc, `M_ARENA_MAX=4` | 4 h, 127 cycles, 126 plays, 0 errors | 170 -> 223 MB (total 364 -> 276, peak 442) | +17.9 / **+7.6 MB/h** (first / last 2 h) |

**Live heap does not grow.** jemalloc's own view of live `prexu` allocations (jeprof totals over 75
dumps) stayed between 80 and 146 MB for two hours (121 MB at 15 min, 95 MB at 1 h 50 min, 146 MB at
the last dump, which landed mid-playback) with no upward trend, and RSS under jemalloc was flat. There
is no live-allocation leak in `prexu`. The largest live owners are the llvmpipe GL context created by
`app_lib::player::linux_compositor::ensure_gl_area_attached` -> `gdk_gl_context_realize` (~50 MB),
the mpv render path (`mpv_render_context_render`, mesa `libgallium`) and libav frame buffers
(`av_malloc`) on decoder threads.

**The growth is glibc retaining freed memory in per-thread arenas.** Under glibc the same binary
went from 15 to 439 MB of RSS in 64 MiB-aligned arena heaps in 25 min, across **94 arenas** (the
glibc default cap is 8 x cores = 96 on this 12-core host). The process runs 53-162 threads (mpv
decoders, llvmpipe rasterizer threads, tokio, GTK/WebKit); each contending thread gets its own arena,
and an arena keeps pages it has freed unless its top chunk can be trimmed. The churn that feeds them
is the allocation sites above: llvmpipe/mesa buffers and libav frames, freed and reallocated on every
play. This is the BAD-818 curve (+486, +215, +82 MB per hour): arenas filling to their fragmented
high-water marks, decelerating as each one saturates.

**Fix (landed): cap glibc arenas at 4 in `src-tauri/src/main.rs`** with `mallopt(M_ARENA_MAX, 4)`
before any thread starts (Linux, glibc only; an explicit `MALLOC_ARENA_MAX` or
`GLIBC_TUNABLES=...arena_max...` still wins). Run C, the same 4 h session as BAD-818 on the capped
binary: arena heaps stayed at 6 (94-122 MB RSS) for the whole run; hourly mean anonymous RSS 186,
202, 214, 222 MB (increments 16, 12, 8); **last-2 h slope +7.6 MB/h** (total RSS +7.6 MB/h; BAD-818:
+81 MB/h), under the 20 MB/h criterion. `prexu` ended at 276 MB RSS against 1 583 MB in BAD-818.
Threads 132 -> 127 (peak 160), so the cap did not change the workload.

Limits:

- Software rendering only. llvmpipe rasterizer threads and its buffers are a large part of the
  arena churn here; a GPU session has fewer threads in `prexu` and may grow less to begin with. Not
  measured on a GPU box, Windows (different allocator) or macOS (different allocator).
- Run B was stopped after 25 min because the attribution was already unambiguous; BAD-818's 4 h
  glibc run above is the long baseline.
- Timing validity: the sampler marked all runs `valid: false` on the host-quiet gate (run A: steal
  6.8%, PSI-quiet 90.8%; run C: PSI-quiet only 62.0%, the host was building other work). Resource
  sampling was valid; memory slopes are not timing measurements, but run C was **not** on a quiet host.
- Total RSS in run C also lost ~140 MB of file-backed pages to host page-cache pressure, which is why
  the table compares anonymous (non-file) RSS; total and anonymous last-2 h slopes agree (+7.6 MB/h).
- `M_ARENA_MAX=4` trades some allocator concurrency for footprint. No playback errors were seen in
  run C, but frame-timing under heavy decode was not separately measured.


## Quiet-host arena-cap comparison (BAD-860 / `prexu-zz9o`, partial)

Two 4 h real desktop mixed sessions on bd-server, Xvfb/llvmpipe, against the QA
Test Server. Built `1e3f4db` with `npm ci`, `npm run build` and
`cargo build --release --manifest-path src-tauri/Cargo.toml`. Both journey reports
record binary SHA-256 `32fc31342e6c9b000f93e5debc29d08d1cf04de8be1d1b72406c065ff8569a45`.
The harness reports source revision as “not independently verified”; the build
and driver logs associate that binary with the checkout above. No source patch
separates the arms: capped uses the default `mallopt(M_ARENA_MAX, 4)`; uncapped
sets `MALLOC_ARENA_MAX=96`, bypassing that call and restoring this 12-core host's
normal glibc arena limit. This environment override is inherited by child processes.

The start gate required no Android emulator, no rustc, and CPU PSI avg60 < 5.
The capped arm ran 2026-12-14 20:09:50Z to 2026-12-15 00:10:23Z; the uncapped arm
ran 01:12:21Z to 05:12:41Z. An unrelated emulator check ran between the arms,
with its emulator and Gradle daemon stopped before the second start. Uncapped
started with PSI avg60 4.26 and avg300 5.65 (residual pressure from that check).

| Measurement | Capped (4 arenas) | Uncapped (96 arenas) |
| --- | ---: | ---: |
| Resource samples / measured seconds | 1,428 / 14,355.8 | 1,423 / 14,351.9 |
| Machine PSI-quiet fraction (avg10 < 10) | 99.86% | 99.65% |
| CPU steal over run | 7.17% | 6.55% |
| Resource / timing validity | pass / invalid | pass / invalid |
| Main-process anonymous RSS at last smaps sample | 248.8 MiB | 1,284.7 MiB |
| Main-process anonymous RSS slope, final 2 h of smaps | **+2.63 MiB/h** | **+131.15 MiB/h** |
| Main-process total RSS peak | 490.3 MiB | 1,547.1 MiB |
| Journey cycles / plays / errors | 127 / 126 / 0 | 127 / 126 / 0 |

Raw reports, app counters, smaps-class series and exit log are in
[`perf-data/bad860-quiet/`](perf-data/bad860-quiet/). The memory fit sums
`anon-*` and `brk-heap` RSS at each timestamp, divides KiB by 1024, and fits
ordinary least squares against hours for `t >= max(t) - 7200`. Each arm has 24
points in that window; the final smaps timestamps are 14,110 and 14,113 seconds.
This excludes file-backed, shared-memory and stack mappings. The very first
samples (37.2 / 44.9 MiB) precede warm-up and are not in the fitted window.

**The capped memory slope meets the 20 MB/h target on a PSI-quiet host.** The
uncapped arm still grows substantially under the same workload. Both real-app
journeys passed login, mixed session, service restoration and cleanup with no
failed steps. The workload repeatedly plays QA Pattern; this is not the full
Movies codec-fixture matrix required for the GPU pair.

**Acceptance remains open.** CPU steal exceeds the 5% timing threshold in both
arms (but stays below the 10% resource threshold), so these runs cannot establish
absence of a frame-timing regression. The GPU capped/uncapped pair, including
codec-fixture playback, still waits for BAD-859 to release the lab. No GPU result
or cross-platform allocator conclusion is claimed here.
