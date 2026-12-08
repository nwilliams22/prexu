#!/bin/bash
# BAD-635 soak + watchdog driver. Runs INSIDE gpu-input-session on nvidia-pc.
# usage: soak.sh <scroll_seconds> <tag>
set -u
SOAK=${1:-630}; tag=${2:-run}
d=$HOME/bad635/ev/$tag; mkdir -p $d
export PREXU_QA_SILENT=1 GDK_BACKEND=wayland
export XDG_CONFIG_HOME=$HOME/bad635/profile/config XDG_DATA_HOME=$HOME/bad635/profile/data XDG_CACHE_HOME=$HOME/bad635/profile/cache
A=$HOME/bad672/atspi.py
LOG=$XDG_DATA_HOME/com.prexu.client/logs/Prexu.log
webpids() { pgrep -u prexu-gpu -f 'WebKitWebProcess'; }
rssweb() { local r=0 p v; for p in $(webpids); do v=$(awk '/VmRSS/{print $2}' /proc/$p/status 2>/dev/null); r=$((r+${v:-0})); done; echo $((r/1024)); }
rssall() { local r=0 p v; for p in $(pgrep -u prexu-gpu -x prexu) $(pgrep -u prexu-gpu -f 'WebKit(Web|Network|GPU)Process'); do v=$(awk '/VmRSS/{print $2}' /proc/$p/status 2>/dev/null); r=$((r+${v:-0})); done; echo $((r/1024)); }
alive() { timeout 10 python3 $A has '^Prexu QA Grid' button >/dev/null 2>&1 && echo yes || echo NO; }
: > $LOG.bak 2>/dev/null; before=$(wc -l < $LOG 2>/dev/null || echo 0)
$HOME/bad635/squashfs-root/AppRun >$d/app.log 2>&1 & app=$!
trap 'kill $app 2>/dev/null; sleep 1; pkill -x -u prexu-gpu prexu 2>/dev/null; true' EXIT
sleep 15
python3 $A click '^Prexu QA Grid' button >$d/open.txt 2>&1
sleep 8
spectacle -b -n -f -o $d/00-grid-open.png
xdotool mousemove 960 600
echo "t_s,web_rss_mb,all_rss_mb,webproc_count,ui_responsive" > $d/series.csv
START=$(date +%s); LAST_ALIVE=0; PH=0
(
  while true; do
    now=$(date +%s); t=$((now-START))
    ua=""; if [ $((t-LAST_ALIVE)) -ge 30 ]; then ua=$(alive); LAST_ALIVE=$t; fi
    echo "$t,$(rssweb),$(rssall),$(webpids | wc -l),${ua:--}" >> $d/series.csv
    sleep 5
  done
) & samp=$!
clicks=0
while [ $(( $(date +%s) - START )) -lt $SOAK ]; do
  # fast scroll: 25 s down, 25 s up, repeat
  for dir in 5 4; do
    end=$(( $(date +%s) + 25 ))
    while [ $(date +%s) -lt $end ] && [ $(( $(date +%s) - START )) -lt $SOAK ]; do
      xdotool click --repeat 20 --delay 10 $dir; clicks=$((clicks+20))
    done
  done
  PH=$((PH+1)); [ $((PH % 4)) = 0 ] && spectacle -b -n -f -o $d/scroll-$(( $(date +%s) - START )).png
done
echo "scroll_done wheel_clicks=$clicks elapsed=$(( $(date +%s) - START ))s" | tee $d/scroll-summary.txt
sleep 3
echo "post-soak ui_responsive=$(alive)" | tee -a $d/scroll-summary.txt
spectacle -b -n -f -o $d/10-after-soak.png
kill $samp 2>/dev/null
# ---- watchdog phase ----
W=$d/watchdog.txt
set -- $(webpids); wp=$1
echo "webprocess_pids_before=$(webpids | tr '\n' ' ')  stopping=$wp" > $W
nl=$(wc -l < $LOG)
t0=$(date +%s.%N); kill -STOP $wp; echo "SIGSTOP sent at $(date -u +%T)" >> $W
echo "state_after_stop=$(awk '/^State/{print $2,$3}' /proc/$wp/status)" >> $W
for s in $(seq 1 45); do
  sleep 1
  if [ $s = 5 ] || [ $s = 8 ]; then spectacle -b -n -f -o $d/20-stopped-$s.png; fi
  if ! kill -0 $wp 2>/dev/null; then echo "stopped pid $wp gone at +${s}s" >> $W; break; fi
done
echo "elapsed_to_gone_s=$s" >> $W
sleep 12
echo "webprocess_pids_after=$(webpids | tr '\n' ' ')" >> $W
echo "ui_responsive_after_recovery=$(alive)" >> $W
spectacle -b -n -f -o $d/30-recovered.png
tail -n +$((nl+1)) $LOG | grep -i -E 'watchdog|webview' >> $W
cp -f $LOG $d/Prexu.log
echo ALLDONE >> $W
