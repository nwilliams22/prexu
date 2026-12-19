# Isolated real-service journeys

Run the full required gate from the repository root with project dependencies,
Playwright Chromium, a debug Linux native binary, Xvfb, dbus-run-session,
python3 and fusermount3 installed:

```sh
cargo build --manifest-path relay-server/Cargo.toml --locked --no-default-features --bin prexu-relay
PREXU_JOURNEY_PROGRESS=1 PREXU_JOURNEY_REPORT=/tmp/prexu-full-journeys.json \
  node scripts/real-journeys/full.mjs
node --test scripts/real-journeys/*.test.mjs
```

Supply `PREXU_QA_PLEX_AUTH` and `PREXU_QA_PLEX_GUEST_AUTH` through protected
environment variables, never arguments or checked-in files. Both identities must
be distinct and expose only **Prexu QA Test Server**, with rating key `2` named
**Prexu QA Pattern**. The installed fixture is 119040 ms. The service must be
idle; these checks do not provide a cross-machine lease. Do not run another QA
client at the same time.

`PREXU_JOURNEY_APP` selects the debug native executable, and
`PREXU_JOURNEY_RELAY` selects the production relay executable. Defaults are
`src-tauri/target/debug/prexu` and `relay-server/target/debug/prexu-relay`.
The native report records the binary SHA-256, but does not independently prove
its source revision. Build the intended revision before acceptance. The relay
rejects an invalid credential as a negative control: a test-mode relay must fail.

`full.mjs` runs browser, native and relay slices sequentially, then requires
exactly one PASS for every row in `full-contract.mjs`. Missing rows, duplicates,
FAIL, SKIP, NOT_RUN and UNSUPPORTED fail the full gate. Cross-slice placeholders
are ignored only when their required concrete rows are supplied by the other
slice. There are no implicit unsupported waivers. The JSON contains the full
slice reports as well as the required-row verdict. Attach it to the task;
`/tmp` paths alone are not durable evidence.

## Fix Match merge acceptance

`PREXU_JOURNEY_ACTOR=1 PREXU_JOURNEY_MATCH_MERGE=1` runs a real apply journey
with screenshots (`PREXU_JOURNEY_SCREENSHOTS`) and the QA account. It creates a
temporary "Prexu QA Match Merge" movie library pointing at the two existing QA
MP4 HEVC10 fixture directories (keys 14 and 15 in Movies). The original libraries
and media files are unchanged. It matches the first copy to Dark Skies (2013),
matches the second to the same film, and checks the surviving detail route,
persisted GUID, two media versions and 404 for the deleted source key. Each Apply
gets two immediate clicks. Cleanup removes only the temporary library, never
media files. The report must pass `native-match-normal`, `native-match-merged`
and `native-match-restored` before acceptance. An existing temporary library
with this name stops the journey so another run's work is never deleted.

## Coverage and boundaries

- `run.mjs`: real Plex-backed browser session restore, browse/search/detail
  identity against service metadata, and settings persistence after reload.
  Browser auth is seeded in an ephemeral profile; it does not establish PIN login.
- `native.mjs`: the real Sign in button creates a Plex PIN and invokes the
  native shell opener. A private URL handler links only that PIN with the
  authorized credential. It does not test the external web sign-in page or
  manual password entry. Native polling, server selection and Tauri storage are
  unchanged. It checks reload/session restore, progress/pause, early-stop watched
  preservation, playback beyond 65 seconds, service resume within two seconds,
  Resume-button progress within six seconds, and completion clearing the marker.
  The fixture must be watched; an existing resume marker is preserved as the
  initial baseline and restored at cleanup.
- Native queue checks restore a persisted queue containing the synthetic fixture
  twice, seek to EOF, click Play Now and verify index advancement and restarted
  time. This covers repeated-item queue handoff, not distinct-item identity,
  playlist creation or episode chaining.
- Native download checks wait for completion and a real local file, replace the
  isolated server address with an unreachable loopback address and an unmatched
  saved server identity (so discovery cannot repair the deliberate outage), restart the app,
  and verify local playback. Deleting the downloaded file must produce the
  explicit missing-file error. Download success alone is not offline acceptance.
