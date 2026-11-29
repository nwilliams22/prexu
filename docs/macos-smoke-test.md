# macOS native playback smoke test

## Scope and preparation

Run the built Tauri app against **Prexu QA Test Server**, never a personal
library. Record the source revision, OS, Rust/Node versions, build profile,
renderer, fixture keys and engine setting. Use the scenarios below alongside
[the general playback smoke test](phase2-smoke-test.md).

The VM has no accelerated OpenGL. A debug build launched with
`PREXU_QA_SOFTWARE_GL=1 PREXU_QA_SILENT=1` uses Apple's software renderer and
a null audio sink. Confirm `GL_RENDERER=Apple Software Renderer` in the log.
This validates visible behavior, not GPU performance, audible sound, HDR,
HDMI passthrough or release-package portability. Release builds ignore the
software-renderer override. HTML5 remains the normal macOS default.

Build with Homebrew `mpv` and `pkg-config` installed:

```sh
npm ci
npx vitest run
npx tsc --noEmit
(cd src-tauri && cargo clippy --all-targets -- -D warnings)
(cd relay-server && cargo check)
npx tauri build --debug --bundles app --config '{"bundle":{"createUpdaterArtifacts":false}}'
```

For a small VM, `CARGO_PROFILE_DEV_DEBUG=0` reduces debug-symbol storage without
disabling debug assertions or the QA renderer switch. Install the resulting
`Prexu.app`, sign in through the normal Plex PIN flow using the authorized QA
account, and choose **Native (mpv)**, **Original quality**, Direct Play **Auto**.
Use `axui`/mouse/keyboard against the real app, not a component preview.
Save initial fixture watched flags and resume offsets; restore them afterward.
Always reset the VM after copying evidence out.

## Recorded run: 2026-11-29

Tested application source: `0c39de2` (based on `be21b9e`), delivered as
`047f724` after rebasing over unrelated journey-test changes. All 607 manifest
files still match the delivered source byte for byte. A SHA-256 manifest
matched all 607 frontend/native source and selected build-input files between
the checkout and VM. The debug `.app` contained the built frontend; no Vite
server or mocked media responses were used. Environment: macOS 26.6.2
(25G83), arm64, Rust 1.94.1, Node 26.13.0. Native renderer: Apple Software
Renderer. Window sizes: 1024×680 and 900×650 logical points; fullscreen:
1024×768. Screenshots are Retina captures.

| Gate | Result |
| --- | --- |
| `npx vitest run` | PASS: 243 files, 2,744 tests |
| `npx tsc --noEmit` | PASS: exit 0, no diagnostics |
| `cd src-tauri && cargo clippy --all-targets -- -D warnings` | PASS after moving the compositor test module below production items; the first run correctly rejected `items_after_test_module` |
| `cd relay-server && cargo check` | PASS |
| Debug Tauri app build | PASS |

Clippy emits existing dependency warnings from vendored wry; the strict
application gate exits 0 without suppressing the failing lint.

| Scenario / repeatable action | Recorded result |
| --- | --- |
| Init/teardown ×10: Pattern (key 2), Play from Beginning → advancing seekbar → Stop → details | PASS: all ten cycles completed; playheads reached 3–4 seconds, with separate render attach/detach events and nonzero frame counts |
| Pause and seek forward/back | PASS: paused at 0:02, forward 30 seconds reached 0:32; rewind returned to about 0:02 and resumed playback advanced |
| Fullscreen via control and `f`; stop while fullscreen | PASS: full display video, normal window restored, and stopping fullscreen returned to the 900×650 details window |
| Minimize, drag to another corner, resize window and restore | PASS: native video occupied the bottom-right mini-player, moved to top-left, remained aligned at 900×650, and restored to the full player |
| Overlay alignment and macOS popout capability | PASS: title/seekbar/transport controls over visible video; no native Pop out control. Fullscreen and mini-player screenshots retained |
| Audio selection | PASS for the fixture's single English AAC track; `set_audio_track Some(1)` logged. Alternate audio-track switching and audible output are not certified |
| Subtitle selection and cue rendering | PASS: focused rerun at ~3s displayed “Prexu QA subtitle line one”; None removed it; reselecting English SRT restored it, including correctly scaled mini-player captions |
| Codec fixture playback | PASS: key 15 (HEVC10/AAC) and key 13 (H.264/DTS-HD MA) displayed decoded video and advancing playheads with the native renderer. No hardware-decoding/performance claim |
| Engine fallback: quit, relaunch without software override, retain Native preference, resume Pattern | PASS: accelerated pixel-format failure → unavailable status → HTML5 remount; saved 1:33 resume advanced to 1:51 with visible video |
| Close app during native playback | PASS: quit during DTS-HD fixture playback; no `prexu` process remained |

A macOS software-update notification overlays part of the desktop in the
captures. Transitional drag screenshots are not used as settled geometry proof;
`mini-resized.png` records the settled top-left placement. Some initial UI
commands matched a background control or the wrong play label; those are test
input errors, not product failures, and the checks were repeated with the
correct visible controls.

## Evidence and cleanup

Gate logs, source manifest, lifecycle output, allowlisted renderer/command logs
and real-app screenshots are attached to [BAD-536](/BAD/issues/BAD-536).
Token-bearing request logs are excluded.

After the first pass, keys 13 and 15 were restored to offset 0/unwatched; key 2
was restored to offset 93,980ms/watched. Pattern reached EOF during the fallback
check, increasing its QA play count from 9 to 10; that historical play-count
increment was retained. The VM was reset after evidence collection.

The focused subtitle rerun rebuilt the same source in a fresh VM and verified
the 2–10s cue visually. `subtitle-on.png`, `subtitle-off.png` and
`subtitle-mini.png` distinguish enabled, disabled and minimized captions.
That VM was also reset. Cross-platform CI for the delivered report commit is
linked in the BAD-536 closeout; the rebase changed only journey-test scripts,
and the report/index edits do not change the application binary.
