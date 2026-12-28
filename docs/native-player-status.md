# Native player — current implementation status

Audited 2026-09-20 against local `main` at `dfe5d8c` and the local Beads database.
This describes source implementation, not a fresh hardware certification.
Application metadata was prepared for 0.8.0, which was tagged on 2026-09-28 but
never published, and **0.8.1 was released on 2026-10-27** — in both cases with GPU,
audio and display-transition acceptance explicitly **not performed**; see the
changelog's *Known untested on Windows* section. Approval to ship is not evidence
of correctness; treat those paths as unverified. Linux support is experimental in
0.8.1: it is the first release since 0.7.1 to publish AppImage/rpm bundles, and
those bundles link system libmpv without provisioning it (`prexu-axj4.7`).

## Engines and architecture

| Platform | Current application behavior | Rendering |
| --- | --- | --- |
| Windows | Native by default; HTML5 selectable and runtime fallback supported | libmpv render API → ANGLE/D3D11 → DirectComposition, with composition-hosted WebView2 UI |
| Linux | Native by default; HTML5 selectable and runtime fallback supported | libmpv OpenGL render API → GtkGLArea below transparent WebKitWebView in GtkOverlay |
| macOS | Native by default when accelerated OpenGL is available; HTML5 selectable and runtime fallback supported | NSOpenGLView under WKWebView; AppKit render API, main-thread frame pump and ordered teardown |

Engine choice is resolved once per player mount in
[`engineResolution.ts`](../src/hooks/player/engineResolution.ts). A runtime
failure requests a remount onto HTML5. Linux dynamically links system libmpv:
a missing loader dependency can prevent process startup, before fallback can run.

Windows no longer uses the original sibling `host_window.rs` / mpv `wid`
architecture. The [original rollout](archive/native-player-rollout.md) is
archived for historical context; its resume instructions are obsolete.

## Implemented behavior

- Native transport, volume/mute, track selection, subtitle styling, audio
  processing, fullscreen, and Plex timeline reporting.
- Player overlay with the application layout retained but hidden during full
  playback; in-window mini-player keeps the application navigable.
- Popout on Windows and Linux. Wayland placement/keep-above differs from X11:
  the window shrinks in place and compositor controls govern pinning.
- Mute persists across handoffs within a session; stopping and starting a new
  session resets mute. Volume is persisted separately.
- Linux first-frame reveal is armed on load and fired by the GLArea render
  handler. Transition chrome hides while geometry is changing.
- Linux mpv warmup, event-driven property observation, streaming local-file
  responses, and compositor quiescence outside active playback.
- Dropped-frame fallback (`prexu-wl3b.19`): when playback cannot keep up
  (native `player://perf`, HTML5 `getVideoPlaybackQuality()`), the player
  offers a non-blocking switch to the next lower server-transcode preset at
  the current position, or switches without asking when Settings → Playback
  → "Lower quality automatically when playback stutters" is on (default
  off). Thresholds and rules: `docs/performance.md`, "Dropped-frame
  fallback". Accepted on Linux on 2026-12-08 (BAD-676): GPU lab, software
  decode, app under `CPUQuota=40%`. 4K HEVC10 raised the offer, the 1080p
  transcode resumed at the same position with 0 drops, and 1080p H.264 did
  not raise it. Windows and macOS HTML5 are not yet exercised in the real app.

## Validation and remaining acceptance

The [Linux hardware-decode matrix](linux-hardware-decode.md) records the
2026-12-02 AppImage candidate measurement: RTX 5090 NVDEC passes for HEVC
Main 10 and AV1, with both software fallbacks verified under llvmpipe.
Intel/AMD VAAPI and audio output remain untested; see the matrix limits.

The automation epic `prexu-pd1x` is closed. See
[validation coverage](test-automation-plan.md) and the
[hardware runbook](hw-probe-runbook.md). A green unit suite does not establish
GPU, window-manager, packaged-app, or per-codec correctness.