- `PREXU_JOURNEY_ACTOR=1 node scripts/real-journeys/native.mjs` (driver
  `actor-driver.js`): with the relay address on a closed port, an actor Plex
  knows (bio, birth details, filmography from Plex's metadata provider), an
  actor matched only on the QA server (on-server rows, clickable, muted
  "More details unavailable." note) and the Watch Together not-set-up state;
  user-visible text must not contain a URL. Set
  `PREXU_JOURNEY_ACTOR_RELAY_URL` to a running relay's `ws://…/ws` for the
  relay-up variant: the same actor checks, and Watch Together connects. Set
  `PREXU_STOCK_WEBVIEW=1` (passed through to the app) for screenshots: with
  the compositor webview under Xvfb the captured frame can lag behind the
  page, although the DOM checks still pass. QA
  fixtures carry no cast tags, so the role-tag `actor=` filter is not
  exercised with a real person here.
- `PREXU_JOURNEY_ACTOR=1 PREXU_JOURNEY_DETAIL_TIMING=1 node scripts/real-journeys/native.mjs`
  (driver `detail-timing-driver.js`, BAD-712): cold first-visit timings in a
  fresh app process for an on-server actor from the cast fixture ("Ada
  Fixture", run `seed-cast-fixture.py` first), a person Plex knows
  ("Jermaine Fowler"), the QA Pattern movie and "Prexu QA Seasons". Each
  value is milliseconds from the route change to first content, photo,
  server titles, related row and fully loaded, plus request starts and ends
  from resource timing (`-1` = never). They land in the report as
  `timingMetrics`. The relay address is derived from the server unless
  `PREXU_JOURNEY_TIMING_RELAY` overrides it (`ws://127.0.0.1:1/ws` refuses at
  once). Set `PREXU_JOURNEY_DIST` to a `vite build` output: under the dev
  server the first visit to each route also pays its on-demand compile
  (measured at 5-6 s), which a shipped build does not.
- `PREXU_JOURNEY_ACTOR=1 PREXU_JOURNEY_SEASON_CAST=1 node scripts/real-journeys/native.mjs`
  (driver `season-cast-driver.js`): season pages against the cast fixture
  written by `python3 -I scripts/qa/seed-cast-fixture.py` (run it first; it
  only edits the QA server's "Prexu QA Seasons" and "Prexu QA Show"). With
  "Skip seasons page" on, the one-season show opens on its season page with
  the show's title, year, rating, genres, summary, full cast with photos and
  character names, and studio; Back leaves the show. Anthology seasons 2 and 3
  list only their own people, and a person with no photo shows initials. With
  the setting turned off in Settings, the show page stays and its season page
  still carries the show's information. The fixture has no ratings or extras, so
  those are not checked here.
- `PREXU_JOURNEY_ACTOR=1 PREXU_JOURNEY_INVITE=1 PREXU_STOCK_WEBVIEW=1 PREXU_JOURNEY_SCREENSHOTS=<dir> node scripts/real-journeys/native.mjs`
  (driver `invite-picker-driver.js`, prexu-9a2z): signs in as the QA host,
  opens Watch Together from a library card's context menu and requires the
  QA guest (username resolved from `PREXU_QA_PLEX_GUEST_AUTH`) in the invite
  picker, a `community.plex.tv/api` request and no plex.tv `/api/v2/friends`
  request. The report's `inviteReport` lists the picker's names and every
  plex.tv request path (no query strings) from Resource Timing; the
  screenshot is `invite-picker.png`. No relay is needed; the picker loads
  friends while showing the not-set-up state.
- `PREXU_JOURNEY_ACTOR=1 PREXU_JOURNEY_FIX_MATCH=1 PREXU_STOCK_WEBVIEW=1 PREXU_JOURNEY_SCREENSHOTS=<dir> node scripts/real-journeys/native.mjs`
  (driver `fix-match-driver.js`, BAD-793): with the relay address on a closed
  port, Fix Match on "Prexu QA Detail 0001" (2752) searches "Dark Skies": the
  same-named films must come first, each poster slot is the same size, cast
  fills in after the rows render without reordering them, the 2013 film lists
  Keri Russell and no two candidates share a cast line. A result without a
  poster must show the placeholder at the same row height (if Plex returns
  none, one image is pointed at a closed port so the real error path runs).
  Then IMDb ID `tt2387433` and a show title search on "Prexu QA Seasons" (17).
  Nothing is applied. `fixMatchReport` lists each row's title, year, cast,
  poster state and the hosts the webview contacted (no relay or TMDb host may
  appear); screenshots are `fixmatch-title`, `fixmatch-missing-poster`,
  `fixmatch-imdb` and `fixmatch-show`.
- `PREXU_JOURNEY_UP_NEXT=1 PREXU_JOURNEY_SCREENSHOTS=<dir> node scripts/real-journeys/native.mjs`
  (driver `up-next-driver.js`, BAD-718): plays "Prexu QA Seasons" S01E01
  from its detail page (the automatic episode queue is built and shown in Up
  Next), restarts the app (the queue is restored from localStorage), then
  plays "Prexu QA Pattern". Up Next must be empty with no count and no Now
  Playing row, and Shift+N / Shift+P must not load another item. S01E01's
  resume point is put back afterwards (`upnext-episode-state-restored`).
- `relay.mjs`: an isolated browser host and a real PIN-authenticated Tauri guest use
  the two identities and a fresh loopback production relay. Plain browser
  playback invokes native APIs, so the guest uses the supported native path. Session creation and invite dispatch use
  the production app service; the guest's visible invite, Join Session and Stop
  controls exercise UI reception, joining and leaving. The service-only browser
  host creates a protocol-v2 lobby and sends the production Start now message
  after the guest enters; two-native-client all-ready behavior is covered by
  `lobby.mjs`. Relay events and session/connection counts provide bounded
  independent comparisons. Public `/health` returns only `OK`, so the counts
  come from the relay's own `[relay:health] probe sessions=N connections=M`
  debug line, read from the relay's stdout by `relay-health.mjs` (`lobby.mjs`
  uses the same helper). The browser host loads `http://localhost:1420`, the
  only Vite origin the relay's `/ws` Origin allowlist admits. Explicit service disconnect,
  reload/reconnect, relay process failure and restart are checked against both
  app connection state and visible Settings connection status. Relay restart
  destroys the old session; the check proves authenticated reconnection, not
  automatic restoration of a destroyed session. Guest watch state is restored
  and checked after playback stops.

No Plex routes, player hooks or relay authentication are mocked. Native events
establish control/progress, not audible output, GPU correctness or composed-screen
acceptance. The headless tests do not replace hardware acceptance.

## Isolation and cleanup

Each slice owns its Vite instance and never attaches to another listener. The
native slice requires port 1420 free and asks Xvfb to allocate a free display.
Fresh HOME/XDG directories and private D-Bus isolate stores, downloads and logs.
The driver is injected only by this launcher, never by normal dev/build commands.
The relay uses an ephemeral relay port, port 1420 for its private Vite
instance, an isolated native guest profile/display and an ephemeral Chromium
host profile. Its nonce-scoped driver executes only run-supplied observations
and UI actions; no product player or auth hooks are replaced. Credentials and account responses remain in memory; child relay
processes receive an allowlisted environment without the credentials.

Raw app output, browser logs, traces, video, screenshots and storage snapshots
are not exported. Reports contain fixed labels, numeric comparisons, boolean
error categories and binary digests, never account names, URLs, tokens or raw
exceptions. Requests have bounded timeouts and refuse redirects.

Finally blocks close owned processes and servers, restore/check fixture state,
unmount the private document portal and delete profiles/caches. Restoration or
cleanup failures fail acceptance. Contention prevents restoration rather than
overwriting another client's state. Plex authorized-device history is not erased
by deleting a local profile.

For diagnosis, invoke a slice directly with `PREXU_JOURNEY_REPORT`. Native
`PREXU_JOURNEY_OFFLINE_ONLY=1` and `PREXU_JOURNEY_QUEUE_ONLY=1` narrow coverage;
the full launcher removes these flags. The native deadline is eight minutes.
Missing browser credentials fail unless `--allow-missing-service` explicitly
permits a SKIP; this option is never passed by the full gate. A passing diagnostic
slice is not full acceptance.

## Desktop download queue

Build the debug app from the commit being checked, then run:

```sh
PREXU_JOURNEY_DOWNLOAD_QUEUE=1 PREXU_JOURNEY_PROGRESS=1 \
  PREXU_JOURNEY_SCREENSHOTS=/tmp/prexu-queue-shots \
  PREXU_JOURNEY_REPORT=/tmp/prexu-queue.json \
  node scripts/real-journeys/native.mjs
```

This mode uses the same isolated native profile and PIN sign-in, then downloads
Season 1 episodes 1 and 2 from **Prexu QA Seasons** (show 17). It pauses
both using the real Downloads controls, reorders the second item first, restarts
the native process, and checks persisted order, paused state and partial bytes.
It resumes, verifies completion and native file presence, checks show/season
grouping, and deletes both files through the UI. The concurrency selector is
checked at its default 1, set to 2 for transfers, then changed to 3 and back to 1.
Controls must be visible and unobscured before the driver clicks them. This mode
requires `xdotool` and sizes the real app to 1900×1000 on a 1920×1080 display.
Screenshots of the paused/reordered queue and completed files are required.
The profile and downloads are removed during cleanup; attach the JSON and PNGs
to the task. No personal library or seeded download records are used. A run-owned loopback
proxy forwards only to the selected QA server and limits file response speed,
so the first pause occurs after bytes arrive. It preserves the native Range
header and the upstream 206 response; a positive resume offset is required after
restart. It never fabricates media bytes or metadata.


For the native paused-load backend contract, use
`PREXU_JOURNEY_PAUSED_LOAD=1 node scripts/real-journeys/native.mjs` with a newly
built debug app. This signs in through the real app, resolves the QA Pattern
source through production code, and exercises native IPC: decoder readiness
while paused, three seconds without time advance, explicit start, and a warm
solo load that autoplays. It does not exercise the Watch Together lobby or
establish audible silence on a physical output device. The lobby acceptance
must mount `usePlayer(key, offset, { initiallyPaused: true })`, report readiness
from `isPrepared`, and explicitly start only on relay `phase=playback`.

## Frame-drop telemetry

`PREXU_JOURNEY_PERF=1 node scripts/real-journeys/native.mjs` checks the native
`player://perf` event (prexu-wl3b.18) on the QA 4K HEVC Main10 fixture
(ratingKey 30). It signs in through the real app, plays the fixture through
native IPC and requires, in order: 8–24 samples in 20 s of playback, each with a
native `intervalMs` of at least 1000, a positive drop total and repeated rises in
the cumulative count (`native-perf-playing`); no sample in 8 s of pause
(`native-perf-paused`); a sample again after resuming (`native-perf-resumed`);
and no sample while the app window is unmapped with `xdotool windowunmap`
(`native-perf-hidden`). The report's `perfReport` holds every sample and, for the
pause window, the `mpv-event-pump` thread's context switches. Set
`PREXU_JOURNEY_PERF_LOG` to a file to keep the app's `[player:perf]`,
`[player:stats]`, `[player:hwdec]`, `core-idle` and `paused` log lines; nothing
else from the app log is exported.

`PREXU_JOURNEY_PERF_TRANSCODE=1` plays the same fixture with the *Always
transcode* preference (`directPlayPreference: "never"`), so the app calls
`/decision` and mpv reads the server's HLS transcode. The perf log then also
keeps the `transcodeDecision` line and any `ffmpeg: https: HTTP error` lines,
which is how the segment-fetch errors of bead `prexu-y2mq` are counted: before
the fix three starts logged 13, 8 and 11, after it 0, 0 and 0.

Drops need a starved decoder. Under Xvfb there is no GPU, so the fixture
decodes in software (`hwdec-current=no`). Limit the app, not the harness, to two
cores with a wrapper set as `PREXU_JOURNEY_APP`:
`exec taskset -c 0-1 /path/to/debug/prexu "$@"`. Limiting the whole harness
also starves the sign-in step. The report's `applicationSha256` is then the
wrapper's hash, not the binary's.

## Dropped-frame fallback

`PREXU_JOURNEY_STARVATION=1 node scripts/real-journeys/native.mjs` checks the
dropped-frame fallback (prexu-wl3b.19) through the real player UI. It signs in,
opens `/play/30?offset=0` (QA 4K HEVC Main10) and requires, in order: the
"Switch to 1080p (server transcode)" offer appears (`starvation-offer`);
clicking it continues within 6 s of the same position, with dropped / expected
frames ≤ 5 % over 15 s after a 6 s settle and no second offer
(`starvation-switch`); 30 s of `/play/3?offset=0` (QA Surround, 1080p H.264
direct play) raises no offer (`starvation-h264-clean`); and the watch state of
both fixtures is put back (`starvation-restore`). Screenshots
`starvation-offer`, `starvation-switched` and `starvation-h264` go to
`PREXU_JOURNEY_SCREENSHOTS`; `perfReport` holds the measured ratios and
samples; `PREXU_JOURNEY_PERF_LOG` keeps `[player:perf]`, `sourceDecision`,
`transcodeDecision`, mpv `HTTP error` and hwdec lines.

`PREXU_JOURNEY_POPOUT_RESIZE=1` (BAD-719) plays `/play/3?offset=0` (QA
Surround) in the player UI on a 1920x1080 Xvfb, clicks "Pop out floating
player", waits 6 s (quiet window), then posts `/popout-resize` twice, 10 s
apart: the launcher resizes the window with `xdotool windowsize` (no WM) from
805x545 to 1878x1088 in 12 steps 40 ms apart, like the owner's one-second drag
in the BAD-719 log, and straight back, so it rests at 805x545 between bursts.
`PREXU_JOURNEY_POPOUT_FIXTURE`
picks another ratingKey (QA Pattern, `2`, has a clean software-GL baseline).
`perfReport.windows` holds
dropped/expected frames for the quiet window, inside the bursts (a sample
counts as in a burst if it overlaps it or the 1.5 s after) and outside them,
plus `promptSeen` for the lower-quality offer. `PREXU_JOURNEY_PERF_LOG` keeps
the GLArea resize, margin write and perf lines. Software GL: compare two builds
on the same machine; the numbers are not GPU numbers.

The offer needs a starved software decoder: run the app through a wrapper set
as `PREXU_JOURNEY_APP` that pins it to two cores and turns hardware decoding
off, `PREXU_MPV_HWDEC=no exec taskset -c 0-1 /path/to/debug/prexu "$@"`.
`PREXU_MPV_HWDEC` is a QA-only override of mpv's `hwdec` (default
`auto-safe`).

## Normal end of playback

`PREXU_JOURNEY_END_EXIT=1 PREXU_JOURNEY_SCREENSHOTS=<dir> node scripts/real-journeys/native.mjs`
(driver `end-exit-driver.js`, prexu-wl3b.14) checks that a clip played to its
end raises no player error. On the QA 4K HEVC Main10 fixture (ratingKey 30) it
puts a resume point 25 s before the end on the server, clicks "Resume from" on
the detail page and lets the clip reach EOF, after which the player exits on
its own. It does this three times as is (`end-exit-resumed`) and three times
with "Pop out floating player" clicked once playback starts
(`end-exit-popout`). A try fails if a `player://error` event arrives or player
error text is on screen in the 6 s after EOF. `perfReport.tries` lists each
try, screenshots are `end-exit-<path>-<n>.png`, and `PREXU_JOURNEY_PERF_LOG`
keeps the EOF, teardown, `mpv error` and pop-out lines. The fixture's watch
state is put back (`end-exit-restore`).

## Library scroll

Build the debug app from the commit being checked, then run:

```sh
PREXU_JOURNEY_SCROLL_RESTORE=1 PREXU_JOURNEY_SCROLL_SECTION='QA Grid' \
  PREXU_JOURNEY_SCREENSHOTS=/tmp/prexu-scroll-shots \
  PREXU_JOURNEY_REPORT=/tmp/prexu-scroll.json \
  node scripts/real-journeys/native.mjs
```

This mode signs in through the real app, opens the library section whose
sidebar title matches `PREXU_JOURNEY_SCROLL_SECTION` (default `movie`) at
1280×800, and reports three rows. `native-library-deep-fill` jumps `<main>` to
30, 60, 90 and 45 % of the section and requires the rendered grid rows to
cover the viewport (gap ≤ 2 px) 1.5 s after each jump. The time for the
rows to cover the viewport is recorded, but it is not a pass condition.
`native-library-back-anchor` opens a card at 60 % and requires Back to restore
the same top item to within 2 px. `native-library-fresh-top` requires sidebar
re-entry to start at the top. `scrollMetrics` in the JSON holds the
measurements. Use **Prexu QA Grid** (about 500 items, virtualised and paged)
for deep-scroll checks; Movies is too small to virtualise. Nothing is written to
the server.

### Grid memory

`PREXU_JOURNEY_CACHE_SWEEP=1` (with `PREXU_JOURNEY_SCREENSHOTS`, driver
`cache-sweep-driver.js`, prexu-wl3b.12) signs in, opens Home and scrolls every
library, then records the `prexu_cache:*` key count and UTF-16 bytes. It seeds
400 expired entries and 300 live entries older than the app's own, reloads,
and requires the startup sweep to leave no expired key, at most 2 MB in total
and the app's own entries in place. `scrollMetrics` holds the counts per stage
(`boot`, `home`, `browsed`, `seeded`, `startup`, `restarted`).

`PREXU_JOURNEY_GRID_MEMORY=1` (with `PREXU_JOURNEY_SCREENSHOTS`) opens Prexu QA
Grid and samples WebKitWebProcess RSS from `/proc` signed out (`boot`), on Home,
at grid open, every 30 s of a sustained scroll (`PREXU_JOURNEY_GRID_SCROLL_MS`,
default 180000) and after 20 s idle. `scrollMetrics` holds the samples.

- `PREXU_JOURNEY_DIST=<dir>` serves that `vite build` output as the app instead
  of the dev server, so the release bundle (no React dev mode) is measured.
  Build it with `npx vite build --outDir <dir>`.
- `PREXU_JOURNEY_GRID_EXPERIMENT` is a comma list of on/off switches:
  `noanim` (no CSS animations or transitions), `nolayers` (no `will-change`,
  filters or backdrop filters), `hideimg` (posters load but are never painted).
- `PREXU_WEBKIT_*`, `WEBKIT_*`, `MALLOC_*` and `GLIBC_TUNABLES` are passed to
  the app for WebKit and allocator A/B runs. Under Xvfb Prexu selects WebKit's
  CPU renderer (software GL); `PREXU_WEBKIT_GPU_RENDERING=1` keeps the GL path.
- `PREXU_JOURNEY_LD_PRELOAD` becomes the app's `LD_PRELOAD` (it also reaches
  `dbus-run-session` and the WebKit children). Used to preload a profiling
  `libjemalloc.so` with `MALLOC_CONF=prof:true,...` for heap attribution
  (prexu-9334, `docs/performance.md`).
