#!/bin/bash
# Generate the player-control fixtures for BAD-665 (PC-05 chapters, PC-19 skip pill), BAD-738.
# Run ON THE PLEX HOST (needs ffmpeg with drawtext). Two independent phases:
#   gen-chapters-markers-fixture.sh <movies-dir> chapters
#       -> "Prexu QA Chapters (2005)": 100 s movie with 5 embedded chapters (20 s each).
#          Put it in an existing QA Movies section and scan; check with
#          /library/metadata/<key>?includeChapters=1  (expect 5 <Chapter> rows).
#   gen-chapters-markers-fixture.sh <tv-dir> markers
#       -> "Prexu QA Markers (2004)" Season 01, 4 episodes of 4 min each. Every episode has a
#          15 s unique cold open, the SAME 30 s intro (identical audio and picture, which is what
#          Plex's intro detection fingerprints across a season), a unique body, and 40 s of
#          white-on-black scrolling credits (what credits detection looks for).
#          Add <tv-dir> as (or into) a TV section, scan, then run the "Analyze" / intro and
#          credits marker detection for the season (Plex Pass; Settings > Library > "Generate
#          intro video markers" and "Generate credits video markers"). Check with
#          /library/metadata/<episode-key>?includeMarkers=1 (expect Marker type="intro"/"credits").
#
# Each output file is distinct (unique body audio/picture and a unique `comment` tag), so Plex
# does not merge them (see gen-bulk-tv-library.sh).
set -eu
out=${1:?output dir}; phase=${2:?chapters|markers}
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
enc=(-c:v libx264 -preset veryfast -crf 30 -pix_fmt yuv420p -r 24 -c:a aac -ar 48000 -ac 2)

case "$phase" in
  chapters)
    name='Prexu QA Chapters (2005)'; d="$out/$name"; mkdir -p "$d"
    {
      echo ';FFMETADATA1'
      echo 'title=Prexu QA Chapters'
      for i in 0 1 2 3 4; do
        printf '[CHAPTER]\nTIMEBASE=1/1000\nSTART=%d\nEND=%d\ntitle=Chapter %d\n' \
          $((i * 20000)) $(((i + 1) * 20000)) $((i + 1))
      done
    } > "$tmp/chapters.txt"
    # Burn the chapter number into the picture so a screenshot shows which chapter is playing.
    ffmpeg -loglevel error -y -f lavfi -i "testsrc2=s=640x360:d=100:r=24" \
      -f lavfi -i "sine=f=440:d=100" -i "$tmp/chapters.txt" -map 0:v -map 1:a \
      -map_metadata 2 -map_chapters 2 \
      -vf "drawtext=text='Chapter %{eif\:floor(t/20)+1\:d}  t=%{pts\:hms}':fontsize=36:fontcolor=white:box=1:boxcolor=black@0.6:x=20:y=20" \
      "${enc[@]}" -metadata comment="$name" "$d/$name.mkv"
    ffprobe -v error -show_chapters -of compact "$d/$name.mkv" | sed 's/^/  /'
    ;;
  markers)
    show='Prexu QA Markers (2004)'; d="$out/$show/Season 01"; mkdir -p "$d"
    # Shared intro: a fixed melody over a fixed animated pattern, byte-identical in every episode.
    ffmpeg -loglevel error -y -f lavfi -i "smptehdbars=s=640x360:d=30:r=24" \
      -f lavfi -i "aevalsrc='0.4*sin(2*PI*t*(330+110*floor(mod(t*2,6))))':d=30:s=48000:c=stereo" \
      -vf "drawtext=text='PREXU QA MARKERS - INTRO':fontsize=40:fontcolor=white:box=1:boxcolor=black@0.7:x=(w-tw)/2:y=h/2" \
      "${enc[@]}" -shortest "$tmp/intro.mkv"
    for e in 1 2 3 4; do
      # Unique cold open (15 s), body (155 s) and credits (40 s): different noise seeds and hues.
      ffmpeg -loglevel error -y -f lavfi -i "testsrc2=s=640x360:d=15:r=24" \
        -f lavfi -i "anoisesrc=d=15:c=pink:a=0.3:seed=$((e * 7 + 1))" \
        -vf "hue=h=$((e * 70)),drawtext=text='Episode $e - cold open':fontsize=32:fontcolor=white:x=20:y=20" \
        "${enc[@]}" -shortest "$tmp/cold$e.mkv"
      ffmpeg -loglevel error -y -f lavfi -i "testsrc2=s=640x360:r=24:d=155" \
        -f lavfi -i "anoisesrc=d=155:c=brown:a=0.3:seed=$((e * 13 + 5))" -t 155 \
        -vf "hue=h=$((e * 70 + 30)),drawtext=text='Episode $e - body t=%{pts\:hms}':fontsize=32:fontcolor=white:box=1:boxcolor=black@0.6:x=20:y=20" \
        "${enc[@]}" -shortest "$tmp/body$e.mkv"
      : > "$tmp/credits$e.txt"
      for n in $(seq 1 60); do echo "Crew member $n ........ Prexu QA Role $((n * e))" >> "$tmp/credits$e.txt"; done
      ffmpeg -loglevel error -y -f lavfi -i "color=c=black:s=640x360:d=40:r=24" \
        -f lavfi -i "sine=f=$((200 + e * 40)):d=40" \
        -vf "drawtext=textfile=$tmp/credits$e.txt:fontsize=22:fontcolor=white:x=(w-tw)/2:y=h-t*45" \
        "${enc[@]}" -shortest "$tmp/credits$e.mkv"
      # Join with the concat filter (one re-encode) so timestamps are clean across the seams.
      f="$d/$show - s01e0$e.mkv"
      ffmpeg -loglevel error -y -i "$tmp/cold$e.mkv" -i "$tmp/intro.mkv" -i "$tmp/body$e.mkv" \
        -i "$tmp/credits$e.mkv" \
        -filter_complex "[0:v][0:a][1:v][1:a][2:v][2:a][3:v][3:a]concat=n=4:v=1:a=1[v][a]" \
        -map '[v]' -map '[a]' "${enc[@]}" -metadata comment="$show s01e$e" "$f"
      echo "  $f ($(ffprobe -v error -show_entries format=duration -of csv=p=0 "$f") s)"
    done
    echo "  intro 15-45 s, credits $((15 + 30 + 155))-240 s in every episode"
    ;;
  *) echo "phase must be chapters or markers" >&2; exit 2 ;;
esac
echo "generated phase $phase in $out"
