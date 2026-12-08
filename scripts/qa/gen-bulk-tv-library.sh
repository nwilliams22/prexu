#!/bin/bash
# Generate a TV library where a few series are added in bulk after many other shows,
# for the Home "Recently Added in TV Shows" check (BAD-705).
# Run ON THE PLEX HOST (needs ffmpeg). Two phases, scanned separately so the bulk
# series get the newest addedAt:
#   gen-bulk-tv-library.sh <tv-dir> older   # 18 shows x 2 episodes -> add <tv-dir> as a TV section, scan
#   gen-bulk-tv-library.sh <tv-dir> bulk    # then 3 shows x 40 episodes -> scan again
# Afterwards the section's newest 100+ episodes come from 3 shows, and 21 shows exist.
#
# Every episode is remuxed with a unique `comment` tag: Plex merges byte-identical
# files into one item, which is what happened to the first scan of BAD-692's library.
# Older-phase files are also back-dated two days so they sort below the bulk series
# even if Plex takes addedAt from the file's mtime.
set -eu
out=${1:?tv dir}; phase=${2:?older|bulk}
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
ffmpeg -loglevel error -y -f lavfi -i "testsrc2=s=320x180:d=2:r=10" -f lavfi -i "sine=d=2" \
  -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac -shortest "$tmp/base.mp4"
make_show() { # name episodes [touch-date]
  local d="$out/$1/Season 01" f e; mkdir -p "$d"
  for e in $(seq 1 "$2"); do
    f="$d/$1 - s01e$(printf %02d "$e").mp4"
    ffmpeg -loglevel error -y -i "$tmp/base.mp4" -map 0 -c copy \
      -metadata comment="$1 s01e$e" "$f"
    if [ -n "${3:-}" ]; then touch -d "$3" "$f"; fi
  done
}
case "$phase" in
  older) for i in $(seq 1 18); do
           make_show "$(printf 'Prexu QA Recent Show %02d (2001)' "$i")" 2 '2 days ago'
         done ;;
  bulk)  for i in 1 2 3; do make_show "Prexu QA Bulk Series $i (2003)" 40; done ;;
  *) echo "phase must be older or bulk" >&2; exit 2 ;;
esac
echo "generated phase $phase in $out"