- Run-to-run noise on retained RSS is about ±40 MB; compare several runs before
  calling a smaller change.

### Home during a burst of library notifications

`PREXU_JOURNEY_HOME_BURST=1` (with `PREXU_JOURNEY_SCREENSHOTS`) signs in, lets
Home settle, then asks the QA server for a scan and an empty-trash of every
section five times (80 admin calls in about 3 s) and watches Home for 45 s
(BAD-708). It counts the dashboard's own `refetch triggered` / `fetch complete`
debug lines per row. `native-home-burst` passes when each row had at most one
request in flight at a time, every request completed, and both Recently Added
rows still show cards. A scan of unchanged files and an empty trash change no
metadata. Measured on 2026-12-09: 44 notifications gave about 40 requests per
row with up to 14 started in one second before the fix, 12 per row with one in
flight after it.

### Poster load order after a fast scroll

`PREXU_JOURNEY_GRID_MEMORY=1 PREXU_JOURNEY_POSTER_PRIORITY=1` (with
`PREXU_JOURNEY_SCREENSHOTS`) measures poster loading on **Prexu QA Detail**
(2,200 unique posters, `scripts/qa/gen-detailed-poster-library.sh`) in a
1900x1000 window (BAD-707). After sign-in the driver points the selected
server at the runner's proxy, which holds every `/photo/` request
`PREXU_JOURNEY_POSTER_DELAY_MS` (default 115) before forwarding it, so the
LAN-fast QA server answers at about 120 ms per poster. The proxy logs each
poster request's start, end or abort by rating key only. The driver then:

1. opens the library and times the first screen (`openVisibleMs`);
2. scrolls 240 px per frame until 1,000 items have passed, stops, and times
   until every card on screen shows its poster (`visibleCompleteMs`);
3. scrolls 20 px per frame for 10 s and counts on-screen cards without a
   poster each frame (`blankCardFrames`, `framesWithBlank`, `maxBlank`).

`posterSummary` in the report compares the proxy log with the screen:
`fast.startedWhere` splits the requests started during the scroll into items
already scrolled past (`behind`), on screen and ahead, and
`afterStop.endedOffScreenBeforeLastVisible` counts requests for off-screen
items that finished before the last on-screen poster. Build the debug app with
a free `PREXU_JOURNEY_PORT` (see below). For the BAD-674 low-end profile, wrap
the runner in the `systemd-run` scope described under visual effects. Nothing
is written to the server.

## Rail collapse persistence

`PREXU_JOURNEY_SIDEBAR=1` (with `PREXU_JOURNEY_SCREENSHOTS`, driver
`sidebar-persist-driver.js`, prexu-0vvj) checks that the rail's collapse toggle
survives a real process restart in both directions. On a fresh profile the rail
must open collapsed (the BAD-662 default). The driver clicks Expand navigation
with real X input and waits for the stored preference to read expanded, then
restarts the app. The rail must open expanded. It then clicks Collapse navigation
and restarts again, and the rail must open collapsed. Five frames are captured at
`PREXU_JOURNEY_EFFECTS_SIZE` (default 1920x1080); the report's `sidebarReport`
holds the shown state, rail width and stored value at each step.

## Watch Together lobby

`node scripts/real-journeys/lobby.mjs` runs two isolated native app clients with
real QA PIN sign-in and the production relay. Build the current desktop commit
first and set `PREXU_JOURNEY_APP` to that binary. Supply both protected QA
credentials above. Port 1420 must be free. Set `PREXU_JOURNEY_SCREENSHOTS` to an
external evidence directory and `PREXU_JOURNEY_REPORT` to a JSON output path.
Build the relay with an isolated `CARGO_TARGET_DIR` and `--no-default-features`;
never reuse the shared test-mode executable. The journey requires invalid-token
rejection before either real QA client starts.
The journey exercises the actual creator, resend, guest join, all-ready start,
participant removal and Start now with a no-show. It records stopped preparation
for three seconds, advancing playback on both clients, and restores each QA
account's fixture progress. It does not establish macOS acceptance or replace
Downloads coverage. Missing prerequisites or interrupted checks are NOT_VERIFIED.

For design evidence (BAD-720), set `PREXU_JOURNEY_LOBBY_SIZE` to `1280x800`
(default) or `1920x1080` and `PREXU_JOURNEY_LOBBY_EFFECTS` to `full` or
`reduced`. Both clients then run on a screen of that size with that Visual
effects level, and the screenshots are prefixed `<size>-<level>-`. The run adds
`host-session-creator`, `guest-invite-notification`, `host-participant-overlay`
and `host-manage-session` to the usual captures.
Before each capture the run also asserts the `data-fx-*` attributes match the level
and, in Reduced, that no element has a `backdrop-filter`; the facts are in the
report's `effects` array (BAD-807).

