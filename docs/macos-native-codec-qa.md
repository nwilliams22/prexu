# macOS native codec verification — 2026-11-29

The real Tauri app played all eight tested QA fixtures through native libmpv
on the Apple M3 Pro host. Every row used VideoToolbox for video, decoded audio
locally, and used the original Plex part without a transcode session. This is
codec/decode evidence, not speaker, passthrough, full-window visual, sustained
performance, HDR-display, or M1/M2 acceptance.

## Method and source of truth

Source: `a8d7a4c` plus the debug-only decoder logging switch committed with this
report. The host's complete `src-tauri/src` hash manifest matched the tested
source. The built debug Tauri app loaded that revision's real frontend through
an isolated Vite server and SSH loopback tunnel. The helper drove Movies →
fixture card → Play from Beginning → Stop; it did not replace playback, inject
media responses, or reload the document between fixtures. The existing saved
session was verified as the Prexu QA Test Server before playback. Engine was
Native (mpv), quality Original, and direct-play preference Auto.

Host launch used `PREXU_QA_SILENT=1`, `PREXU_QA_DECODER_LOG=1`, and
`PREXU_QA_FRAME_DIR`. The first switch selects `ao=null`; audio is decoded but
never sent to the owner's speakers. The second enables only mpv video/audio
decoder and audio-output log modules in debug builds, and only with silent
mode enabled. Other verbose mpv modules can contain authenticated URLs.

Each bounded sample ran beyond 12 seconds. Native `player://time-pos`, actual
`GL_RENDERER=Apple M3 Pro`, monotonically increasing compositor frame counts,
`[vd]`/`[ad]` decoder messages, and two GL readbacks per fixture establish the
native path. Frame counts include initial idle/render activity; they are not
decoded-frame counts or an FPS benchmark. Readbacks are at render counts 60
and 240, converted losslessly from bottom-up RGBA to top-down PNG.

The app's `sourceDecision` records `route=direct` and
`reason=native-gate-bypass` for every fixture, followed by `URL chosen: direct
play`. Concurrent Plex `/status/sessions` samples show the original container
and stream codecs and no `TranscodeSession`. This PMS response did **not**
include explicit `videoDecision`/`audioDecision` fields; those missing fields
are not presented as server assertions. Direct-play is established by the
app's original-part selection together with the live session evidence.

## Results

All rows used the **native** engine, `hwdec-current=videotoolbox`, and **no Plex
transcode**. Audio was decoded by FFmpeg to PCM for the null sink; passthrough
was not used or tested.

| Codec under test | QA key | Video decoder surface | Audio decoder | Playback seconds | Render count at teardown |
| --- | --- | --- | --- | ---: | ---: |
| HEVC 8-bit | 12 | HEVC / VideoToolbox NV12 | AAC | 12.417 | 307 |
| HEVC 10-bit | 15 | HEVC / VideoToolbox P010 | AAC | 13.625 | 332 |
| AV1 | 11 | AV1 / VideoToolbox P010 | AAC | 12.583 | 311 |
| AC3 | 3 | H.264 / VideoToolbox NV12 | AC3 | 12.917 | 313 |
| E-AC3 | 1 | HEVC / VideoToolbox P010 | E-AC3 | 12.958 | 320 |
| TrueHD | 10 | H.264 / VideoToolbox NV12 | TrueHD | 12.958 | 320 |
| DTS | 9 | H.264 / VideoToolbox NV12 | DCA | 12.167 | 297 |
| DTS-HD MA fixture | 13 | H.264 / VideoToolbox NV12 | DCA | 12.880 | 326 |

**The AV1 row does not describe the shipped bundle:** its libraries included
`libdav1d`, which the bundle lacked until 2026-12-28, and the bundled FFmpeg
7.1.5 has no VideoToolbox AV1 support. The bundle decodes AV1 in software.

AV1 logs list `libdav1d` during decoder selection, then explicitly report
hardware decoding and a `videotoolbox[p010]` surface. The initialized surface
and `hwdec-current` establish hardware use; the initial decoder label alone
would be misleading.

The assignment's DTS-HD MA fixture gap is now resolved: live QA metadata for
key 13 reports `audioCodec=dca-ma`, stream codec `dca`, profile `ma`, and
`DTS-HD MA 5.1`. The app direct-played that source through the DCA decoder.
These logs do not independently certify bit-perfect lossless output or HDMI
passthrough; neither is claimed. No owner's-library media was used.

The initial HEVC8 exploratory run reached EOF before the bounded rerun. The
table uses the later bounded run; both remain distinguishable in the logs.
After stopping the app, all eight fixtures were restored and reread as their
initial state: offset 0, unwatched. Quality was restored to 1080p and the
pre-existing native preference retained.

## Comparison and decision

The `ia6w.1` HTML5 baseline (`spike/macos-webkit-codec-gap/FINDINGS.md`) already
established HEVC8/10, M3 AV1, AC3 and E-AC3 decoding. These native rows confirm
coverage and hardware engagement; they do not establish a new speed or power
advantage over HTML5. That historical baseline was not rerun here.

Native's demonstrated additional coverage is **TrueHD, DTS and the DTS-HD MA
fixture**, which the baseline WKWebView could not decode. This supports the
ADR's existing **HTML5 default, native opt-in** decision. No tested native
codec still transcodes, so no codec-transcode fix is needed from this run.
This conclusion does not settle separate HTML5 MKV/service investigations,
distribution, or other acceptance gates.

## Validation and evidence

- Mac `cargo build`: passed.
- Mac `cargo clippy --lib -- -D warnings`: passed (existing vendored-wry cfg warning).
- Mac `cargo test --lib`: 149 passed, 4 ignored.
- `git diff --check`: passed.
- An initial lifecycle-only test filter matched zero tests; the full library
  run above replaced it as validation.

Durable evidence is attached to [BAD-532](/BAD/issues/BAD-532): allowlisted
host decoder/render/source-selection logs, live Plex session samples, frame
summary, sixteen full-resolution readback PNGs, watch-state restoration,
source/binary identities, validation logs and the scratch driver procedure.
Raw credential-bearing application logs are excluded. The Mac app and SSH
forwarding were stopped; no VM was started. Independent review is tracked on
the issue; this report alone does not close `prexu-ia6w.8`.
