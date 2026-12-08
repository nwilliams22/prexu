#!/usr/bin/env bash
# Regenerate every desktop bundle icon in src-tauri/icons/ from the brand SVGs in assets/brand/.
#
#   scripts/generate-icons.sh
#
# Steps:
#   1. Render the 1024 px master PNG from assets/brand/prexu-logo.svg (`tauri icon --png 1024`).
#   2. Run `tauri icon` on that PNG for the standard set: icon.ico, icon.icns, icon.png,
#      32/64/128/128@2x PNGs and the Windows Store Square*Logo/StoreLogo PNGs.
#   3. Add the Linux hicolor sizes Tauri does not make by default (24/48/256/512).
#   4. Use the pixel-fitted assets/brand/prexu-logo-16.svg for every 16 px slot (16x16.png and the
#      16 px entry inside icon.ico) instead of a blurred downscale of the master.
#   5. Build icon.icns (only) from a macOS variant of the master on Apple's Big Sur icon grid: the
#      tile scaled into an 824 px rounded rectangle (185 px corner radius) centred on the 1024 px
#      canvas, with a transparent margin and a soft drop shadow, so the Dock shows the same shape
#      and size as system apps. Linux and Windows icons keep the full-bleed tile.
#
# Only desktop icons are written; Tauri's android/ and ios/ output is discarded (no mobile target).
# Needs node_modules (npm ci) and python3 (assembles icon.ico).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
brand="$root/assets/brand"
out="$root/src-tauri/icons"
tauri=("$root/node_modules/.bin/tauri")

# `tauri icon` logs every file it writes; keep the log and show it only on failure.
icon() {
  local log
  log="$("${tauri[@]}" icon "$@" 2>&1)" || { printf '%s\n' "$log" >&2; return 1; }
}

command -v python3 >/dev/null || { echo "generate-icons: python3 not found" >&2; exit 1; }
[[ -x "${tauri[0]}" ]] || { echo "generate-icons: run 'npm ci' first (no tauri CLI)" >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# 1. SVG -> 1024 px master PNG.
icon "$brand/prexu-logo.svg" -o "$work/master" -p 1024
master="$work/master/1024x1024.png"

# 2. Standard Tauri desktop set from the master.
icon "$master" -o "$work/std"

# 3. Extra Linux hicolor sizes.
icon "$master" -o "$work/extra" -p 24 -p 48 -p 256 -p 512

# 4. Pixel-fitted 16 px.
icon "$brand/prexu-logo-16.svg" -o "$work/px16" -p 16

# icon.ico: same sizes and PNG-compressed entries as Tauri's (16/24/32/48/64/256), with the
# pixel-fitted 16 px.
python3 -I - "$work/icon.ico" "$work/px16/16x16.png" "$work/extra/24x24.png" "$work/std/32x32.png" \
  "$work/extra/48x48.png" "$work/std/64x64.png" "$work/extra/256x256.png" <<'PY'
import struct, sys
out, pngs = sys.argv[1], [open(p, "rb").read() for p in sys.argv[2:]]
offset, entries = 6 + 16 * len(pngs), b""
for png in pngs:
    w, h = struct.unpack(">II", png[16:24])  # IHDR width/height
    entries += struct.pack("<BBBBHHII", w % 256, h % 256, 0, 0, 1, 32, len(png), offset)
    offset += len(png)
with open(out, "wb") as f:
    f.write(struct.pack("<HHH", 0, 1, len(pngs)) + entries + b"".join(pngs))
PY

# 5. macOS variant: wrap the master (nested <svg>) in Apple's 1024 grid and clip it to the
# rounded rectangle. Rendered straight from SVG so every .icns size is a sharp rasterisation.
{
  cat <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <clipPath id="macos-squircle"><rect x="100" y="100" width="824" height="824" rx="185"/></clipPath>
    <filter id="macos-shadow" x="0" y="0" width="1024" height="1024" filterUnits="userSpaceOnUse">
      <feDropShadow dx="0" dy="10" stdDeviation="10" flood-color="#000" flood-opacity="0.3"/>
    </filter>
  </defs>
  <rect x="100" y="100" width="824" height="824" rx="185" filter="url(#macos-shadow)"/>
  <g clip-path="url(#macos-squircle)">
SVG
  sed -e '/^<svg /{s/ width="1024" height="1024"//;s/<svg /<svg x="100" y="100" width="824" height="824" /;}' \
    "$brand/prexu-logo.svg"
  printf '  </g>\n</svg>\n'
} >"$work/prexu-logo-macos.svg"
icon "$work/prexu-logo-macos.svg" -o "$work/macos"

mkdir -p "$out"
cp -f "$work"/std/*.png "$out/"
cp -f "$work/macos/icon.icns" "$out/"
cp -f "$work"/extra/*.png "$out/"
cp -f "$work/px16/16x16.png" "$work/icon.ico" "$out/"

echo "generate-icons: wrote $(find "$out" -maxdepth 1 -type f | wc -l) files to ${out#"$root"/}"