Beads still tracks Linux feature acceptance (`prexu-axj4.5`), hardware decode
coverage (`prexu-axj4.6`), distribution (`prexu-axj4.7`), codec verification
(`prexu-axj4.8`), and final gates (`prexu-axj4.9`). Some descriptions predate
merged fixes; read notes and current code before treating a title as missing
implementation. X11 verification (`prexu-5jxx`) is deferred.

Linux CI provisions libmpv and compiles/tests the native player. The release
workflow installs `libmpv-dev` so the Linux target links (`-lmpv`); before that
was added, the 0.8.0 Linux release build failed at link time (`BAD-282`). That
covers build-time linking only — it is **not** runtime provisioning: the Linux
bundle config selects AppImage/rpm but has no explicit rpm libmpv dependency,
and the release runner's libmpv is API 1.x. Self-contained AppImage operation
and LGPL build provenance remain acceptance work under `axj4.7`. The 0.8.1
release publishes those bundles anyway, labelled experimental in the changelog
and in the release notes: no Linux release artifact has been installed or
launched from a published release.

Windows Japanese IME candidate movement (`prexu-x2bt`) was verified on
2026-11-11 with candidate `37fca703d7ec68f2a8361dd8240f54e96460dd34`
and WebView2 156.0.4314.58. During active composition, a WebView2-only bounds
refresh keeps the candidate popup with the caret on programmatic movement and
native titlebar dragging. The outer window is not resized. The software-rendered
VM passed both movement checks, inline composition, commit and cancellation on
the primary 100% display. This does not certify other IMEs, mixed-DPI movement,
alt-tab or physical GPU hardware.

Known follow-ups include fullscreen transition verification (`prexu-6p8k`),
as well as WebKitGTK large-resize presentation
lag (`prexu-41cw`,
`prexu-v6pr`). The latter reproduces without the app compositor; further work
is presentation-layer profiling and an upstream evidence report.

macOS has the platform-aware HTML5 codec gate and an AppKit compositor
(`prexu-ia6w.5`). The compositor binds libmpv on the main thread, follows backing
pixel dimensions on resize, and frees the render context before its GL drawable.
Initialization/render failures latch an unavailable reason and emit
`player://engine-failed`, which falls back to HTML5. Minimize is
implemented with shared logical-point margins; separate-window popout remains
unsupported. The video view follows AppKit’s content layout rectangle so the
titlebar is excluded from the same coordinate space used by the WebView. Debug
host checks can set `PREXU_QA_SILENT=1` for `ao=null`.
Debug builds also accept `PREXU_QA_SOFTWARE_GL=1`, which swaps the accelerated
pixel format for the Apple Software Renderer (GL 4.1 core). This lets the tart
Mac VM, which has no accelerated GL 3.2 core renderer, run the native player
for layout, overlay-alignment, fullscreen and mini-player UI checks with
screenshots. It is never GPU or performance evidence; that still comes from the
Mac host. Release builds ignore the variable.
The software path uses the next strictly larger multiple of 16 for its backing width and
uses CGL's surface backing-size override. AppKit scales that buffer to the actual
view; logical mini-player margins still update on every drawable resize. This
avoids striped/white software presentation at widths such as 900 logical points.
It can add slight horizontal resampling and is only for VM layout checks; the
release GPU drawable and pixel format are unchanged.

Auto uses native on macOS, as on Windows and Linux; HTML5 stays selectable.
Render-init failures use the existing session fallback and player remount.
macOS weak-links libmpv and checks `mpv_create` availability before compositor
setup. An absent dylib records an unavailable reason for the engine-status probe
and prevents native initialization. Build-time Homebrew libmpv is still required.
Mac VM acceptance on 2026-11-26 verified the actual app weak-load command,
launch with libmpv absent, Settings Auto/Native/HTML5 choices, and real QA Movies
HTML5 playback after native unavailability. A saved 62.087-second QA Pattern
offset survived the missing-dylib fallback remount and advanced to 1:04.
This verifies fallback, not native GPU rendering (`prexu-ia6w.6`).