`PREXU_JOURNEY_LOBBY_QUALITY_PROMPT=1` adds `lobby-quality-prompt-stacked`
(prexu-ktct): after `host-participant-overlay` the host page emits synthetic
`player://perf` samples (half the frames dropped) until the dropped-frame offer
appears, requires the offer to sit wholly below the participant avatars and
inside the window, captures `host-participant-overlay-quality-prompt`, and
dismisses the offer. The drops are forced; this checks layout, not detection.

To accept a **deployed** relay instead of a spawned one (BAD-746), set
`PREXU_JOURNEY_RELAY_URL=wss://<host>/ws`. The journey checks `/health` over
verified TLS, still requires invalid-token rejection, and skips only the
relay-stdout session/connection counts (`"relay": "deployed"` in the report).
Both QA accounts' tokens go to that relay, exactly as the app sends them, so
use it only with a relay the owner has approved for QA traffic.
`PREXU_JOURNEY_PASS_ENV` (comma-separated variable names) passes extra
variables to the app processes, for example a test-only resolver override
when the agent host's LAN DNS returns an unreachable tailnet address.
`relay-cors-proxy.mjs <listen-port> https://<host>[:port]` fronts a deployed
relay over verified TLS for the Vite-served TMDb journeys below.

## Downloads storage warning

Build the debug app from the commit under test, then run:

```sh
PREXU_JOURNEY_DOWNLOAD_STORAGE=1 PREXU_JOURNEY_SCREENSHOTS=/tmp/prexu-storage-shots \
  PREXU_JOURNEY_REPORT=/tmp/prexu-storage-report.json node scripts/real-journeys/native.mjs
```

This uses the real PIN sign-in and QA Seasons season page, checks the Downloads
storage summary, requests the whole season, captures the insufficient-space
warning, and cancels it. It verifies that cancellation leaves the queue empty.
The launcher sets `PREXU_QA_DOWNLOAD_FREE_BYTES=1` only in its isolated app
process; the override exists only in debug builds. Actual directory usage still
comes from the filesystem. Screenshots and the report must be attached to the
tracking issue. The launcher stops its processes and removes its profile on exit.

For Watch Together drift and connection grace acceptance, run the two-native-client
lobby journey with `PREXU_JOURNEY_WATCH_CONNECTIONS=1`. It adds local guest drift
(three corrections), host socket loss/return, guest reconnect/rejoin, and host
absence beyond 60 seconds. Socket closure and a delayed first retry induce the
outage; authentication and session restoration use the real service. Set
`PREXU_JOURNEY_SCREENSHOTS` and `PREXU_JOURNEY_REPORT` to capture evidence. Use a
fresh desktop build and the isolated production relay described above. The run
restores both QA accounts' fixture progress and stops both desktops and servers.

## Download folder migration

Build the Linux desktop binary from the revision under test. Use a libmpv runtime
with the scaler LUT fix described in `docs/linux-dev.md`; if the host library is
unpatched, set `LD_LIBRARY_PATH` to the verified private runtime. Then run:

```sh
PREXU_JOURNEY_DOWNLOAD_MOVE=1 PREXU_JOURNEY_PROGRESS=1 \
  PREXU_JOURNEY_SCREENSHOTS=/tmp/prexu-download-move \
  PREXU_JOURNEY_REPORT=/tmp/prexu-download-move.json \
  node scripts/real-journeys/native.mjs
```

This uses the QA movie fixtures, the native folder picker, Settings confirmation,
local playback and screenshots in an isolated profile. The open-folder row checks
the path dispatched to the desktop handler; it does not inspect a file manager.
The runner cleans up its profile, moved files and child processes. Attach reports
and screenshots to the task before temporary evidence expires. macOS acceptance
requires a separate real-app run in the Mac VM.

For copyable links and pending invites, set `PREXU_JOURNEY_WATCH_INVITES=1` on
`lobby.mjs`. This closes the guest popup with Later, joins from the pending list,
then creates another session, copies its link through the host UI, reads the real
X11 clipboard, and pastes it into the guest's Watch Together invite form. Capture and
attach the screenshots and report. This covers pasted-link joining in the Linux
app; OS scheme delivery and macOS installation still need separate verification.

Set `PREXU_JOURNEY_WATCH_COLD_LINK=1` instead to create a lobby while the guest
is offline, copy its link, and launch a fresh guest app with that native URI
argument. The guest must complete real Plex PIN sign-in and server selection,
then join automatically. This exercises Linux native cold-start URI delivery;
macOS still requires opening the URI with the installed application in its VM.

## Mac VM host with a Linux native guest

This procedure uses the **Mac as host**, the protected `PREXU_QA_PLEX_AUTH`
account, and a Linux guest signed in with `PREXU_QA_PLEX_GUEST_AUTH`. Both accounts
must expose only **Prexu QA Test Server**. Only fixture `16`, **Prexu QA MP4 H264 AC3**,
is used. Reserve the VM and both accounts with the current verifier first.
An occupied local port or active QA session is a contention result, not a product
failure. Do not stop someone else's process. Read `/usr/local/share/mac-test/AGENTS.md`.

### Build and topology

```sh
sudo mac-test status
ssh -n -o BatchMode=yes mac-host mac-vm status
ssh -n -o BatchMode=yes mac-host mac-vm start
```

If the Mac is away, hold the run. Keep VM sound muted throughout. Use a clean VM;
never reset one held by another ticket. The acceptance baseline is commit
`51d528e47ebbab5190c36bf6529a8efa3d1f29a0`. Record the actual binary revision,
not merely the harness revision. `macos-candidate.yml` accepts a branch ref:
verify `main` points at the intended SHA before dispatch, and check the run's
`headSha` and artifact `BUILD.txt`. A queued workflow is not a built app.

Alternatively build that exact revision in the VM (the default native feature
requires libmpv even though this test uses the macOS HTML5 engine):

```sh
git archive --format=tar 51d528e47ebbab5190c36bf6529a8efa3d1f29a0 -o /tmp/mac-source.tar
scp -o BatchMode=yes /tmp/mac-source.tar mac-vm:/tmp/mac-source.tar
ssh -n mac-vm 'mkdir -p /tmp/prexu-acceptance && cd /tmp/prexu-acceptance && tar xf /tmp/mac-source.tar'
ssh -n mac-vm 'HOMEBREW_NO_AUTO_UPDATE=1 brew install mpv pkg-config'
ssh -n mac-vm 'cd /tmp/prexu-acceptance && npm ci && npm run tauri -- build --ci --bundles app --config '\''{"bundle":{"createUpdaterArtifacts":false,"macOS":{"signingIdentity":"-"}}}'\'''
ssh -n mac-vm 'cp -Rf /tmp/prexu-acceptance/src-tauri/target/release/bundle/macos/Prexu.app /Applications/ && open -a /Applications/Prexu.app'
ssh -n mac-vm 'shasum -a 256 /Applications/Prexu.app/Contents/MacOS/prexu'
```

In an isolated checkout of the recorded revision on bd-server, run `npm ci`
and build the Linux debug app with
`cargo build --manifest-path src-tauri/Cargo.toml --target-dir /tmp/mac-lobby-app`.
Use `/tmp/mac-lobby-app/debug/prexu` below. Build a dedicated production relay. Never substitute the shared
relay target, which may have `test-mode` enabled by another job:

```sh
cargo build --manifest-path relay-server/Cargo.toml --target-dir /tmp/mac-lobby-relay --no-default-features
ss -ltnp | grep -E ':1420|:18787'
PREXU_JOURNEY_APP=/absolute/path/to/debug/prexu \
PREXU_JOURNEY_RELAY=/tmp/mac-lobby-relay/debug/prexu-relay \
PREXU_MAC_APP_REVISION=51d528e47ebbab5190c36bf6529a8efa3d1f29a0 \
PREXU_MAC_EVIDENCE=/tmp/mac-lobby-evidence \
node scripts/real-journeys/mac-lobby.mjs
```

Use a Linux debug binary from the recorded source; the helper also records its
SHA-256. The Linux frontend comes from the harness checkout. The helper refuses
occupied ports, snapshots both accounts' watched flag and resume offset,
verifies that the relay rejects an invalid token, and opens a reverse SSH tunnel:
`ssh -N -R 127.0.0.1:18787:127.0.0.1:18787 mac-vm`. Thus **both clients use
`ws://127.0.0.1:18787/ws`**, with the VM loopback forwarded to bd-server's dedicated
production relay. Nothing listens publicly; no real token is sent to the relay
until its invalid-token check passes. Leave the helper running in its terminal.

### Sign in, create, prepare and start

Use a second terminal for Mac accessibility commands. Do not print or save
Safari's authentication URL, PIN, app stores, raw accessibility dumps containing
account details, or raw app logs. The helper's `pin` command reads the normal
Safari handoff in memory, checks the Plex auth origin, and links that PIN with the
protected host credential. It does not seed the app's auth store.

