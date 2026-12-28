#!/bin/bash
# Build only pinned media sources; Homebrew supplies build tools, never runtime libraries.
set -euo pipefail
test "$(uname -m)" = arm64
root=$(cd "$(dirname "$0")/../.." && pwd)
prefix=${MPV_SOURCE:?Set MPV_SOURCE to an empty absolute build prefix}
work=${MEDIA_WORK:?Set MEDIA_WORK to an empty source/build directory}
mkdir -p "$prefix" "$work" "$prefix/provenance"
export MACOSX_DEPLOYMENT_TARGET=13.0
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
export PKG_CONFIG_PATH="$PKG_CONFIG_LIBDIR"
export CFLAGS="-O2 -mmacosx-version-min=13.0"
export CXXFLAGS="$CFLAGS"
export LDFLAGS="-L$prefix/lib -Wl,-headerpad_max_install_names"
jobs=$(sysctl -n hw.ncpu)
cd "$work"
while read -r name sha url; do
  curl --fail --silent --show-error --location --connect-timeout 30 --max-time 300 --retry 3 "$url" -o "$name.tar"
  echo "$sha  $name.tar" | shasum -a 256 -c -
  tar -xf "$name.tar"
  cp -f "$name.tar" "$prefix/provenance/"
done < "$root/scripts/macos/sources.tsv"
cp -f "$root/scripts/macos/sources.tsv" "$root/scripts/macos/build-media.sh" \
  "$root/scripts/macos/prepare_bundle.py" "$root/scripts/macos/inspect-bundle.py" "$prefix/provenance/"
cp -f "$root/scripts/patches/mpv-scaler-lut-padding.patch" "$prefix/provenance/"
cp -f "$root/docs/macos-bundles.md" "$prefix/provenance/BUILD.md"
meson_build() {
  local source=$1
  shift
  meson setup "$source/build" "$source" --prefix="$prefix" --libdir=lib \
    --buildtype=release --default-library=shared --wrap-mode=nofallback \
    -Dauto_features=disabled "$@"
  meson compile -C "$source/build" -j "$jobs"
  meson install -C "$source/build"
  cp -f "$source/build/meson-logs/meson-log.txt" "$prefix/provenance/$source-config.log"
  meson introspect "$source/build" --buildoptions > "$prefix/provenance/$source-options.json"
}
meson_build freetype-2.13.3 -Dtests=disabled
meson_build harfbuzz-10.2.0 -Dtests=disabled -Dutilities=disabled
meson_build fribidi-1.0.16 -Ddocs=false -Dbin=false -Dtests=false
meson_build libass-0.17.3 -Dcoretext=enabled
# mpv's classic OpenGL render API uses libplacebo's color/math helpers; it does
# not need libplacebo's separate Vulkan/OpenGL renderer or shader compilers.
# GitHub source archives omit submodules; restore the exact upstream pins.
cp -rf Vulkan-Headers-d732b2de303ce505169011d438178191136bfb00/. libplacebo-6.338.2/3rdparty/Vulkan-Headers/
cp -rf fast_float-2b2395f9ac836ffca6404424bcc252bff7aa80e4/. libplacebo-6.338.2/3rdparty/fast_float/
meson_build libplacebo-6.338.2 -Ddemos=false
# FFmpeg 7.1 has no VideoToolbox AV1 hwaccel, and its built-in "av1" decoder is
# hwaccel-only. Without dav1d, AV1 files play audio with no picture.
meson_build dav1d-1.5.3 -Denable_tools=false -Denable_tests=false
(
  cd ffmpeg-7.1.5
  ./configure --prefix="$prefix" --libdir="$prefix/lib" \
    --enable-shared --disable-static --disable-gpl --disable-nonfree \
    --disable-version3 --disable-autodetect --disable-programs --disable-doc \
    --enable-securetransport --enable-videotoolbox --enable-audiotoolbox \
    --enable-zlib --enable-libdav1d --install-name-dir=@rpath
  make -j"$jobs"
  make install
)
cp -f ffmpeg-7.1.5/ffbuild/config.log "$prefix/provenance/ffmpeg-config.log"
cp -f ffmpeg-7.1.5/COPYING.LGPLv2.1 "$prefix/provenance/ffmpeg-COPYING.LGPLv2.1"
(cd mpv-0.39.0 && patch --batch --fuzz=0 -p1 < "$root/scripts/patches/mpv-scaler-lut-padding.patch")
meson_build mpv-0.39.0 -Dgpl=false -Dlibmpv=true -Dcplayer=false \
  -Dswift-build=enabled '-Dswift-flags=-target arm64-apple-macosx13.0' -Dcocoa=enabled -Dgl-cocoa=enabled -Dgl=enabled -Dplain-gl=enabled -Dvideotoolbox-gl=enabled -Dcoreaudio=enabled
cp -f mpv-0.39.0/LICENSE.LGPL "$prefix/provenance/mpv-LICENSE.LGPL"
# Sources include every dependency's notices and license texts, including the
# FreeType License (the chosen FreeType license, not its alternative GPL).
cp -f freetype-2.13.3/docs/FTL.TXT "$prefix/provenance/FreeType-FTL.txt"
cp -f harfbuzz-10.2.0/COPYING "$prefix/provenance/HarfBuzz-COPYING"
cp -f fribidi-1.0.16/COPYING "$prefix/provenance/FriBidi-COPYING"
cp -f libass-0.17.3/COPYING "$prefix/provenance/libass-COPYING"
cp -f libplacebo-6.338.2/LICENSE "$prefix/provenance/libplacebo-LICENSE"
cp -f dav1d-1.5.3/COPYING "$prefix/provenance/dav1d-COPYING"

cp -f Vulkan-Headers-d732b2de303ce505169011d438178191136bfb00/LICENSE.txt "$prefix/provenance/Vulkan-Headers-LICENSE.txt"
cp -f fast_float-2b2395f9ac836ffca6404424bcc252bff7aa80e4/LICENSE-MIT "$prefix/provenance/fast_float-LICENSE-MIT"