Synthetic HEVC 10-bit checks on an Apple M3 Pro exercised VideoToolbox, framebuffer
readback, HiDPI resize and three attach/detach cycles. These do not establish
visible React-overlay composition, fullscreen/display transitions, audio, or
real-library acceptance. Those remain open on `prexu-ia6w.5`. The VM cannot
create the accelerated GL pixel format and is useful only for fallback checks.
The [macOS ADR](adr-native-player-macos.md) records the accepted architecture.

The manual [Windows candidate workflow](windows-candidate.md) prepares NSIS/MSI
artifacts without publishing a release. Candidate run `36384566080` succeeded;
unattended acceptance run `36390510490` passed NSIS/MSI installation, frontend
readiness, upgrade/settings retention and uninstall. Negative run `36390513402`
failed both formats for a deliberately removed runtime DLL. See the candidate
guide for exact revisions and evidence. These checks (`prexu-vbb2.5`) do not
satisfy GPU/audio, authenticated media or updater acceptance (`prexu-0828`).

Those unsatisfied checks were **waived for the 0.8.x releases, not completed**. A
hosted runner has no graphics card and no audio device, so visible video output,
audible playback and window/DPI/fullscreen transitions could not be proven there;
the owner chose on 2026-09-28 to ship with the gap documented and re-affirmed that
for the published 0.8.1 release on 2026-10-27. The acceptance runs named above
were executed against candidate `707e865` and were not re-run against the 0.8.1
tree. Verification still needs a Windows machine with working GPU acceleration
(`prexu-0828`, `prexu-6p8k`, `prexu-wiyy`) or the automated composed-screen route
(`prexu-vbb2.4`, `prexu-vbb2.6`). Do not cite a 0.8.x release as evidence that
native Windows rendering works.

## Development invariants

- Keep the vendored Wry fork and Tauri's Wry dependency on the same version.
  Current fork: Wry 0.57.1; Tauri lockfile version: 2.12.5. An unpatched second Wry
  version can compile successfully while silently breaking composition hosting.
- Linux webview transparency must be requested at creation. The toplevel stays
  opaque; the webview widget composites transparently over video.
- Do not force `WEBKIT_DISABLE_DMABUF_RENDERER=1` for normal native playback:
  it breaks transparent compositing on the tested stack.
- Keep GTK/GL work on the main thread; GTK signal panics abort the process.
  Preserve the webview's parent/grandparent structure required by Wry resizing.
- Treat mpv's GL state as dirty after rendering; restore state before other GL work.
- Windows shared-texture handoff needs both directions synchronized: `glFinish`
  completes ANGLE writes; the D3D11 event query completes `CopyResource` reads
  before the next frame can clear or overwrite that texture. Present alone is
  not a consumer-completion fence.
- Preserve synchronous audio cut with background teardown; do not put an event
  pump join back on the frontend's exit path.
- Keep `AppLayout` hidden with `visibility:hidden`, not `display:none`, during
  full playback so observer-driven grids retain their layout.

## Framework updater compatibility

The desktop lockfile resolves Tauri 2.12.5, updater 2.14.1 and zip 9.1.3.
The Wry 0.57.1 fork retains Windows composition hosting and Linux creation-time
transparency. Windows bindings match Wry: windows 0.62 and webview2-com 0.39.
The updater requires Rust 1.90 or newer; archive support remains enabled.

Run `python3 scripts/check-updater-compatibility.py` (Windows: `python`). It
copies the resolved updater source into a temporary directory, verifies matching
framework/archive/signature versions, and runs its signature and payload tests.
Linux tests cover raw and tar.gz AppImage replacement in temporary directories;
Windows probes cover raw EXE/MSI and ZIP extraction without launching installers.
The harness also rejects duplicate Wry versions or bypassing the local fork.
Both native CI jobs run this check. It does not prove installed-app upgrading,
GPU composition, audio, or display transitions on physical hardware.

## Source map

| Area | Entry point |
| --- | --- |
| Engine selection | `src/hooks/player/engineResolution.ts` |
| Native player state | `src-tauri/src/player/mod.rs` |
| Commands | `src-tauri/src/player/commands/` |
| Events and timeline | `src-tauri/src/player/events.rs`, `timeline.rs` |
| Windows composition/rendering | `composition_host.rs`, `video_render.rs`, `angle_loader.rs` in the player directory |
| Linux compositor | `src-tauri/src/player/linux_compositor.rs` |
| Startup and diagnostic modes | `src-tauri/src/lib.rs` |
| Windows runtime staging | `src-tauri/build.rs`, [binary setup](../src-tauri/bin/README.md) |

