#!/bin/bash
# prexu-wksn: fast-scroll soak on hardware GL with RSS/PSS + GPU-memory sampling.
# Runs INSIDE gpu-test-session on nvidia-pc (user prexu-gpu), e.g.
#   gpu-input-session 3840x2160 -- bash ~/bad691/soak.sh <app.AppImage> <tag> <scroll_s> <idle_s> [library-name]
# Profile (logged in to the QA server) lives in ~/bad691/profile. QA server only.
set -u
APP=$1; tag=$2; SCROLL=${3:-600}; IDLE=${4:-300}; LIB=${5:-Prexu QA Detail}
d=$HOME/bad691/ev/$tag; mkdir -p "$d"
export PREXU_QA_SILENT=1 GDK_BACKEND=wayland ${EXTRA_ENV:-}
export XDG_CONFIG_HOME=$HOME/bad691/profile/config XDG_DATA_HOME=$HOME/bad691/profile/data XDG_CACHE_HOME=$HOME/bad691/profile/cache
A=$HOME/bad691/atspi.py
LOG=$XDG_DATA_HOME/com.prexu.client/logs/Prexu.log
webpids() { pgrep -u prexu-gpu -f 'WebKitWebProcess'; }
treepids() { pgrep -u prexu-gpu -x prexu; pgrep -u prexu-gpu -f 'WebKit(Web|Network|GPU)Process'; }
sumkb() { # field pids...
  local f=$1; shift; local t=0 p v
  for p in "$@"; do
    if [ "$f" = Pss ]; then v=$(awk '/^Pss:/{print $2}' /proc/$p/smaps_rollup 2>/dev/null)
    else v=$(awk '/VmRSS/{print $2}' /proc/$p/status 2>/dev/null); fi
    t=$((t+${v:-0}))
  done; echo $((t/1024))
}
alive() { timeout 10 python3 $A has "^$LIB" button >/dev/null 2>&1 && echo yes || echo NO; }
before=$(wc -l < "$LOG" 2>/dev/null || echo 0)
"$APP" --appimage-extract-and-run >"$d/app.log" 2>&1 & app=$!
trap 'kill $app 2>/dev/null; sleep 1; pkill -x -u prexu-gpu prexu 2>/dev/null; true' EXIT
sleep 15
# maximise: the window opens centred and small; double-click its title bar (centre top)
xdotool mousemove 1920 ${TITLE_Y:-700}; xdotool click --repeat 2 --delay 120 1; sleep 3
python3 $A click "^$LIB" button >"$d/open.txt" 2>&1 || echo "open failed" >> "$d/open.txt"
sleep 10
spectacle -b -n -f -o "$d/00-open.png"
W=$(xdotool getdisplaygeometry 2>/dev/null); echo "display=$W" > "$d/env.txt"
xdotool mousemove 1920 1100
echo "t_s,phase,web_rss_mb,web_pss_mb,tree_rss_mb,tree_pss_mb,web_n,gpu_total_mb,gpu_app_mb,ui" > "$d/series.csv"
START=$(date +%s); LAST=-100; PHASE=scroll
(
  while true; do
    now=$(date +%s); t=$((now-START)); ua=-
    if [ $((t-LAST)) -ge 30 ]; then ua=$(alive); LAST=$t; fi
    wp=$(webpids | tr '\n' ' '); tp=$(treepids | tr '\n' ' ')
    gt=$(nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits | tr -d ' ')
    ga=$(nvidia-smi pmon -c 1 -s m 2>/dev/null | awk -v pl="$tp" 'BEGIN{n=split(pl,a," ");for(i=1;i<=n;i++)m[a[i]]=1}!/^#/&&($2 in m){s+=$4}END{print s+0}')
    echo "$t,$(cat $d/phase 2>/dev/null || echo scroll),$(sumkb Rss $wp),$(sumkb Pss $wp),$(sumkb Rss $tp),$(sumkb Pss $tp),$(echo $wp | wc -w),$gt,$ga,$ua" >> "$d/series.csv"
    sleep 5
  done
) & samp=$!
echo scroll > "$d/phase"
clicks=0; PH=0
while [ $(( $(date +%s) - START )) -lt $SCROLL ]; do
  for dir in 5 4; do
    end=$(( $(date +%s) + 25 ))
    while [ $(date +%s) -lt $end ] && [ $(( $(date +%s) - START )) -lt $SCROLL ]; do
      xdotool click --repeat 20 --delay 10 $dir; clicks=$((clicks+20))
    done
  done
  PH=$((PH+1)); [ $((PH % 4)) = 0 ] && spectacle -b -n -f -o "$d/scroll-$(( $(date +%s) - START )).png"
done
echo "scroll_done wheel_clicks=$clicks elapsed=$(( $(date +%s) - START ))s ui=$(alive)" | tee "$d/summary.txt"
spectacle -b -n -f -o "$d/10-after-scroll.png"
echo idle > "$d/phase"; sleep "$IDLE"
echo "idle_done elapsed=$(( $(date +%s) - START ))s ui=$(alive)" | tee -a "$d/summary.txt"
spectacle -b -n -f -o "$d/20-after-idle.png"
kill $samp 2>/dev/null
tail -n +$((before+1)) "$LOG" > "$d/Prexu.log"
glr=$(grep -i -E 'renderer|GL_|egl|skia|gpu' "$d/Prexu.log" "$d/app.log" | head -15); echo "$glr" > "$d/gl-lines.txt"
grep -i -E 'watchdog|webview|web process|crash' "$d/Prexu.log" "$d/app.log" > "$d/watchdog-lines.txt"
echo ALLDONE >> "$d/summary.txt"