```sh
ssh -n mac-vm 'axui wait Prexu "Sign in with Plex" 30'
ssh -n mac-vm 'axui click Prexu "Sign in with Plex"'
```

Enter `pin` at the helper prompt when Safari has opened the Plex authentication
page. Return to Prexu, select the QA server if prompted, and confirm no other
server is selected. Enter `guest` at the helper prompt to launch/sign in the
isolated Linux counterpart. **Wait for `guest: PASS` before creating the lobby**.
The guest waits on the fixture detail page. If an invitation was sent before
that navigation completed, click `Resend invite to` on the Mac before `join`.

Use `axui dump Prexu 25` locally to identify controls where needed; do not attach
that raw dump. Matching is case-insensitive substring; use `--nth N` only after
checking the tree. Open the account menu (the `AXPopUpButton` labelled with the QA host username),
then Settings → Connections. Set `QA_HOST_LABEL` to that non-secret displayed
label; no account token belongs in this variable. Do not open the sidebar menu.
Configure the Mac through these commands:

```sh
ssh -n mac-vm 'open -a Prexu'
ssh -n mac-vm "axui click Prexu '$QA_HOST_LABEL'"
ssh -n mac-vm 'axui click Prexu "Settings"'
ssh -n mac-vm 'axui click Prexu "Connections"'
ssh -n mac-vm 'axui click Prexu "Use custom relay URL"'
ssh -n mac-vm 'axui type Prexu "Custom relay URL" "ws://127.0.0.1:18787/ws"'
ssh -n mac-vm 'axui click Prexu "Save"'
ssh -n mac-vm 'axui wait Prexu "Connected to relay" 30'
```

The MKV Pattern fixture requires a different playback path on macOS; use this
MP4 codec fixture for the lobby acceptance. Navigate to **Prexu QA MP4 H264 AC3**, rating key `16`, using app search. Open its detail
page, click **Watch Together**, select only the QA guest in the friend chooser,
and click **Start Session**. Set `QA_GUEST_LABEL` to its displayed checkbox label
from the live accessibility tree. The exact search/creator sequence is:

```sh
ssh -n mac-vm 'axui type Prexu "Search movies, shows, episodes" "Prexu QA MP4 H264 AC3"'
ssh -n mac-vm 'axui click Prexu "Prexu QA MP4 H264 AC3 Movie"'
ssh -n mac-vm 'axui wait Prexu "Watch Together" 30'
ssh -n mac-vm 'axui click Prexu "Watch Together"'
ssh -n mac-vm "axui click Prexu '$QA_GUEST_LABEL'"
ssh -n mac-vm 'axui click Prexu "Start Session"'
ssh -n mac-vm 'axui wait Prexu "Playback starts when everyone is ready." 30'
```

There is **no manual Ready button**. Decoder preparation reports Ready through
the production player hook. The Mac host must remain in the lobby, with its own
state Ready and the guest Invited, until the guest joins. Wait three seconds and
confirm the host still shows the lobby, not moving video. Enter `lobby` in the
helper: it checks those accessibility labels and saves `mac-lobby.png`.

Enter `join` in the helper to click **Join Session** through the Linux guest's
real native UI. When the guest finishes preparation, the production relay must
automatically transition both clients to playback. **Do not click Start now**
for this all-ready check. On the Mac, observe that the lobby disappears and the
synthetic pattern moves. Move the pointer over the player with `cliclick` to
reveal controls if needed. The `join` command immediately captures two Mac
frames three seconds apart because the fixture is only about 13 seconds long.
Record the two burned-in fixture clock readings and whether the pattern changed. The helper checks Linux time advance but deliberately leaves Mac visual
acceptance as `REQUIRES_REVIEW`: a Linux pass does not prove Mac playback.

### Evidence and restoration

Attach `mac-lobby.png`, `mac-playback.png`, `mac-playback-later.png`, `report.json`,
and a text observation containing Mac clock readings, visible motion, app SHA,
source revision, harness commit and engine (HTML5). Review screenshots for
credentials/server addresses before uploading. QA account labels in the roster
are expected; never attach personal library information.

The helper writes `mac-log-excerpt.txt` with allowlisted, normalized relay and
codec-decision messages (no URLs or raw JSON objects). For additional diagnostics,
extract only relevant playback/relay lines from
`~/Library/Logs/com.prexu.client/`. Keep the timestamp and module tag, but replace
all URLs and token values before attachment. Prefer an allowlist of fixed
messages (`Connected to relay`, `canDirectPlay` boolean, preparation/playback
transitions) over publishing complete log objects. VM audio stays muted; do not
claim audible output from this procedure.

Enter `finish` in the helper. It quits the Mac app, kills its isolated Linux
process groups, restores both accounts' prior watched flag and resume offset,
reads the values back into `report.json`, closes its SSH tunnel, stops its relay
and Vite, and deletes its Vite cache. A restoration row other than PASS blocks
acceptance. If interrupted or crashed, stop only run-owned clients first; use
`before.json` and the protected credentials to restore fixture `16`, then read
metadata back and record the actual before/after comparison. Never restore over
another client's active session. Do not discard `before.json` before comparison.

After evidence has been copied and attached, always reset the VM:

```sh
ssh -n mac-host mac-vm reset
ssh -n mac-host mac-vm status
ss -ltnp | grep -E ':1420|:18787'
```

Record reset and process cleanup results in the report. The final closure
requires reviewed Mac visual evidence, both restoration comparisons equal,
no run-owned processes left, the pushed harness commit with successful CI, and
its app revision. A draft procedure or `REQUIRES_REVIEW` report is not acceptance.

## Downloads queue acceptance

```sh
PREXU_JOURNEY_APP=<debug-app-built-from-the-tested-commit> \
PREXU_JOURNEY_DOWNLOAD_QUEUE=1 PREXU_JOURNEY_PROGRESS=1 \
PREXU_JOURNEY_REPORT=/tmp/download-queue.json \
PREXU_JOURNEY_SCREENSHOTS=/tmp/download-queue-shots \
node scripts/real-journeys/native.mjs
```

This uses Season 1 episodes 1 and 2 of **Prexu QA Seasons** (show key `17`).
It pauses each queued transfer, visits the second episode through the season's
real detail controls, reorders it first, sets concurrency to 2, and clicks its
Resume button followed by Resume all. Separate report rows identify those two
clicks. Completion requires both stored byte counts to equal their positive
file sizes and both native local paths to exist. The driver then deletes both
entries/files and restores concurrency to 1. Cleanup verifies the episodes'
watch flags and offsets are unchanged and removes the isolated profile/processes.

Do not use a pending global search to navigate between these episodes: episode
titles are not global search results, and the search debounce can navigate away
from Downloads after pause/reorder. Earlier reports grouped waiting for Resume
controls with transfer completion, so that timeout alone did not prove Resume
was clicked. Screenshots and reports must be read together. Record the tested
source revision separately; the runner's binary hash does not establish it.

## Shared playback controls

Set `PREXU_JOURNEY_SHARED_CONTROL=1` when running `lobby.mjs` to add real
native guest pause, seek and resume checks with host-side attributed toasts.
The journey also checks unavailable guest item controls and joins an already
playing host after 12 seconds, requiring matching positions, a catch-up label,
and no host pause during joining. It uses the same QA-only login, production
relay, screenshots, and fixture restoration as the lobby runner. The movie
fixture establishes shared transport behavior; episode navigation availability
is additionally covered by the Player regression tests.

For player chrome auto-hide (BAD-624), run `PREXU_JOURNEY_CONTROLS_AUTOHIDE=1`
with `PREXU_JOURNEY_SCREENSHOTS` set. The desktop plays Prexu QA Pattern in a
1900 px window and drives real X input with `xdotool`. A click opens the native
speed popup and Down/Enter picks 1.25×. Space/Up/Enter on the focused select
picks 1×. The popup is then reopened, and an `xmessage` client takes the pointer
and input focus. After each step the chrome must fade on the normal idle timer.
Seven numbered frames are captured. Without a window manager the GTK popup list
can stay mapped after focus moves; the check is on the player chrome.

For visual effects levels (BAD-683), run `PREXU_JOURNEY_EFFECTS=1` with
`PREXU_JOURNEY_SCREENSHOTS` set and `PREXU_JOURNEY_EFFECTS_SIZE` set to
`1920x1080` (default) or `1280x800`. A fresh profile reads the real Auto first
guess. Xvfb renders in software, so that guess is Reduced and the choppiness
monitor would never run; the driver therefore sets the guess to Full and scrolls
the Prexu QA Grid section while each frame takes about 70 ms. Auto must switch
to Reduced once, with one visible message, and show no second message. After a
real restart, the correction must still hold. The driver then captures home,
library and Prexu QA Seasons in manual Full and Reduced, checking the
`data-fx-*` root attributes and computed `backdrop-filter`. A final check
confirms that manual Full stays Full under the same forced choppiness.
`PREXU_JOURNEY_EFFECTS_LOG=<file>` exports the `ui:effects` and `system:hints`
log lines, with URLs replaced by `<url>` and token-bearing lines dropped. To run under
the BAD-674 low-end profile, wrap the runner with `systemd-run --user --scope -p
AllowedCPUs=0-3 -p CPUQuota=200% -p MemoryMax=3G -p MemorySwapMax=1G`. When the
shell has no user bus, export `XDG_RUNTIME_DIR=/run/user/$(id -u)` first.

