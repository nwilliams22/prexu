#!/usr/bin/env bash
# Low-end profile run (BAD-674): the whole process tree (Xvfb, driver, sampler, Prexu, WebKit, mpv)
# runs in ONE transient systemd scope. One scope per run, so cgroup counters are per run.
#   scripts/perf/lowend.sh <scenario> [N=3] [extra scenarios.mjs args]
#   e.g. scripts/perf/lowend.sh player-overlay 3 --frames   (frame times in run<i>-frames.json)
# Profile: 4 pinned CPUs, CPUQuota=200%, MemoryMax=3G, MemorySwapMax=1G.
# AllowedCPUs= needs the cpuset controller, which the user manager on bd-server does not delegate
# (user@UID.service cgroup.controllers = "cpu memory pids"), so pinning is done with taskset inside the scope.
# Results: scripts/perf/results-lowend/<scenario>/run<i>.json, run<i>-cgroup.json, summary.json.
# Exit status: non-zero if any run failed.
set -u
sc=$1; n=${2:-3}; shift 2 || true
CPUS=${LOWEND_CPUS:-0-3}
d=${LOWEND_OUT:-scripts/perf/results-lowend}/$sc; mkdir -p "$d"
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
export DBUS_SESSION_BUS_ADDRESS=${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}
worst=0
for i in $(seq 1 "$n"); do
  # --expand-environment=no: systemd-run otherwise applies unit-file $ expansion to the command line, which
  # turned the inner shell's $$ into a literal "$" and made the backstop below SIGKILL the shell itself
  # (every run exit 137, cgroup JSON never written; BAD-677, 2026-12-11).
  systemd-run --user --scope --quiet --expand-environment=no -p AllowedCPUs=$CPUS -p CPUQuota=200% -p MemoryMax=3G -p MemorySwapMax=1G \
    -E PREXU_QA_PLEX_AUTH -E PERF_APP -E PERF_RATE -E PERF_FX_LEVEL -E PERF_FX_OVERRIDES -- \
    bash -c '
      cg=/sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup)
      sc=$1; d=$2; i=$3; cpus=$4; shift 4
      export PERF_SCOPE_CGROUP=$cg  # sample.mjs gates on pressure from outside this scope
      taskset -c "$cpus" node scripts/perf/scenarios.mjs "$sc" --out "$d/tmp$i" "$@"; code=$?
      # Backstop: if node died without cleaning up (SIGKILL, OOM kill), its detached Xvfb/app/dbus
      # are still in this scope. Kill everything here except this shell, so nothing outlives the run.
      for p in $(cat "$cg/cgroup.procs"); do [ "$p" != $$ ] && kill -9 "$p" 2>/dev/null; done
      node -e "
        const fs=require(\"fs\"),cg=process.argv[1];
        const kv=(f)=>Object.fromEntries(fs.readFileSync(cg+\"/\"+f,\"utf8\").trim().split(\"\n\").map(l=>l.split(\" \")).map(([k,v])=>[k,+v]));
        const one=(f)=>{try{return fs.readFileSync(cg+\"/\"+f,\"utf8\").trim()}catch{return null}};
        fs.writeFileSync(process.argv[2],JSON.stringify({cgroup:cg.replace(\"/sys/fs/cgroup\",\"\"),cpuMax:one(\"cpu.max\"),memoryMax:one(\"memory.max\"),memorySwapMax:one(\"memory.swap.max\"),
          memoryPeakBytes:+one(\"memory.peak\"),memorySwapPeakBytes:one(\"memory.swap.peak\")==null?null:+one(\"memory.swap.peak\"),memoryEvents:kv(\"memory.events\"),cpuStat:kv(\"cpu.stat\"),
          allowedCpusEffective:one(\"cpuset.cpus.effective\"),taskset:process.argv[3],exitCode:+process.argv[4]},null,2));
      " "$cg" "$d/run$i-cgroup.json" "$cpus" "$code"
      exit $code' _ "$sc" "$d" "$i" "$CPUS" "$@"
  code=$?; echo "run $i exit $code"; [ "$code" -ne 0 ] && worst=$code
  [ -f "$d/tmp$i/$sc.json" ] && mv -f "$d/tmp$i/$sc.json" "$d/run$i.json"
  for f in "$d"/tmp$i/*.png; do [ -f "$f" ] && mv -f "$f" "$d/run$i-$(basename "$f")"; done
  for f in "$d"/tmp$i/*-proxy.json; do [ -f "$f" ] && mv -f "$f" "$d/run$i-proxy.json"; done
  for f in "$d"/tmp$i/*-frames.json; do [ -f "$f" ] && mv -f "$f" "$d/run$i-frames.json"; done
  for f in "$d"/tmp$i/*-player-log.txt; do [ -f "$f" ] && mv -f "$f" "$d/run$i-player-log.txt"; done
  rm -rf "$d/tmp$i"
done
node scripts/perf/aggregate.mjs "$d" --out "$d/summary.json" >/dev/null
# Exit with the last failing run's code, not the aggregator's: a run that dies at startup (no Xvfb
# display, PIN never linked) used to report exit 0 here because the aggregate step still succeeded.
exit "$worst"
