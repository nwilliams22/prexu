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
window close. Native mode also exercises mini-player and pop-out transitions.
Set `PREXU_JOURNEY_WAKE_HTML5=1` to exercise HTML5 play/pause/resume/stop/close
without a seek. It restores the QA fixture's server state and stops its processes.
It does not certify physical KDE idle timers. Windows acceptance additionally
requires `powercfg /requests` in win11-test; macOS assertions require a Mac run.

For Watch Together, run the two-native-client QA host/guest journey with
`PREXU_JOURNEY_WATCH_WAKE=1`. It uses real PIN sign-in, the production relay,
and the UI session creator/invite/join flow. Each app gets its own observable
portal. The wake slice checks no request in the paused lobby, exactly one per
playing app, host and guest pause/resume, seek without reacquisition, Stop and
session teardown, natural EOF, and normal application exit. Both accounts'
fixture state is restored. Supply the protected host and guest credentials.

```sh
CARGO_TARGET_DIR=src-tauri/target cargo build --manifest-path relay-server/Cargo.toml --locked --no-default-features
PREXU_JOURNEY_WATCH_WAKE=1 \
  PREXU_JOURNEY_RELAY=src-tauri/target/debug/prexu-relay \
  PREXU_JOURNEY_REPORT=/tmp/watch-wake.json \
  PREXU_JOURNEY_SCREENSHOTS=/tmp/watch-wake-screens \
  node scripts/real-journeys/lobby.mjs
```

For Windows, download a successful non-publishing candidate for the delivered
product commit, then run (with the QA credential in protected environment):

```sh
node scripts/windows-wake/run.mjs /tmp/candidate /tmp/windows-wake-evidence
```

The Windows harness verifies the installer checksum, uses the real PIN sign-in
flow (the protected credential stays on the host), drives the installed app,
and records `powercfg /requests` for display and system requirements. It checks
pause, resume, stop, normal close and forced termination. It restores the QA
fixture state, stops its SSH tunnel and resets win11-test on completion.

## Acceptance recorded on 2026-12-19

Linux real-app checks pass for native playback (including seek, fullscreen,
mini-player, pop-out, replay and natural EOF) and HTML5 lifecycle transitions.
Portal captures never exceed one active request and end at zero. Native Xvfb
screenshots show the player UI but capture the video surface as black; they do
not certify video rendering quality or physical KDE idle timers.

The Linux two-native-client Watch Together run also passes real QA host/guest
sign-in, invite/join, host and guest pause/resume, seek without duplicate
requests, Stop/session teardown, natural EOF and normal exit. Each app has its
own portal: one active request per playing app, zero per paused/stopped app.

Windows candidate `7b26d68` passes installed-app QA PIN sign-in and
`powercfg /requests`: display and system requests appear during playback,
disappear on pause/stop/normal close, return on resume, and disappear after
forced process termination. The real desktop screenshot shows the QA pattern.
The QA fixture state was restored and the VM reset after the run.
macOS assertions have not been runtime-verified.

The clean Windows snapshot's test-account password had expired on December 14
(`prexu-i78q`). `PREXU_WAKE_FIX_EXPIRED_ACCOUNT=1` is an explicit test-only
option to temporarily clear expiry on that existing account and reboot the
run-owned VM. The mandatory final reset discards the change. It does not change
the password or repair the clean snapshot; snapshot maintenance remains separate.