For the app shell (BAD-662), run `PREXU_JOURNEY_SHELL=1` with
`PREXU_JOURNEY_SCREENSHOTS` set and `PREXU_JOURNEY_EFFECTS_SIZE` set to
`1920x1080` or `1280x800`. The driver (`shell-driver.js`) captures the sign-in
screen, signs in, picks Dark in Settings, and checks the 76 px rail with no top
bar, back/forward top-left and search top-right (no backdrop blur), the expanded
rail, the account menu and activity panel (each closed with a real Escape), the
Downloads empty state and an unknown item's error state in Full and Reduced. It
then presses real Tab keys from the top of the page, recording each focused
control's name and focus ring, presses Return on Playlists, opens the first
library (`shell-library`: the active rail entry must be in view, all 27 A–Z
letters on screen and the bar clear of the floating pills; an overflowing
rail list must show its "more below" chevron), and finally signs
out through the account menu and captures the sign-in screen in Full and
Reduced. Set `GTK_THEME=Adwaita:dark` to give WebKit a dark system preference:
signed-out screens follow the system theme, not the signed-in user's choice.
`PREXU_JOURNEY_EFFECTS_SIZE=800x600` is also accepted in shell mode for the
small-window pass.

For the Cinema Home and Library (BAD-663), run `PREXU_JOURNEY_SHELL=1
PREXU_JOURNEY_HOME=1` with `PREXU_JOURNEY_SCREENSHOTS` and
`PREXU_JOURNEY_EFFECTS_SIZE` (`1920x1080` or `1280x800`). The driver
(`home-driver.js`) signs in, picks Dark, and captures in Full and Reduced:
Home (hero, Continue Watching row) and Home scrolled to the poster rows, the
Movies library, a real mouse hover on the first library card (the lift is
recorded in px), the library at Settings › Poster Size Small and Large (the
column count must fall as the size grows; Medium is put back), Collections, Playlists and History. It also captures a
Continue card hovered and its More menu when the QA account has items on
deck. The report records hero geometry and cross-fade duration, Continue
card art size, poster path and text (BAD-717), library column count and card size, and any element inside
the scrolling page with a `backdrop-filter` (BAD-639). It changes nothing on
the server.

Add `PREXU_JOURNEY_HOME_FIT=1` for Home sizing only (BAD-839, driver
`home-fit-driver.js`). `PREXU_JOURNEY_EFFECTS_SIZE` also accepts `3840x2160`
and `3440x1440` here, and `GDK_SCALE=2` is passed to the app for the 200%
scaling case. The driver signs in, picks Dark and Full, shows slide 1, and
captures `fit-top` and `fit-end` (scrolled to the bottom). `effectsReport`
records the hero's share of the page height, the hero title, summary and Play
sizes, each poster row's position, poster size and visible card count,
`rowsFullyInView` and whether the page scrolls. To run it beside another
journey holding `:1420`, build the debug app with
`TAURI_CONFIG='{"build":{"devUrl":"http://localhost:1439"}}'` and set
`PREXU_JOURNEY_PORT=1439`. Read-only.

The home journey also captures every hero slide in Dark and then Light
(picked in Settings › Appearance), each with a `-bare` twin in which the
hero label and title are transparent, and records their glyph boxes and
colours under `heroText` (prexu-dy1a). Measure them on the real pixels with

```sh
node scripts/real-journeys/measure-hero-contrast.mjs REPORT.json SHOTS_DIR [--json OUT]
```

which compares each text colour with every pixel behind its glyph box and
exits 1 if any label (4.5:1) or title (3:1, large text) falls below WCAG AA.

For the Cinema details pages (BAD-664), run `PREXU_JOURNEY_SHELL=1
PREXU_JOURNEY_DETAILS=1` with `PREXU_JOURNEY_SCREENSHOTS` and
`PREXU_JOURNEY_EFFECTS_SIZE` (`1920x1080`, `1280x800` or `2560x1080`). The
driver (`details-driver.js`) captures movie, chapter-still movie, multi- and
single-season show, season, episode and actor pages in Full, Reduced and
scrolled. Then it covers the dialogs and states: the Fix Match dialog with a
real match search (never applied), both subtitle panel tabs (nothing is
downloaded), the rated item (DT-05), the cold-load skeleton, the error state
and Retry, Discover with the
relay down, and the restricted-item toast. For the restricted toast, parental
controls are set to G for the active user across one reload and are then put
back. For the full Discover page, set `PREXU_JOURNEY_ACTOR_RELAY_URL` to a
relay that has `TMDB_API_KEY`. The relay's CORS allows only the packaged
app's `tauri://localhost` origin, and the journey serves the frontend from
Vite on `http://localhost:1420`, so you need a local forwarding proxy that
adds CORS in front of the relay. The chapters check compares the page with
the stills the server actually serves. The QA server can lose a generated
still, and the page then shows the numbered tile.

`details-rated` uses the owner-approved spare movie "Prexu QA Rated (2026)"
(a copy of the MP4 H.264 AC3 fixture, ratingKey 6449 when it was added). If
it has no ratings yet, the driver matches it to *Night of the Living Dead*
(1968) through the app's own Fix Match dialog and waits for Plex to fetch the
ratings; later runs only read it. The driver finds the movie by its file
path, because after the match it carries the film's title. That is the journey's one write to the
server. Without that movie it falls back to the first rated QA item and is
NOT_RUN when there is none. `details-skeleton` holds the item request of one
not-yet-visited QA movie until the loading skeleton has been captured in
Full and Reduced (at most 30 s), then checks the page still loads.

For the split post-play screen (BAD-665), run `PREXU_JOURNEY_SHELL=1
PREXU_JOURNEY_POSTPLAY=1` with `PREXU_JOURNEY_SCREENSHOTS` and
`PREXU_JOURNEY_EFFECTS_SIZE` (`1920x1080`, `1280x800`, `2560x1080` or
`3440x1440`). The driver (`postplay-driver.js`) signs in, picks Dark, plays
"Prexu QA Seasons" S01E01 from its detail page (building the automatic episode
queue), seeks to 94 % and waits for "Playing next". It unticks AUTO PLAY ON
with a real click so nothing starts during the captures, waits for the season
rows and related posters, and captures post-play in Full, Reduced, and Full
with `data-theme="light"` set on `<html>` (post-play must stay dark). The
report records the grid columns, the side panel's `backdrop-filter` (must be
`none`, BAD-639), season rows and the highlighted next episode, related tiles,
and the pill's `backdrop-filter` in Full and Reduced. AUTO PLAY ON is ticked
again and post-play is left with Stop. Playback updates the QA account's watch
state for S01E01, as any play does.

For the skip/next stack over the seek bar (BAD-838), add
`PREXU_JOURNEY_SKIPSTACK=1` to the post-play variables (same sizes; driver
`skipstack-driver.js`). It plays "Prexu QA Markers" S01E01 (240 s; no QA
episode has a Plex credits marker and "Prexu QA Seasons" episodes are shorter
than the 90 s synthetic credits window), seeks 45 s before the end and waits
for the skip stack. With the controls woken by real pointer motion,
every stack rect must end above the seek block's time labels ("Ends …" and the
remaining time); after the normal auto-hide the stack must be back at 100 px.
It repeats the shown check with the "Ends" label forced to wrap onto extra
lines and in fullscreen, then stops playback before auto-advance. Rects go to
the effects report.

For the player's feature-inventory pass (BAD-649 items PC, PM, PK and MP), run
`PREXU_JOURNEY_SHELL=1 PREXU_JOURNEY_PLAYERCHROME=1
PREXU_JOURNEY_PLAYER_INVENTORY=1` with the same screenshot and size variables
(driver `player-inventory-driver.js`). On "Prexu QA Seasons" S01E02 it uses
every bar control with real clicks: seek, play/pause, ±10 s, ±30 s, mute,
the volume slider on hover, speed through the native select, fullscreen,
previous and next episode, the subtitle panel tabs, audio, enhancements, queue,
More, minimize (mini chrome, its pause and +10 s, Restore) and pop-out. It also
presses every shortcut as a real key. The report holds one fact per inventory id
under `effectsReport.items`. Chapter navigation needs a QA movie with two or
more chapters, and the skip pill needs a QA Seasons episode with an intro or
credits marker. Without them those facts fail with the reason. Xvfb has no
window manager, so xdotool cannot reach a fullscreen window: the driver leaves
fullscreen with a DOM click, and "Esc exits fullscreen" goes under
`notVerified`.

