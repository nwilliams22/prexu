# Playback wake inhibition

The app holds one OS request while native or HTML5 playback is active. It
keeps the request during transient buffering, seeks, fullscreen and player
layout changes. Pause, EOF, stop, playback error and teardown release it.
Native playback starts holding only after mpv's first PlaybackRestart; loading
paused never acquires. HTML5 uses the media element's `playing` event, not
`play` intent. Watch Together uses these same engine transitions.

The dedicated Rust worker owns all platform handles. Native events and HTML5
IPC share it; repeated notifications and engine-fallback overlap cannot create
multiple requests. HTML5 IPC is serialized across effect cleanup/remounts.

- Linux: a private session D-Bus connection calls the XDG desktop portal's
  Inhibit with Idle (8) and Suspend (4). Request.Close and disconnection release
  it. KDE Wayland is supported through its portal backend; a missing portal
  degrades to a debug log, retried on the next playback transition.
- Windows: the worker calls SetThreadExecutionState with CONTINUOUS,
  DISPLAY_REQUIRED and SYSTEM_REQUIRED, and clears them on the same thread.
- macOS: IOPM assertions prevent user-idle display and system sleep.

The OS releases these process/connection/thread-owned requests on a crash.
Normal acquire/release appears as `[player:wake]` in Prexu.log. Explicit user
lock/suspend and administrative policy remain under OS control.

## Verification

```sh
npm run test:run -- src/hooks/player/useHtml5WakeLock.test.ts src/hooks/usePlayer.test.ts src/hooks/usePlayer.engine.test.ts
cargo test --manifest-path src-tauri/Cargo.toml --lib wake_lock --locked
cargo build --manifest-path src-tauri/Cargo.toml --locked
PREXU_JOURNEY_WAKE=1 PREXU_JOURNEY_REPORT=/tmp/wake-journey.json \
  PREXU_JOURNEY_WAKE_REPORT=/tmp/wake-portal.json \
  PREXU_JOURNEY_PERF_LOG=/tmp/wake.log node scripts/real-journeys/native.mjs
```

The journey uses the authorized QA Plex account, the real Tauri application,
Xvfb and an isolated observable D-Bus portal. It asserts idle+suspend flags,
one request during playback/seeks/fullscreen, and zero after pause, stop and
window close. It restores the QA fixture's server state and stops its processes.
It does not certify physical KDE idle timers. Windows acceptance additionally
requires `powercfg /requests` in win11-test; macOS assertions require a Mac run.
