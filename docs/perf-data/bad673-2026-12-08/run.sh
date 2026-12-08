#!/bin/bash
# BAD-673 driver. usage: run.sh <scenario> <rep>   (run inside gpu-input-session 1920x1080)
# scenarios: h264 av1 hevc-ovl hevc-hidden hevc-pause hevc-popout hevc-fs hevc-transcode
set -u
sc=$1; rep=$2; d=$HOME/bad673/ev/$sc-$rep; rm -rf $d; mkdir -p $d
export PREXU_QA_SILENT=1 GDK_BACKEND=wayland
export XDG_CONFIG_HOME=$HOME/bad673/profile/config XDG_DATA_HOME=$HOME/bad673/profile/data XDG_CACHE_HOME=$HOME/bad673/profile/cache
A=$HOME/bad673/atspi.py; LOG=$XDG_DATA_HOME/com.prexu.client/logs/Prexu.log
case $sc in h264) q=Pattern; t="Prexu QA Pattern";; av1) q=AV1; t="Prexu QA AV1";; *) q=4K; t="Prexu QA 4K Subtitled 2027";; esac
LEAD=${LEAD:-10}; WIN=${WIN:-30}
$HOME/bad673/Prexu-01806c9.AppImage --appimage-extract-and-run >$d/app.log 2>&1 & app=$!
trap "kill $app 2>/dev/null; sleep 1; pkill -x -u prexu-gpu prexu 2>/dev/null; true" EXIT
sleep 14
python3 $A click "Search movies" combo >/dev/null; sleep 1; xdotool type --delay 60 "$q"; xdotool key Return; sleep 5
python3 $A focus "$t" button >/dev/null; sleep 1; xdotool key Return; sleep 5
before=$(wc -l < $LOG)
python3 $A click "Play( from Beginning)?$" button >/dev/null || echo "NO PLAY BUTTON" >> $d/notes.txt
sleep 5
case $sc in
 hevc-fs) python3 $A click "^Fullscreen$" button >/dev/null || xdotool key f; sleep 3;;
 hevc-popout) python3 $A click "Pop out floating player" button >/dev/null || echo "NO POPOUT" >> $d/notes.txt; sleep 3;;
 hevc-pause) python3 $A click "^Pause$" button >/dev/null || xdotool key space; sleep 2;;
esac
# overlay: shown scenarios keep the pointer moving; hidden/others leave the pointer still
case $sc in
 hevc-ovl) ( while true; do xdotool mousemove 900 500; sleep 1; xdotool mousemove 950 520; sleep 1; done ) & mv=$!;;
 *) xdotool mousemove 960 540;;
esac
sleep $((LEAD-5))
spectacle -b -n -f -o $d/start.png
python3 $HOME/bad673/sampler.py $d/samples.csv $WIN
spectacle -b -n -f -o $d/end.png
kill ${mv:-} 2>/dev/null
tail -n +$((before+1)) $LOG > $d/run.log
python3 $A dump > $d/tree.txt 2>&1
python3 -I $HOME/bad673/aggr.py $sc $rep $d/samples.csv $d/run.log | tee $d/result.txt