For Settings, search, Downloads and Requests (BAD-666), run
`PREXU_JOURNEY_SHELL=1 PREXU_JOURNEY_SCREENS=1` with the same screenshot and
size variables (driver `screens-driver.js`). Journey `screens-settings-controls`
drives the Settings controls through real input. It checks the category nav,
which is the side list or the narrow-window select (`settings-narrow-nav`, at
`800x600`). It runs a settings search for "subtitle" and clears it with Escape.
It toggles Show Skip Intro until the row reads "Saved" and then puts it back.
It opens the subtitle colour picker and cancels it. It also edits the custom
relay URL and leaves the page, which must raise "Discard unsaved changes?";
the run picks Keep editing and then Cancel. Journey `screens-parental` (ST-40)
needs the QA account's managed Home user "QA Kid" (BAD-731). It opens Edit,
enables restrictions, picks a rating with the keyboard, cancels, picks again
and saves, then disables restrictions and saves again, so the user ends on
"No restrictions". The restrictions live in the app's own profile on this
device; nothing is written to plex.tv. Without a relay it only opens the
request form. For the request form end to end (RQ-02, BAD-721), also set
`PREXU_JOURNEY_ACTOR_RELAY_URL` to a loopback relay that has `TMDB_API_KEY`,
reached through `relay-cors-proxy.mjs` (it adds CORS for loopback origins and
passes `/ws` through):

```sh
TMDB_API_KEY="$PREXU_QA_TMDB_API_KEY" RUST_LOG=warn \
  /path/to/prexu-relay --host 127.0.0.1 --port 18790 --public-url ws://127.0.0.1:18790/ws &
node scripts/real-journeys/relay-cors-proxy.mjs 18791 18790 &
PREXU_JOURNEY_ACTOR_RELAY_URL=ws://127.0.0.1:18791/ws ...
```

The driver points the app at that relay, connects Watch Together, searches TMDb
for "Fight Club", picks the result, confirms, submits, and requires
"Request Submitted!" and the request in the Requests list, capturing
`requests-{results,confirm,submitted,listed}` in Full and Reduced (journey
`screens-request-submit`). Only the TMDb search goes past loopback. Never pass
the key to the runner itself, only to the relay process.

Add `PREXU_JOURNEY_HOME_INVENTORY=1` for the feature-inventory pass of those
screens (`home-inventory-driver.js`, BAD-649 items CD, HM, LB, CO, PL, HI,
ST-23/25). It uses real X input (clicks, right-clicks, arrow keys, typing)
and records `{ ok, detail }` per inventory id under `effectsReport.inventory`,
with one screenshot per state (`shell-<size>-inv-*.png`, and
`inv-diag-<id>.png` for a failed item). It needs the QA fixtures from BAD-710
(sections "Prexu QA Continue" and "Prexu QA Continue Shows", items on deck)
and the collection "Prexu QA Continue Pair" (5156) in section 6. Unlike the
read-only pass it writes to the QA server: it creates, reorders, renames and
deletes a playlist "Prexu QA BAD663 Temp", marks one Recently Added movie
watched and back, and plays the Continue items for a few seconds (Play All
and Shuffle), which moves their resume points. Put the resume points back
afterwards (`/:/timeline` with `state=stopped` for 4952 at 120000, 4953 at
330000 and 4957 at 200000). The Settings changes stay in the run's
throwaway profile. Parental filtering, the restricted-item lock and the
per-section error card are not exercised: the QA server has no managed user
and no way to fail one dashboard request.

Add `PREXU_JOURNEY_SHELL_EXTRA=1` for the shell rows the main pass does not
reach (BAD-699, driver `shell-extra-driver.js`). The runner holds the first
sign-in PIN, so nobody signs in: the driver clicks Copy sign-in link (the
runner compares the X clipboard with the held URL and reports only whether it
matched) and then Cancel, and checks that no token is stored. The second
attempt signs in. A real right-click (X button 3) on a rail library entry must
open the section menu on screen; Escape closes it. The selected server address
is then switched to the runner's throttled proxy in front of the QA server, a
real click starts a QA Seasons episode download, and the rail Downloads badge
must show 1. The runner then closes the proxy mid-download: the offline banner
must appear without any other action, and the driver records how long it took,
the route, and the recovery when discovery re-resolves the server's real
address. Set `PREXU_JOURNEY_EXPECT_UPDATE=1` with a binary built at an older
version (`TAURI_CONFIG='{"version":"0.8.2",...}'`) to also require the rail
update badge from the real release feed. The QA episode's watch state must be
unchanged at the end.

For floating-pill readability and search activation (BAD-706), add
`PREXU_JOURNEY_SHELL_SEARCH=1` to `PREXU_JOURNEY_SHELL=1` (driver
`shell-search-driver.js`; sizes 800x600, 1280x800 or 1920x1080). After the
real PIN sign-in and Dark theme, the driver replaces the Home hero's image
with a generated near-white image (a bright window) and then a near-black one,
and captures the idle pills and the field after a real click on the rail's
Search entry, in Full and Reduced. Every activation must focus the field and
set the active state on the field, the rail entry and the page dim; a real
Escape must return focus to the rail entry. Then, with real keys: Shift+Tab
from Watch Together into the field and Escape back, Ctrl+K from a hero control
and Escape back, typing `qa` straight after a rail click, a second rail click
that keeps focus and text, and Escape after typing. Measure the screenshots
with
`node scripts/real-journeys/measure-shell-contrast.mjs REPORT.json SHOTS_DIR`:
text and placeholder need 4.5:1, enabled icons and pill edges 3:1 (disabled
Back/Forward are listed separately). Add `PREXU_JOURNEY_SHELL_SEARCH_BASELINE=1`
to record an older build without failing its checks. The last stage
(`shell-search-results`, BAD-726) types `qa` on Home with real keys (the
suggestions list must open and the page must stay on Home), presses Return
(the results page must open with the list closed), then types ` sea` and
Down there (the page must follow the query, the list must stay closed) and
presses Escape; it captures `home-suggestions`, `results` and `results-typed`.

For the rail Activity ring (BAD-722), add `PREXU_JOURNEY_SHELL_ACTIVITY=1` to
`PREXU_JOURNEY_SHELL=1` (driver `activity-ring-driver.js`). After the real PIN
sign-in the driver clears leftover butler tasks on the QA server and keeps the
`DeepMediaAnalysis` butler task running (a "Butler tasks" activity), then
checks the ring with the panel closed, with the pointer resting on the
Activity button (BAD-727), opened by a real click, closed by a
second real click, opened again and closed with a real Escape, after an X
unmap/map of the window (what the pop-out tile-break does), and with Reduced
effects. Each check is 40 readings 50 ms apart (one ring element and one
animation the whole time, a rising clock, the computed angle within 15° of
the clock; Reduced: `fx-pulse` with changing opacity) plus four ring crops
taken straight from the X screen with no paint nudge, which must differ. The
QA library is small, so the task really ends and restarts about every 10 s;
each check retries up to four windows, which the old fault (a remount every
~150 ms) fails every time. The butler task is stopped at the end and the ring
must disappear. Minimise/restore needs a window manager, so it is not covered
under Xvfb.

`PREXU_JOURNEY_PORT` (default 1420) moves the runner's Vite server. The debug
binary must load the same port, so build it with
`TAURI_CONFIG='{"build":{"devUrl":"http://localhost:<port>"}}' cargo build`.
Use this when another journey run already holds 1420 on the shared machine.

For the search debounce regression, run `PREXU_JOURNEY_SEARCH_SELECTION=1`
with `PREXU_JOURNEY_SCREENSHOTS` set to an evidence directory. The real desktop
signs into the QA server, searches for Prexu QA Seasons, changes the query while
the service suggestion remains visible, and clicks it before 300 ms elapses.
It checks `/item/17` after 500 ms and captures `search-detail.png`. No playback
or fixture mutation is performed. Build the selected native executable from the
revision being verified; the report's binary hash alone does not establish it.

## Downloads design gate (2026-11-25)

The full runner also requires four sequential desktop Downloads slices:

```sh
PREXU_JOURNEY_APP=/path/to/built/debug/prexu \
PREXU_JOURNEY_SCREENSHOTS=/path/to/evidence/screenshots \
PREXU_JOURNEY_REPORT=/path/to/evidence/full.json \
PREXU_JOURNEY_PROGRESS=1 node scripts/real-journeys/full.mjs
```

Build the native binary from the checkout being tested. Port 1420 and the QA
accounts must be idle; do not reuse another run's server or test session. The
runner clears slice-selection overrides, gives each slice its own screenshot
directory, and rejects missing, duplicate, or non-PASS required rows.

- `PREXU_JOURNEY_DOWNLOAD_QUEUE=1`: real QA season downloads, individual/all
  pause/resume, queue reorder, a **process restart** preserving paused order and
  byte counts (at least one partial file must be nonempty), completion, TV
  show/season grouping and collapse/expand, delete-confirmation cancellation,
  artwork eviction (`download-artwork-evicted`: deleting one of the two
  episodes removes its entry from the on-disk `download-artwork.json` and keeps
  the other; the report's `artworkListings` holds key and data-URL length per
  entry, never the image data), file deletion, and concurrency Settings values
  2, 3 and 1.
  Add `PREXU_JOURNEY_DOWNLOAD_SCREENS=1` with `PREXU_JOURNEY_EFFECTS_SIZE`
  (`1920x1080` or `1280x800`) to run the same journey at that size and capture
  `dl-<size>-<state>-{full,reduced}.png` for the empty page, paused queue, live
  download, completed grouped list, delete dialog, a real failed download (the
  run-owned proxy answers media parts with HTTP 500) and its Retry; this adds the
  `download-screens-*`, `download-failed` and `download-retry` rows. The proxy
  throttles to 60 ms per 64 KiB so progress is visible. The debug binary's dev
  URL must match `PREXU_JOURNEY_PORT` (`dev-url-port` row); build with
  `TAURI_CONFIG='{"build":{"devUrl":"http://localhost:<port>"}}'` to use a port
  other than 1420.
