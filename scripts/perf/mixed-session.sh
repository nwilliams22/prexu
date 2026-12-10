#!/bin/bash
# Mixed-session leak run on Linux Xvfb against the Prexu QA Test Server (BAD-698).
#
#   PREXU_QA_PLEX_AUTH=... scripts/perf/mixed-session.sh <seconds> <outdir> [scenario]
#
# Starts the real debug app through scripts/real-journeys/native.mjs with the
# mixed-session driver (home, libraries, detail, play/stop, settings, idle in a
# loop), waits for sign-in, then samples the app's process tree with sample.mjs
# for <seconds> - 30 (the driver keeps going past the sampling window so the
# sampler never sees the app torn down). Writes <outdir>/<scenario>.json
# (sampler), <outdir>/journey.json (launcher report) and <outdir>/app-stats.jsonl
# (in-page counters). PREXU_JOURNEY_APP / PREXU_JOURNEY_PORT pass through.
# Exit: sampler's status (0 valid, 3 measured but invalid) or the launcher's if it failed.
set -u
S=${1:?seconds}; OUT=${2:?outdir}; SCEN=${3:-mixed-$((S / 60))m}
[ "$S" -ge 120 ] || { echo "seconds must be >= 120" >&2; exit 2; }
mkdir -p "$OUT"; OUT=$(cd "$OUT" && pwd)
cd "$(dirname "$0")/../.."
rm -f "$OUT/pid" "$OUT/app-stats.jsonl"
PREXU_JOURNEY_MIXED_SESSION=1 PREXU_JOURNEY_MIXED_SECONDS=$S PREXU_JOURNEY_PIDFILE="$OUT/pid" \
  PREXU_JOURNEY_STATS="$OUT/app-stats.jsonl" PREXU_JOURNEY_REPORT="$OUT/journey.json" PREXU_JOURNEY_PROGRESS=1 \
  node scripts/real-journeys/native.mjs >/dev/null 2>"$OUT/journey-progress.txt" &
launcher=$!
node scripts/perf/sample.mjs --pid-file "$OUT/pid" --pid-wait 600 --app-stats "$OUT/app-stats.jsonl" \
  --duration $((S - 30)) --interval 10 --scenario "$SCEN" --out "$OUT/$SCEN.json" >/dev/null &
sampler_pid=$!
# The launcher stops its app, Xvfb and Vite and restores the QA fixture on SIGTERM.
trap 'kill -TERM $sampler_pid $launcher 2>/dev/null; wait $launcher; exit 130' INT TERM
# Stop waiting for a pid if the launcher fails before sign-in.
while kill -0 $sampler_pid 2>/dev/null; do
  if ! kill -0 $launcher 2>/dev/null && [ ! -s "$OUT/pid" ]; then kill -TERM $sampler_pid; break; fi
  sleep 2
done
wait $sampler_pid; sampler=$?
wait $launcher; journey=$?
[ -f "$OUT/$SCEN.json" ] && echo "sampler=$sampler journey=$journey report=$OUT/$SCEN.json"
[ $journey -ne 0 ] && exit $journey
exit $sampler
