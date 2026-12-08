#!/bin/bash
# Generate a Plex movie library of N items with high-entropy 1000x1500 JPEG posters
# (gradients + per-pixel noise, ~300-500 KB each) for web-process memory tests (prexu-wksn).
# Run ON THE PLEX HOST (needs ffmpeg), then add the directory as a Movies section.
# usage: gen-detailed-poster-library.sh <out-dir> [count=2200]
set -eu
out=${1:?out dir}; n=${2:-2200}
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
ffmpeg -loglevel error -y -f lavfi -i "testsrc2=s=320x180:d=2:r=10" -f lavfi -i "sine=d=2" \
  -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac -shortest "$tmp/base.mp4"
for i in $(seq 1 "$n"); do
  name=$(printf 'Prexu QA Detail %04d (2002)' "$i"); d="$out/$name"; mkdir -p "$d"
  cp -f "$tmp/base.mp4" "$d/$name.mp4"
  ffmpeg -loglevel error -y -f lavfi -i "gradients=s=1000x1500:seed=$i:n=6:d=1:r=1" -frames:v 1 \
    -vf "noise=alls=45:allf=t+u,gblur=sigma=0.6,noise=alls=25:allf=u" -q:v 3 "$d/poster.jpg"
done
echo "generated $n items in $out"