- `PREXU_JOURNEY_DOWNLOAD_STORAGE=1`: storage summary and bulk-season warning
  cancellation. Uses the existing debug-only 1-byte free-space override; this
  exercises the warning path, not a physically full disk.
- `PREXU_JOURNEY_DOWNLOAD_MOVE=1`: real native folder picker, move confirmation,
  verified destination, Open folder dispatch, playback from the moved file, and
  removal of the isolated profile including both download locations.
- `PREXU_JOURNEY_DOWNLOAD_CLEANUP=1`: real QA HEVC8 download, Movies grouping,
  Settings default off, watched playback, current-session retention, enabled
  deletion after process relaunch, and disabled retention after another relaunch.
  The prior watched flag and resume offset are restored and checked.

For a focused diagnosis, set exactly one flag above and run `native.mjs` with
the same app, screenshot, report and protected credential variables. A focused
pass does not replace the full gate. Offline playback and the missing-local-file
error remain required in the existing native slice. The 24-hour cleanup branch
is covered by the eligibility unit tests; this gate exercises the next-launch
branch without changing the clock or seeding download records.

Attach the aggregate JSON and screenshots to the task. Never attach a profile,
raw account responses or token-bearing app logs.


## Watch Together design gate (2026-11-25)

`full.mjs` also requires seven sequential two-client slices: lobby participant
states and stopped preparation, all-ready auto-start, Start now/no-show,
resend/cancel/removal; pending and pasted-link joins; cold OS link through real
sign-in; guest transport/toasts and late join; drift and host/guest reconnect
grace; guest expiry after the real two-minute grace; and actual episode EOF through a fresh lobby and readiness check.
Both protected QA identities are required. The runners refuse other servers,
reject invalid relay credentials before signing in, and restore fixture state.
Their private Xvfb displays and D-Bus/profile lifetimes are owned by the runners;
do not start another Vite or desktop session on port 1420 alongside them.

The focused episode command is `node scripts/real-journeys/episodes.mjs` with
the same app, relay, screenshot and report variables as `lobby.mjs`. It snapshots
all nine episodes of Prexu QA Seasons (show 17) for both accounts, observes native
EOF and relay media identity for 27 → 28 → 29, and checks paused-near-EOF,
all-ready transitions, Stop, and Start now with an invited guest. It stops at the
test boundary and reads back every restored watched flag and offset. A route
alone is not media identity: the player can change episodes without changing it.

Supply `PREXU_JOURNEY_SCREENSHOTS` for two-client evidence. Attach the aggregate
report and reviewed screenshots to the task, including binary/source provenance
and process cleanup. The separate Mac lobby procedure above remains required
acceptance; Linux success does not substitute for it.

The guest-expiry slice keeps the short QA movie playing by using its real
Rewind 30 seconds control before EOF. It waits the actual relay grace period
and requires the absent guest to leave the host roster while the host plays.


The full runner permits one fresh attempt only for a clean pre-scenario native
client startup failure or an explicit Plex PIN-link HTTP 5xx before login. The
first report and its sanitized diagnostics remain in `startupRetries`; screenshots
are separated into `attempt-1` and `attempt-2`. A retry is visible in progress
output and must be disclosed with acceptance evidence. Cold-link sign-in is itself
a scenario and is never retried. Scenario, relay-auth, missing-report, and cleanup
failures are never retried; a second startup failure fails the gate normally.

For the mixed-session leak run (BAD-698), `PREXU_JOURNEY_MIXED_SESSION=1` with
`PREXU_JOURNEY_MIXED_SECONDS` loops home, libraries, detail, a short QA Pattern
play/stop, settings and idle without page reloads, writes the app's root pid to
`PREXU_JOURNEY_PIDFILE` after sign-in and appends in-page counters to
`PREXU_JOURNEY_STATS`. Use `scripts/perf/mixed-session.sh`; see `scripts/perf/README.md`.
`PREXU_JOURNEY_MIXED_DETAILS=<n>` (BAD-729, default 0) also opens the first `n`
library items' detail pages every cycle; the WebKitCache measurement used 20.

For offline watched sync, search failure states and Settings save failures
(BAD-732), run `PREXU_JOURNEY_OFFLINE_SYNC=1` with `PREXU_JOURNEY_SCREENSHOTS`.
The fixture is QA Pattern; the runner unscrobbles it first when it is watched
and puts its watched flag back in cleanup (`service-state-restored`). After sign-in
the profile's server address becomes the run-owned proxy with a client identifier
discovery cannot match, so the app cannot switch to the direct route on its own.
That alone is not enough: with only the proxy closed, the server still saw a
Prexu session playing the download, from this host. So the app is also started
with `http(s)_proxy` set to a run-owned forward proxy (`network-gate.mjs`;
loopback exempt) that the cut closes too, and it reaches nothing off-host until
the restore. The report's `networkGate` counts connections passed and refused
during the cut, by kind (plex.tv, plex.direct, address, other; never the host).
The journey downloads QA Pattern and captures a no-match search. It then cuts the
route by closing the proxy and the gate and plays the download to EOF. It checks the pending
watched sync is queued and the server still reports unwatched, then captures the
search error. It reopens the proxy on the same port and the gate, presses Retry, and waits 45 s
to see whether the watched state reaches the server while the session keeps
running (`syncedWhileRunning` in the report; recorded, not enforced). Settings
"Not saved", Retry and Revert come from a real WebKit localStorage quota
exhaustion with run-owned filler keys, which are removed afterwards. The quality
preference ends where it started. After an app restart the server must report
QA Pattern watched. A failed preference *read* cannot be produced for real in
WebKit's localStorage; `e2e/settings-page.spec.ts` remains its only evidence.
The report's `proxyLog` lists times and digit-masked pathnames (never queries)
of the app's timeline, status and metadata requests through the proxy, with the
cut, restore, play and EOF marks, for diagnosing a session the server sees.
When `service-state-restored` fails, `restoreCheck` says what the server still
reported (offset and watched flag only) or which request failed.

With `PREXU_JOURNEY_DOWNLOAD_SCREENS=1`, the queue journey also downloads QA
Pattern after Retry and captures the Movies section (`dl-<size>-movie-*`) before
deleting it.

## Native double-click fullscreen (PK-02)

Use the focused player-inventory mode for repeated fullscreen-entry checks:

```sh
PREXU_JOURNEY_APP=/path/to/built/prexu \
PREXU_JOURNEY_SHELL=1 PREXU_JOURNEY_PLAYERCHROME=1 \
PREXU_JOURNEY_PLAYER_INVENTORY=1 PREXU_JOURNEY_FULLSCREEN_ONLY=1 \
PREXU_JOURNEY_EFFECTS_SIZE=1280x800 \
PREXU_JOURNEY_SCREENSHOTS=/path/to/evidence/run-1-shots \
PREXU_JOURNEY_REPORT=/path/to/evidence/run-1.json \
node scripts/real-journeys/native.mjs
```

Run sequentially with a new report/screenshot directory for each invocation.
Each invocation signs in to the QA server in a fresh Tauri process and plays
Prexu QA Seasons S01E02. It checks pointer wake, single-click pause and
fullscreen entry; it does not run the full player inventory. A failed PK-02
fact fails the focused run.

The fullscreen fact records native window state, the Exit fullscreen button,
DOM fullscreen, window/screen dimensions, pointer event counts/timestamps and
native fullscreen events. It requires fullscreen to be off before the gesture,
click details 1 then 2 followed by `dblclick`, and settled native/UI fullscreen
state afterwards. Native fullscreen does not require `document.fullscreenElement`.

The old setup clicked the same point twice in quick succession to pause and
resume. The platform could count those as a double-click, entering fullscreen
before the measured gesture. That gesture then exited fullscreen. Conversely,
the old assertion could see the already-present Exit fullscreen button and
pass before the second click was handled. The current check performs only the
single pause click, separates it from the measured gesture, and waits for the
complete event sequence. A snapshot of the final state alone cannot distinguish
those harness errors from a product failure.

## Indexed scrub previews

`PREXU_JOURNEY_SHELL=1 PREXU_JOURNEY_PLAYERCHROME=1 PREXU_JOURNEY_SCRUB=1`
selects the scrub-preview driver. With `PREXU_JOURNEY_SCREENSHOTS` set, it
captures QA Pattern (rating key 2) at 25% and 75% and QA HEVC8 (12) without
an index. Generate the Pattern fixture's BIF on the QA server before running;
the driver deliberately fails if either fixture has the wrong index state.
It checks no index requests before hover, selected-part millisecond offsets,
loaded images, and time-only fallback. Reports never include authenticated URLs.

The actor journey also opens David Hasselhoff's **Knight Rider (2008)** through
Known For and Filmography, checks Plex's exact show details and year, and opens
the prefilled request confirmation. With no relay, submission must be disabled
with an explanation. It closes the form without submitting any request.
Set `PREXU_JOURNEY_ACTOR_DETAILS_ONLY=1` with `PREXU_JOURNEY_ACTOR=1`
to end after actor/details/request checks, excluding the separate Watch Together
journey. Reports explicitly name this narrower scope.
