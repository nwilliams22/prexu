#!/bin/bash
# BAD-636 grid scroll capture. Runs INSIDE gpu-input-session on the lab GPU host:
#   gpu-input-session 1914x2157 -- ./linux-gpu-scroll-shift.sh <app command> <tag>
# Opens the "Prexu QA Grid" section with a signed-in QA profile, sizes the window
# to 1914x2100, records it at 60 fps with x11grab and wheel-scrolls down/up three
# times (60 notches at 20/s each way). Then analyse with:
#   python3 -I scroll-shift.py ev/<tag>/rec.mkv --scale 2 --marks ev/<tag>/marks.log \
#     --t0 <x11grab "start" from ev/<tag>/ffmpeg.log>
# The app runs under Xwayland (GDK_BACKEND=x11), because the private KWin
# session cannot screencast a Wayland window. ffmpeg grabs the X window itself.
set -u
app=$1; tag=$2
base=${BAD636_HOME:-$HOME/bad636}
d=$base/ev/$tag; mkdir -p "$d"
export PREXU_QA_SILENT=1 GDK_BACKEND=x11
export XDG_CONFIG_HOME=$base/profile/config XDG_DATA_HOME=$base/profile/data XDG_CACHE_HOME=$base/profile/cache
A=${ATSPI:-$HOME/bad672/atspi.py}
$app >"$d/app.log" 2>&1 & pid=$!
rec=
trap '[ -n "$rec" ] && kill -INT $rec 2>/dev/null; kill $pid 2>/dev/null; sleep 1; pkill -x -u "$(id -un)" prexu 2>/dev/null; true' EXIT
sleep 15
W=$(xdotool search --name '^Prexu$' | head -1)
xdotool windowmove "$W" 0 0 windowsize "$W" 1914 2100
sleep 2
python3 "$A" click '^Prexu QA Grid' button >"$d/open.txt" 2>&1
sleep 10
spectacle -b -n -f -o "$d/00-open.png"
ffmpeg -nostdin -hide_banner -f x11grab -draw_mouse 0 -framerate 60 -window_id "$W" -i "$DISPLAY" \
  -vf scale=iw/2:-1 -c:v libx264 -preset ultrafast -crf 0 "$d/rec.mkv" 2>"$d/ffmpeg.log" & rec=$!
sleep 2
xdotool mousemove 960 1200
: >"$d/marks.log"
for cyc in 1 2 3; do
  echo "MARK down$cyc $(date +%s.%N)" >>"$d/marks.log"
  xdotool click --repeat 60 --delay 50 5
  echo "MARK up$cyc $(date +%s.%N)" >>"$d/marks.log"
  xdotool click --repeat 60 --delay 50 4
done
echo "MARK end $(date +%s.%N)" >>"$d/marks.log"
sleep 1
kill -INT $rec; wait $rec 2>/dev/null; rec=
spectacle -b -n -f -o "$d/01-end.png"
