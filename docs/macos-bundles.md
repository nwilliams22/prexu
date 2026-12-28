# Apple Silicon macOS bundles

`release.yml` calls `macos-bundle.yml` only for release tags and manual
`workflow_dispatch` runs. The manual `macos-candidate.yml` entry point calls
that same job. No Intel or universal binary is produced. Ordinary pushes do
not start a macOS build. A manual run creates artifacts, never a release/tag.

The DMG contains an ad-hoc-signed app, **not Developer ID signed or notarized**.
See [first launch](code-signing.md#macos-first-launch). Updater artifacts are
not generated for macOS; install a later DMG manually. The minimum deployment
target is macOS 13.0; acceptance still requires testing the delivered artifact.

## Media provenance and replacement

`scripts/macos/sources.tsv` pins upstream source URLs and SHA-256 hashes.
`scripts/macos/build-media.sh` builds shared FFmpeg 7.1.5 (`--disable-gpl`,
`--disable-nonfree`, `--disable-version3`) and mpv 0.39.0 (`-Dgpl=false`), with
FreeType 2.13.3, HarfBuzz 10.2.0, FriBidi 1.0.16, libass 0.17.3, dav1d 1.5.3 and
libplacebo 6.338.2, including its pinned Vulkan-Headers and fast_float
header-only sources (Apache 2.0 and MIT respectively). The scaler padding patch matches the Linux build.
Autodetected optional dependencies and Meson downloads are disabled. Homebrew
provides build tools only; its runtime libraries are rejected by staging.
FFmpeg uses Apple's Secure Transport and VideoToolbox. libass uses CoreText.
FFmpeg 7.1 has no VideoToolbox AV1 support, so AV1 is decoded in software by
dav1d; hardware AV1 decoding needs a newer FFmpeg.
mpv uses its classic OpenGL render API; libplacebo's separate GPU renderer,
Vulkan, shader compilers, Lua, and optional disc/archive features are omitted.

mpv and libplacebo use LGPL 2.1 or later; FFmpeg and FriBidi use LGPL 2.1 or
later in this configuration. FreeType uses its FreeType License, HarfBuzz its
permissive license, libass its ISC license, and dav1d the BSD 2-Clause license. Refer to each shipped license
for its exact terms. FreeType portions are copyright The FreeType Project
(www.freetype.org). All rights reserved.

The app dynamically links the media libraries in `Contents/Frameworks`.
`Contents/Resources/media-provenance` includes every exact source archive,
build script, source checksum/URL list, patch, license notice and configure
record. The workflow artifact also includes these files. There is no dependency
on a separate source-offer server or an expiring CI artifact to obtain the
corresponding media sources from a downloaded app.

Users may rebuild/modify these libraries and replace compatible dylibs in
`Contents/Frameworks`. Preserve install names and ABI, then ad-hoc sign changed
dylibs and the app (`codesign --force --sign - PATH`, libraries first, app last).
No hardened-runtime library validation is requested. Reverse engineering to
debug modifications to these LGPL libraries is permitted.

To reproduce, use an Apple Silicon Mac with Xcode command-line tools, Meson,
Ninja and pkg-config. Install Meson 1.12.1 and Jinja2 3.1.6 (MarkupSafe 3.0.3)
in the same Python virtual environment and put its bin directory first on PATH; set absolute, empty `MPV_SOURCE` and `MEDIA_WORK`
directories, run `bash scripts/macos/build-media.sh`, then
`python3 scripts/macos/prepare_bundle.py` from the repo root. Install the
repository Rust toolchain and npm dependencies, then run the exact Tauri build
command in `macos-bundle.yml`. Debug development without `MPV_SOURCE` still uses
Homebrew pkg-config; release builds require the staged libraries.

## Verification and acceptance

Download `macos-bundles-<commit>-<attempt>` from the manual **Release** run.
The DMG, `README.md`, `BUILD.txt` and `SHA256SUMS.txt` sit at the top of the
zip; all verification output is under `evidence/`.
`BUILD.txt` identifies its commit and run; `SHA256SUMS.txt` records the DMG.
`evidence/media-provenance/` holds the media build provenance.
`evidence/dependencies-signatures.txt` records `otool -L` and ad-hoc signatures for the
executable and all bundled libraries. Inspection rejects non-system absolute
library paths, missing dependencies, external rpaths and non-arm64 Mach-O files.
`evidence/media-runtime.txt` records the bundled FFmpeg libraries' runtime license and
configure strings, the presence of the dav1d AV1 decoder, plus successful libmpv API 2 initialization with null audio/video. These checks
prove package structure and loadability, not video output or Gatekeeper UX.

Before acceptance, download the DMG through a browser into a freshly reset Mac
VM. Preserve and record its quarantine attribute; verify SHA-256, mount it and
copy the app into Applications. Keep Homebrew off the launched app's PATH and
verify no Homebrew library is loaded. Record `xattr -l` before and after the
primary Terminal procedure in [code signing](code-signing.md), then launch
and capture the real app. Open Anyway is an unverified fallback, not a required
acceptance step. Sign in only to the QA Plex account and use
a QA codec fixture. Record the native backend result and bundled load evidence.
A release app cannot use the debug-only software GL switch: VM GL limitations
must be stated explicitly, with real-GPU playback checked under the Mac-host
rules if necessary. Reset the VM and stop any host app afterward.

Independent review and clean-VM acceptance remain required; a green build alone
is not evidence that these steps were performed.
