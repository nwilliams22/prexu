#!/usr/bin/env bash
# Run scripts/perf/headless-gate.mjs inside the low-end profile (BAD-674): one transient cgroup scope with
# CPUQuota=200%, MemoryMax=3G, MemorySwapMax=1G, pinned to 4 CPUs with taskset.
#   scripts/perf/gate-headless.sh [headless-gate.mjs args]
# Scope launcher, first that works: the user manager (bd-server), then root systemd via `sudo -n` (GitHub
# runners), else no cgroup (the gate then scales its limits and says "NOT constrained" in its output).
set -u
CPUS=${LOWEND_CPUS:-0-3}
PROPS=(-p CPUQuota=200% -p MemoryMax=3G -p MemorySwapMax=1G)
export PERF_APP=${PERF_APP:-src-tauri/target/release/prexu}
# Needed by `systemd-run --user` when the caller is a service rather than a login shell (as lowend.sh).
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
[ -S "$XDG_RUNTIME_DIR/bus" ] && export DBUS_SESSION_BUS_ADDRESS=${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}
inner=(taskset -c "$CPUS" node scripts/perf/headless-gate.mjs "$@")

if systemd-run --user --scope --quiet "${PROPS[@]}" -- true 2>/dev/null; then
  echo "gate-headless: user systemd scope"
  exec systemd-run --user --scope --quiet "${PROPS[@]}" -E PREXU_QA_PLEX_AUTH -E PERF_APP -- "${inner[@]}"
elif sudo -n systemd-run --scope --quiet "${PROPS[@]}" -- true 2>/dev/null; then
  echo "gate-headless: root systemd scope, running as $(id -un)"
  # The scope is created by root; drop back to this user inside it so the app runs unprivileged.
  exec sudo -n --preserve-env=PATH,PERF_APP,PREXU_QA_PLEX_AUTH,HOME,LANG systemd-run --scope --quiet "${PROPS[@]}" -- \
    sudo -n -u "$(id -un)" --preserve-env=PATH,PERF_APP,PREXU_QA_PLEX_AUTH,HOME,LANG -- "${inner[@]}"
else
  echo "gate-headless: cgroup scopes unavailable; running unconstrained"
  exec "${inner[@]}"
fi