## Picking up work

Session paused at the user's request on 2026-09-20. Resume only when requested.
Use `bd prime`, `bd ready`, and `bd show <id>` for live scope and acceptance.
Do not switch to an old release branch based on archived instructions.

Documentation refresh (`prexu-4fkl`) and relay security (`prexu-9f4s.4`) are
complete locally and closed in Beads. The security changes passed 40 relay tests,
mutation checks, clippy, production compilation, formatting and diff checks.
The user authorized committing and pushing this work after the pause. Use Git
history and remote status to verify source delivery; deployment remains pending.

The agreed pickup is **relay lifecycle `prexu-9f4s.5`**, followed by **client
lifecycle `prexu-9f4s.3`**, continuing the `prexu-9f4s` review-remediation epic.
Other remaining children cover startup robustness (`prexu-9f4s.8`) and player
teardown (`prexu-9f4s.7`); their relative order has not been selected. The native
visual harness (`prexu-vbb2`, driver `prexu-331f` first) remains a later testing
investment, not the immediate next task. Beads owns live status and dependencies.

The documentation refresh and relay fixes were prepared on `main`. The libmpv
lifetime edits in `src-tauri/vendor/libmpv2/src/mpv/events.rs` and `protocol.rs`
are now committed: they apply rustc 1.94.1's own `mismatched_lifetime_syntaxes`
suggestion, and `cargo check -p libmpv2` reports 0 warnings with them and 2
without. Local `PLAN.md` and `opencode.json` remain untracked by choice and are
not part of any work here. Inspect the diff before making further changes;
future work still follows the conservative repository policy.

Before deploying the relay, configure `--public-url ws(s)://host[:port]/ws`;
without it, invitations are disabled. See [relay setup](remote-access-setup.md).
This handoff is not a deployment instruction.


### macOS startup visibility and reload diagnostics

The window-state plugin must not restore `VISIBLE` on macOS. Its default
restore path calls `show()` even when there is no saved state, overriding
`visible: false` before WKWebView paints. macOS now reveals only on the
frontend `app_ready` handshake. The first call orders the window in at zero
alpha (hidden WKWebView suspends animation callbacks); after two animation
frames the second call restores alpha to one. A one-second post-commit fallback
also reveals when an occluded/background desktop suppresses animation frames;
logs distinguish `paint-boundary` from `committed-fallback` (the latter is not
proof of a WebKit paint). The three-second watchdog logs
a delayed frontend but does not reveal an unpainted window. If the frontend never starts, the
window stays hidden and the startup log is the diagnostic source.

After the OpenGL view becomes visible, its context clears and rebinds the
drawable before render-context creation. A drawable installed while the window
was hidden otherwise produced black software-GL presentation until resize.

Auth redirect/loading states and the lazy player chunk show loading UI rather
than returning an empty app body. In particular, the player fallback must remain
opaque while the underlying AppLayout is hidden for a newly active session.

The old QA sign-in helper used `location.assign('/item/2')`, causing a full
reload and a second splash cycle. Normal Movies/card/Play navigation uses the
router and needs no reload. The explicit server-discovery error Retry action
still reloads; it is outside normal sign-in/playback navigation. Do not use a
reloading helper as evidence of normal startup behavior.

For debug macOS QA, set `PREXU_QA_FRAME_DIR` to an existing scratch directory.
The compositor writes RGBA8 OpenGL readbacks every 30 rendered frames, bounded
to the first 1,800 frames per attachment. Filenames contain Unix milliseconds,
frame count and dimensions; rows are bottom-to-top. This is opt-in because
readback and disk I/O affect timing. `[player:macos]` logs include view
hide/unhide, render attachment/detachment and the frontend readiness source
with visibility before reveal. GL readback proves video-buffer contents, not
WKWebView or whole-window composition; pair it with timed VM screenshots.
