#!/usr/bin/env bash
# Run a scenario N times (default 3): scripts/perf/repeat.sh <scenario> [N] [extra scenarios.mjs args]
# Results: scripts/perf/results/<scenario>/run1.json ... plus summary.json (median/spread of valid runs).
set -u
sc=$1; n=${2:-3}; shift 2 || true
d=scripts/perf/results/$sc; mkdir -p "$d"
for i in $(seq 1 "$n"); do
  node scripts/perf/scenarios.mjs "$sc" --out "$d/tmp$i" "$@"; echo "run $i exit $?"
  [ -f "$d/tmp$i/$sc.json" ] && mv -f "$d/tmp$i/$sc.json" "$d/run$i.json"
  [ -f "$d/tmp$i/$sc-home.png" ] && mv -f "$d/tmp$i/$sc-home.png" "$d/run$i.png"
  [ -f "$d/tmp$i/$sc-grid.png" ] && mv -f "$d/tmp$i/$sc-grid.png" "$d/run$i-grid.png"
  for f in "$d"/tmp$i/*-proxy.json; do [ -f "$f" ] && mv -f "$f" "$d/run$i-proxy.json"; done
  for f in "$d"/tmp$i/*-paused.png; do [ -f "$f" ] && mv -f "$f" "$d/run$i-paused.png"; done
  for f in "$d"/tmp$i/*-player-log.txt; do [ -f "$f" ] && mv -f "$f" "$d/run$i-player-log.txt"; done
  rm -rf "$d/tmp$i"
done
node scripts/perf/aggregate.mjs "$d" --out "$d/summary.json" >/dev/null
