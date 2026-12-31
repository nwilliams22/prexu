# Changelog

All notable changes to Prexu are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Native player by default on macOS

- **Auto** now uses the native player on macOS, as on Windows and Linux, so MKV
  files play directly instead of being converted by the server. HTML5 is still
  the fallback and can be chosen in Settings → Playback. Pop-out is not
  available with the native player on macOS.
- Fixed AV1 videos playing sound with no picture in the native macOS player.

### Steadier native playback on unreliable connections

- When the connection to the server goes silent, the native player reconnects
  after 15 seconds instead of 60, normally before its buffer runs out.
- If the buffer does run out, the buffering spinner now appears. Before, the
  picture just froze.
- On Windows, all of this now applies too: its newer mpv used a different network
  library that never gave up on a silent connection.
- Playback keeps retrying for one to three minutes when the server restarts. If
  the server stays unreachable, an error with **Retry** appears and playback
  resumes from the same spot. Before, the episode counted as finished after
  about 11 seconds and the next one could autoplay.

### First playback on a new Windows PC

- Playing over HTTPS no longer fails on a freshly installed Windows that has not
  downloaded the server's root certificate yet.

### Autoplay continues into the next season

- When playback reaches the last episode of a season, the next season is added
  to Up Next and autoplay carries on. Before, this only worked if you had
  started playing on the last episode itself.
- The page between episodes shows one autoplay progress bar, next to the
  countdown, instead of a second one along the bottom edge.

### Watchlist

- New **Watchlist** page in the sidebar with the movies and shows on your Plex
  account's watchlist. It marks what your server has, and can filter and sort.
- Add or remove titles from details pages, the bookmark on a poster, or the
  right-click menu, including titles that are not on your server. On a season
  or episode this acts on its show.

### Edit metadata and artwork

- Server admins can edit a movie, show, season or episode from the pencil on a
  poster, **Edit** on its details page, or the right-click menu: general
  fields, tags, labels, poster, background, logo, square art and Plex's
  per-item settings. Images can be picked from Plex's list, uploaded, or added
  by address. Edited fields are locked so a metadata refresh keeps them.

### Details pages open at the top

- Opening an item from a scrolled Home or library no longer starts its details
  page part-way down. Going Back to a details page returns to where it was.

### One watched button on details pages

- Movie and episode details now have a single button that reads **Mark as
  Watched** or **Mark as Unwatched**, instead of showing both. It flips as soon
  as Plex accepts the change, and the page no longer blanks for a moment.

### Collapsed sidebar labels no longer stick

- The label shown when hovering a collapsed sidebar icon now disappears as soon
  as the pointer is off the icon, including in the gaps between icons, and when
  Prexu loses focus.

### Linux: a half-screen snap is not saved as maximized

- A window that GTK reports as maximized while it is also snapped to a half
  or quarter of the screen is now recorded as tiled. Closing Prexu from such
  a snap (with or without a player fullscreen round trip) saves it as not
  maximized, so the next launch does not fill the monitor. A real maximize
  still restores maximized (BAD-755).
- Closing Prexu from a snap (half or quarter tile, KDE quick tile), directly or
  while/after the player is fullscreen, now saves the tile's size instead of
  the size the window had before it was snapped. The next launch reopens as a
  normal window of that size; a Wayland compositor chooses where it goes, and
  no client can ask KWin to re-tile it (BAD-755).

### Linux: main-process memory no longer climbs over a long session

- The Linux app caps glibc malloc at 4 arenas at startup. Previously each busy
  player/renderer thread got its own arena that kept freed memory, so the main
  process grew from ~250 MB to ~1.6 GB over a 4 h session with a flat live
  heap. `MALLOC_ARENA_MAX` still overrides the cap. Measurements:
  `docs/performance.md` (BAD-829).

### Watch Together: server-suggested relay

- A Plex server owner can advertise a Watch Together relay with a collection
  named `Prexu` whose summary holds the `wss://…/ws` address. Friends of that
  library get it automatically, with a short notice, once the relay confirms
  it serves that server (`GET /server-auth`).
- A suggested relay receives only that server's own access token, never the
  plex.tv account token. The relay can admit a server's users by that token
  (`--plex-server-id` plus the operator's token as the `owner_plex_token`
  credential).
- Relay settings are now per Plex server. Settings → Connections shows where
  the relay came from and offers Remove, Use suggested relay, and a custom
  URL. A removed suggestion stays removed until the server advertises a
  different address. See `docs/watch-together-relay-suggestion.md`.
- Relay deploy: `relay-server/deploy/bd-server/server-token.sh` turns
  server-token mode on (token read with hidden input or from a root-only file,
  installed as a systemd credential, never printed), reports it with
  `--check` and turns it off with `--rollback`. `health-check.sh` reports
  server-token mode as on or off and checks `/server-auth`. The owner runbook
  is in `docs/watch-together-relay-suggestion.md`.

### Fix Match

- Each result shows its poster (from Plex's own match response, with a fixed
  placeholder when there is none or it fails to load) and its first three cast
  members, looked up on Plex's metadata provider by the candidate's own
  `plex://` guid. Cast fills in after the list renders, is cached per guid, and
  is left out when unavailable. No relay or TMDb calls are made.
- Results whose title exactly matches the search are listed first; Plex's own
  order is kept within each group (Plex itself placed "Sharknado" between two
  "Dark Skies" films).

### Relay

- A `PREXU_RELAY_OWNER_PLEX_UUID` (or `--owner-plex-uuid`) that is set but
  empty or blank now stops the relay at startup with an error, instead of
  being treated as unset and starting open to every Plex account.
- Friends-only access: with `--owner-plex-uuid` (`PREXU_RELAY_OWNER_PLEX_UUID`)
  the relay admits only the operator, the operator's accepted Plex friends and
  Plex Home members, on `/ws` and every `/tmdb/*` route including
  `/tmdb/status`. Friendship is read with the connecting user's own token, so
  the relay never holds the operator's. Every refusal is the same
  `You're not authorized` (401 / `auth_error`); logs record only a reason
  category. Lookups are cached for five minutes and open sockets are re-checked
  every minute. Hosts may invite only their own Plex friends, checked on the
  relay. The bd-server drop-in requires the owner setting; `install.sh` keeps
  the TMDb key and owner on upgrade. Operator guide: `relay-server/README.md`.
- The app shows the relay's `You're not authorized` as sent and stops
  reconnecting to a relay that refused the account; the TMDb status probe now
  sends the Plex token.
- Deploy bundle for bd-server behind Tailscale Funnel
  (`relay-server/deploy/bd-server/`): a systemd drop-in that keeps the
  hardened unit and binds `127.0.0.1:9847` with
  `--public-url wss://bd-server.tail9ac04f.ts.net:10000/ws`, an install
  script (sha256-checked binary, TMDb key as a root-only credential) and a
  health check covering the local endpoints, the public Funnel URL, the
  WebSocket upgrade and the negotiated TLS group.
- The relay is deployed on bd-server behind Tailscale Funnel at
  `wss://bd-server.tail9ac04f.ts.net:10000/ws`. Real-journey harness: `lobby.mjs`
  accepts `PREXU_JOURNEY_RELAY_URL` for a deployed relay, `relay-cors-proxy.mjs`
  can front an `https://` upstream, and `PREXU_JOURNEY_PASS_ENV` passes named
  variables to the app processes.
- `/ws` rejects a browser `Origin` that is not a Prexu webview origin (HTTP
  403); CORS uses the same list, which now includes `http://tauri.localhost`
  (the Tauri v2 Windows default) and the `tauri dev` origin. `/health` returns
  `OK` only, without session or connection counts. Plex usernames and media
  titles moved from `info` to `debug` logs. TLS 1.2 stays enabled until the
  client webviews are measured.
- Dependency gate: the `relay-supply-chain` job in `security-scan.yml` runs
  `cargo audit --deny warnings` and `cargo deny check` (policy in
  `relay-server/deny.toml`, which also bans `ring`). Updating the lockfile
  fixed six RustSec advisories (h2, serde_json x3, url, webpki-roots), and the
  unmaintained `rustls-pemfile` was replaced by `rustls-pki-types` PEM parsing.

- Hardened systemd unit: `prexu-relay.service` runs as a `DynamicUser`
  (not `plex`) on loopback with sandboxing, no capabilities and a syscall
  filter (`systemd-analyze security` 9.0 UNSAFE -> 1.2 OK). The TMDb key is
  loaded with `LoadCredential=` and read from
  `$CREDENTIALS_DIRECTORY/tmdb_api_key`, falling back to `TMDB_API_KEY`; an
  unusable credential file stops startup.
- Per-client limits: each client may hold 8 open `/ws` connections, make 30
  `/ws` connection attempts and 30 TMDb requests per minute (HTTP 429 beyond
  that). Behind a loopback proxy or tunnel such as Tailscale Funnel, the client
  is the last `X-Forwarded-For` entry; that header is ignored from any other
  peer. A loopback listener no longer applies the TCP per-address cap, which
  had put every tunnelled client in one bucket.
- The relay refuses to start without TLS on a non-loopback address, including
  the `0.0.0.0` default, because Plex tokens would cross the network
  unencrypted. Use `--tls-cert`/`--tls-key`, bind to `127.0.0.1`, or pass the
  new `--insecure-behind-proxy` flag when a reverse proxy or tunnel terminates
  TLS. The sample systemd unit now binds to `127.0.0.1`.
- The relay closes stalled clients instead of holding them open indefinitely.
  A TLS handshake or HTTP request head that is not complete within 10 s ends
  the connection, as does an idle connection that never sends a request. At
  most 1024 connections, and 32 from one address, may be waiting for
  authentication at once; extra connections are closed on accept. The
  per-address cap is off with `--insecure-behind-proxy`, where every client
  shares the proxy's address.

### App updates

- One shared update state drives the splash, the sidebar notice and the mobile
  bottom-bar badge. Installing an update from the sidebar now brings back the
  full-screen "Installing update..." view with its progress, and the app checks
  for updates once per launch and once per 15 minutes instead of once for each
  of those places.
- A failed update download or signature check no longer leaves the app stuck
  on "Installing"; the failure is logged under `updater`.

### Watch Together

- The invite picker lists your accepted Plex friends (from
  `community.plex.tv`) and your Plex Home members — the same people the relay
  lets you invite. It no longer calls plex.tv `/api/v2/friends`, which now
  answers 410 Gone and left the list holding only people you share a library
  with. Shared-library users who are not friends are no longer listed, because
  the relay refuses invites to them.

### File info

- **File Info** for movies and episodes, from the right-click menu and a button
  on the details page. It lists every version and part with the full file path
  (selectable, with a Copy button), file name, size, container, duration and
  the video, audio and subtitle streams, next to the Plex match (title, year,
  Plex guid and external ids), so a wrong match shows beside its file name.
  Path visibility follows what Plex returns to the signed-in account.
- The right-click entry that opened the details page is now **Open Details**
  instead of "Get Info", which never showed file information.

### Look and navigation

- Home hero: the wash behind the text column is stronger, so the small
  "Recommended for You" / "Continue Watching" label is readable over any art
  in the light theme (it measured 3.4:1 over the QA art; now at least
  4.8:1, AA is 4.5:1). Titles stay well above AA in both themes.
- The top bar and sidebar are replaced by a 76 px icon rail on the left
  (A · Cinema). Every place you could go before is still there: Home, Search,
  Playlists, Downloads (with the active count), Requests (with the unread
  count that used to be on the bell), each library (with a dot for new
  content and the same right-click menu), Activity, Settings, and your avatar
  with the server's health dot. Hover or keyboard focus shows each name;
  the expand button (or Settings › Appearance › Sidebar default) shows the
  names beside the icons. New profiles start on the icon rail.
- Back/Forward float top-left and Search and a Watch Together button float
  top-right, over the artwork. Watch Together shows a count only when invites
  are waiting and opens the invite list and the paste-a-link box. The account
  menu now names the server and its connection state.
- The floating Back/Forward, Search and Watch Together buttons stay readable
  over any artwork, including a bright window or a white sky in the Home
  banner: they now have a near-solid dark surface and a visible edge instead
  of a see-through one, in both Full and Reduced effects.
- Search now looks active whenever it has focus. The field widens and gets an
  accent edge and glow, the page behind it dims, and the rail's Search icon
  lights up. Clicking the rail icon, pressing Ctrl+K (Cmd+K on a Mac),
  clicking the field or tabbing to it all do this, and you can type at once.
  Escape leaves search and puts focus back where it was; whatever you typed
  is still there next time.
- Search no longer shows the suggestions list on top of the results page,
  which listed the same items twice. On the results page, typing just updates
  the results. Anywhere else, typing shows the quick suggestions and you stay
  where you are; press Enter or choose "Search all" to open the results page.
- The sign-in and server screens, and every empty and error message, use the
  new look: an icon tile, a clear title, and gradient or outlined buttons.
- Home's Continue Watching shows the show's poster for an episode and the
  movie's poster for a movie again, in portrait cards the same size as the
  other Home rows (Settings › Poster Size applies). The Cinema redesign had
  switched it to wide cards with the episode still or the movie backdrop.
  Below the poster: the title, the season/episode and episode title (or the
  year for a movie) and the time left, with the progress bar on the poster.
  An episode whose show has no poster uses the season poster, then the
  episode still.
- Home's "Recently Added in TV Shows" no longer shrinks to a handful of
  shows after a whole series is added. The row was built from the 30 newest
  episodes, so a few bulk-added series could fill it on their own (one
  library showed only five shows). It now uses the server's own grouped
  Recently Added list, where a bulk-added show counts once, so the row shows
  up to about 30 shows, newest first, one card each. A show added whole
  opens to all of its seasons. A row saved by an older version is discarded
  instead of shown.

- The Activity ring at the foot of the rail keeps turning for as long as a
  server task runs. During a long task, such as loudness analysis or a
  scheduled maintenance task, it used to restart several times a second and
  looked stuck in one spot, and Home kept reloading its rows back to back
  while the task ran. A second click on the Activity button now closes its
  panel instead of reopening it.
- The Activity ring and the loading spinners keep turning with GPU
  rendering on Linux. The ring stopped as soon as the pointer rested on the
  Activity button, or left it with the Activity panel open, and only started
  again when a new task began. The spin animation now turns an angle instead
  of a transform, which WebKitGTK could reduce to "no rotation" after a hover
  change.
- With animations off, the Activity ring and the loading spinners on the
  sign-in, server and collection pages pulse gently instead of spinning, as
  the other loading spinners already did.

### Season pages

- Season pages show the full cast with photos and character names. They used
  to show only about three people, as initials, because Plex trims the
  episode list a season page loads to a few bare names per episode. The page
  now starts from the show's cast at once, with the season's people first,
  and for shows with several seasons refines it to exactly that season's
  people from one extra request per 50 episodes, so anthology seasons still
  list their own cast. Initials appear only for people with no photo.
- A show with one season opens on its season page when "Skip seasons page for single-season shows" is on, so that
  page now carries the show's information: the show's title as the heading,
  year, content rating, ratings, genres, summary, cast and studio, then its
  extras, related shows and "More with" rows, which load after the episodes.
  Season pages of shows with several seasons stay focused on the season.

### Performance

- Prexu's saved library and Home data no longer piles up in the app's local
  storage. Expired entries were only removed when the same entry was read
  again, so every server and library ever opened left one behind. Prexu now
  clears expired entries at startup and after every 50 saves, and keeps the
  rest under 2 MB by dropping the oldest first.
- Home no longer floods the server while it scans or empties its trash. Every
  library notification used to start a new refresh of the Home rows without
  stopping the ones already running, so a burst of notifications sent dozens
  of identical "Recently Added" requests at once. Home now runs one refresh at
  a time and catches up with a single refresh after the burst.
- After a fast scroll or an A–Z jump in a large library, the posters you
  stopped on load first. Every row the grid passed on the way used to request
  its poster, and those requests were never cancelled, so the posters on
  screen waited behind hundreds of rows already scrolled past. Prexu now holds
  new poster requests while the page moves faster than it can load them,
  loads the cards nearest the screen first, and drops requests for cards that
  have scrolled away. On a 2,200-poster test library with about 120 ms per
  poster, the posters on screen finished about 0.9 s after a 1,000-item
  scroll instead of 9-10 s, with about 250 poster requests instead of
  about 1,170. On a low-end profile (4 cores, 3 GB) it was about 1.0 s
  instead of 5.5 s. Normal-speed scrolling is unchanged.
- An idle Home screen uses about a third of the CPU it used to. Poster cards
  that were off screen (rows below the fold, or cards scrolled out of a shelf)
  kept their loading shimmer animating forever, because their artwork only
  loads once they come near the view. They now show a plain placeholder until
  then. On a 4K hardware-GL Linux desktop, idle Home dropped from about 3% to
  about 1% of one core.
- Movie and show pages open their Related row much sooner. Prexu asked the
  server for every similar title (200 full items, about 2.4-3.8 MB and about
  1 s on a real library) to show a row of 20. It now asks for 20, which the
  same server answered in about 155 ms with about 300 KB, and the row appears
  as soon as it arrives instead of waiting for the "More with" rows.
- Actor pages fill in sooner on a first visit. The actor's photo is the one
  the cast card already showed, so it no longer swaps when Plex's details
  arrive; Plex's bio and filmography are fetched together instead of one
  after the other; and the search for extra on-server titles starts from
  Plex's filmography without waiting for TMDb, which an unreachable relay
  could hold back for up to 5 s.

### Playback

- When this computer drops too many frames to keep up with a video, the player
  now offers to switch to a lower-resolution server transcode from the same
  position. A new Playback setting switches automatically instead (off by
  default). Thresholds: `docs/performance.md`, "Dropped-frame fallback".
- Resizing the window, or entering or leaving pop-out, the mini player or
  fullscreen, no longer makes the player offer lower quality. The few frames
  that can drop while the picture is resized are left out of the count; frames
  that keep dropping are still counted, so a stream of resizes cannot hide a
  computer that really cannot keep up.
- Linux: resizing the pop-out window no longer re-sends the subtitle-safe
  margin and subtitle scale to the player on every size step when they have
  not changed.
- Starting a movie no longer shows the episodes of the last show you watched
  in Up Next, including after a restart or an upgrade. The automatic episode
  queue is cleared when a movie starts, Up Next is empty with no count, and
  Next/Previous (buttons and keyboard) no longer jump from the movie to an old
  episode. A queue you built yourself (Play All, Shuffle, a playlist or
  collection) is kept: if the movie is in it, it carries on from the movie; if
  it is not, Up Next lists it as a saved queue with no "Now Playing" row and
  the player does not advance into it until you pick an item.

### Actor pages

- Actor pages work without a relay. They used to show only an error with an
  internal relay address when no relay was set up. They now show the movies
  and shows on your server straight away, and take the bio, photo, birth
  details and filmography from Plex. TMDb details, when a relay with a TMDb key
  is set up, only fill gaps. If nothing is known, a small note says more
  details are unavailable.
- Without a relay, Watch Together says it isn't set up on this server, and the
  request dialog explains that it needs a relay. Neither shows an internal
  address any more.

### Native player

- A forced server transcode no longer logs a burst of `HTTP error 400 Bad
  Request` lines as playback starts. Loads without custom HTTP headers left an
  empty entry in mpv's header list, which ended every request with an extra
  blank line; the Plex server rejected the next request on the same
  connection, so each HLS segment after the second was fetched twice. The
  list is now cleared instead (three starts on the QA server: 13, 8 and 11
  errors before, 0 after).
- The Linux and Windows native players now measure dropped and late video
  frames. While a video plays and is on screen, the app reads mpv's
  dropped-frame, decoder-drop and late-frame counters, the active hardware
  decoder and the estimated frame rate once a second. It records a warning in
  Prexu.log when frames keep dropping for three seconds. Nothing is measured
  while paused, buffering, minimised or hidden. Nothing in the app acts on
  this yet: it is the groundwork for falling back to a lighter stream when the
  computer cannot keep up.
- Every 5 s of visible playback, Prexu.log also gets one `[player:stats]`
  line for performance testing: mpv's drop and late-frame counters, per-file
  totals that survive mpv resetting them, the estimated video and display
  frame rates, the hardware decoder in use, and on Linux the median and 95th
  percentile time mpv takes to draw a frame and the time between drawn frames.
- Fixed `Player error: Raw(-15)` after a video played to its end with
  hardware decoding (seen on Linux with NVDEC, on AV1 and 4K HEVC, both in the
  window and in pop-out). Closing the player freed the video renderer while
  the finished file was still loaded, so mpv tried to restart video output,
  failed, and reported that as an error. The player now stops playback before
  it frees the renderer.

### Linux

- Prexu no longer keeps a growing web cache on disk. WebKit stored copies of
  posters and server responses in `~/.local/share/com.prexu.client/WebKitCache`
  with no practical limit (15 MB after an 8-minute browse, more over time).
  Prexu now tells WebKit not to keep this disk cache, so the folder stays
  empty. Posters still load from your Plex server as before. Set
  `PREXU_WEBKIT_DEFAULT_CACHE_MODEL=1` to keep WebKit's default cache.
- The window no longer opens taller than the screen. On a desktop with
  monitors of different sizes, a size remembered from a big monitor (for
  example half of a 4K panel, 1920x2132) was restored unchanged on a smaller
  one, and the bottom of the window was off the screen. Once the window is
  shown and Prexu knows which monitor it is on, a remembered size that does
  not fit that monitor is replaced by 80% of it (never below 800x600). A size
  that fits is left exactly as it is, so a window-manager rule that places
  and sizes Prexu is respected. A maximised window still opens maximised.
- Closing Prexu after the player's full screen no longer makes the next
  launch open maximised. On KDE Plasma Wayland the window can come back from
  full screen maximised although you never maximised it, and Prexu saved that.
  Prexu now saves whether you had maximised the window yourself before full
  screen or the pop-out: a normal or tiled window reopens at its normal size,
  and a window you maximised still reopens maximised. The same rule is used on
  Windows and macOS.
- A tiled (snapped to half the screen), full-screen or pop-out window size is
  no longer remembered as the normal window size: Prexu saves the last
  normal size instead. With client-side window decorations (for example
  GNOME), the window also no longer grows by about 50x90 px every time Prexu
  starts.
- On Wayland the desktop, not Prexu, chooses where the window opens. To pin
  Prexu to a monitor with a KDE window rule, match the window class `Prexu`
  (capital P): KDE's "Exact match" is case-sensitive, so a rule for `prexu`
  never applies.
- A hung web view now recovers by itself. WebKitGTK 2.54 can deadlock its web
  process (seen while scrolling or opening a large library), which used to
  leave a window that never responded again. Prexu now checks the page every
  2 s. If the page gives no answer for 10 s, Prexu restarts the web process and
  reloads to Home, not to the page that froze. Set
  `PREXU_NO_WEBVIEW_WATCHDOG=1` to turn this off.
- On machines without GPU acceleration (software GL, such as VMs or Mesa
  llvmpipe), Prexu uses much less memory. WebKit drew through a software GL
  stack that kept every poster as a texture in the web view's own memory, so
  a large library grid held about 400 MB more after scrolling. Prexu now uses
  WebKit's CPU renderer when GL is software-only. Measured on a 520-item
  library: Home dropped from about 490 to 350 MB, and the memory kept after
  scrolling dropped from about +400 MB to +120 MB. Machines with a GPU are
  unchanged. Set `PREXU_WEBKIT_GPU_RENDERING=1` to keep the GL renderer.
- The native player no longer stays in software decoding for a whole file
  when the hardware decoder fails at start. This was seen with 4K HEVC 10-bit
  on an RTX 5090 when other programs held almost all of the GPU memory: the
  file then played on the CPU (~60 % of a core, +1 GB memory). If mpv reports a
  hardware-decoder failure, Prexu retries hardware decoding after 2 s and again
  after 10 s. Each fallback is now logged as a `[player:hwdec]` warning, and
  mpv's own warnings and errors appear in Prexu.log as `[player:mpv]`.

### Sign-in

- Sign-in finishes sooner after you approve Prexu on plex.tv. Prexu now checks
  the sign-in PIN every 0.5 s for the first 30 s (then every 2 s, as before),
  so Home no longer waits up to 2 s after approval.

## [0.9.0] - 2026-12-01

### macOS — first Apple Silicon distribution

- An arm64 DMG now bundles LGPL-mode libmpv and its dependencies; Homebrew is
  not required. The app is **ad-hoc signed and not notarized**. After copying
  it to Applications, first launch requires:
  `xattr -dr com.apple.quarantine /Applications/Prexu.app`.
- Optional native playback adds an AppKit compositor, HiDPI resizing,
  fullscreen and minimize controls. HTML5 remains the default player, with
  improved direct-play codec selection and recovery when native startup fails.
- The first-launch Terminal procedure is the supported documented path;
  the System Settings “Open Anyway” fallback remains unverified. VM evidence
  does not establish native GPU performance or audible output.

### Windows

- Updated libmpv restores ANGLE device queries and D3D11 hardware decoding on
  the tested Radeon VM. Composition, playback transitions and alt-tab have
  acceptance evidence; restored windows fit the monitor work area.
- Closing Prexu while the pop-out player is open no longer makes the next
  launch open as a tiny frameless window in the pop-out's corner. Prexu
  saves the last normal window size and position, with the title bar, also
  when the window was never resized before the pop-out.
- Closing Prexu while a video plays full screen no longer makes the next
  launch open the library full screen over the taskbar.
- Japanese IME candidate windows follow the caret while the window moves,
  including titlebar dragging, without cancelling composition.
- Native multichannel downmix is normalized. Video clicks toggle playback
  without a double-click delay, and warm loads initialize playback state.
- **Known limits:** physical-GPU fullscreen and physical mixed-DPI acceptance
  remain untested; virtual display checks do not establish those results.
  There is no NVIDIA decode evidence and no real-audio claim. Installer and
  updater signatures do not imply Windows Authenticode application signing.

### Linux — experimental

- Native rendering waits for its render context before loading and paints on
  mpv notifications, with improved GTK dispatch and playback command parity.
  Playback speed controls and paused-seek updates are available.
- Bundled Linux media now enables NVIDIA NVDEC hardware decoding and dav1d
  software AV1 decoding, including playback on GPUs without AV1 decode support.
- AppImage retains bundled LGPL media and the glibc 2.39 compatibility floor.
  RPM uses system libmpv and requires the distro libraries declared by the
  package. Debian packaging is included in the release candidate pipeline.
- Headless codec and composition checks are distinct from real GPU, display
  and audible-output acceptance; no real-audio claim is made.

### All platforms

- Watch Together now starts in a shared item lobby with participant readiness,
  automatic start and a host Start-now control. Copyable join links and pending
  invitations survive sign-in; cancelled sessions revoke stale invitations.
- Shared play, pause and seek controls follow the host clock. Late joiners
  catch up, reconnecting viewers have visible recovery states, and episode
  completion advances the group through the next lobby. Deferred leave events
  no longer end a replacement session (`prexu-5n1`).
- Downloads gain pause/resume and queue controls, transfer estimates, grouped
  deletion, storage usage warnings, a selectable folder with verified moves,
  and optional watched-item cleanup. Saved artwork and playback metadata keep
  downloads usable when Plex is unavailable.
- Settings now have categories, accessible search and recoverable save states.
  Relay and invitation settings are separate from About; parental controls
  preserve failed edits and warn before discarding changes.
- Sign-in cancels stale attempts and offers browser recovery. Library alphabet
  navigation, episode action wrapping, resume state and repeated queue-item
  playback are corrected. Framework and dependency security updates retain the
  existing Windows and Linux updater formats.

## [0.8.2] - 2026-10-29

**A Linux repair release, and nothing else.** 0.8.2 exists because the Linux
AppImage and rpm published in 0.8.1 could not run the native player at all —
*Linux bundles are broken* under 0.8.1 states both faults. No feature waited for
this release; Windows is unchanged from 0.8.1 apart from the version number, and
macOS remains HTML5 only and is not distributed.

**If you downloaded a 0.8.1 AppImage or rpm, replace it with this one.** Nothing
you could install or configure repaired the 0.8.1 files: the wrong libmpv
travelled inside the AppImage, so a correct `libmpv.so.2` on your machine was
never consulted, and the rpm named none of the libraries the binary links.

### Fixed

- **The AppImage runs the native player.** The Linux leg of the release build no
  longer uses Ubuntu's `libmpv-dev`. It builds LGPL-mode mpv 0.39.0 and FFmpeg
  7.1.5 from SHA-256-pinned sources into the bundle, so the executable links
  `libmpv.so.2` and the matching API 2.x library ships beside it; no
  `libmpv.so.1` is present anywhere in the file. The silent fall back to HTML5
  playback on Linux is gone because the native player now initialises
  (`prexu-axj4.7`).
- **The rpm declares the libraries it actually needs.** `libmpv.so.2`,
  `libssl.so.3`, `libcrypto.so.3`, `libdbus-1.so.3` and the GTK/WebKit runtime
  sonames are now listed, so a distribution that cannot satisfy them refuses the
  install instead of installing cleanly and then launching nothing. The release
  build fails if any direct ELF dependency of the binary lacks an rpm provider.
- **Playback starts against system mpv builds older than 0.38.** `loadfile` is
  issued with or without the insertion-index argument according to mpv's own
  `command-list` metadata, instead of assuming the newer signature. This matters
  for the rpm, which links the distribution's libmpv rather than a bundled one.
- **Linux video is no longer near-black on a valid frame.** Two separate causes:
  GTK could leave GL blending enabled between paints, which corrupted libmpv's
  YUV conversion passes even when `render()` reported success — blending is now
  reset before every draw, including across seeks; and mpv's scaler lookup
  texture left unused lanes uninitialised, so heap NaNs could blacken correct
  decoded video. Prexu's bundled mpv backports the upstream fix
  ([72d43dc](https://github.com/mpv-player/mpv/commit/72d43dc9c999a21d867cdc0f934f3e4cd2195aa9))
  via `scripts/patches/mpv-scaler-lut-padding.patch`. **The rpm path depends on
  the distribution's libmpv carrying that fix**; API 2 compatibility alone does
  not guarantee it.

### Changed

- The release workflow extracts and launches the built AppImage on every push
  that touches Linux packaging, and fails the build unless the bundle links
  API 2.x, reaches mpv initialisation and starts the compositor. 0.8.1's Linux
  leg was green without ever opening the file it published; that is the gap this
  closes.

### Linux is still experimental — but not in the sense 0.8.1 meant it

0.8.1 called Linux experimental while shipping files that could not work. That
is no longer the case: the published AppImage and rpm in this release are
inspected and launched after publication, and the results are recorded in
*Verified for this release* below. What remains unverified for Linux is the same
class of thing that remains unverified for Windows — **visible frames, audio and
window behaviour on real graphics hardware**. Hosted runners have no GPU and no
audio device, so the Linux checks run under Xvfb with software rendering and
prove initialisation, not picture quality. Read *Known untested on Windows*
under 0.8.1; every item there applies to Linux too.

### Verified for this release

Source state: [CI run 40792871651](https://github.com/nwilliams22/prexu/actions/runs/40792871651)
and [Release run 40792871700](https://github.com/nwilliams22/prexu/actions/runs/40792871700)
are both green at `04d98c6`, the last source change before this cut; the cut
itself adds only version metadata and this changelog entry.

The release build is [Release run 40801392023](https://github.com/nwilliams22/prexu/actions/runs/40801392023),
green on both the Windows and the Linux leg at tag `v0.8.2`.

The checks that 0.8.1 failed were then re-run on the **files downloaded from
this release's page**, not on CI artifacts. A green CI leg is not evidence about
a published asset — treating it as evidence is what shipped 0.8.1's broken
bundles. The checks are listed in [docs/linux-bundles.md](docs/linux-bundles.md).
Published-asset results, 2026-10-29:

- **The published AppImage links and carries mpv API 2.x.** `readelf -d
  squashfs-root/usr/bin/prexu` names `libmpv.so.2`; `usr/lib/libmpv.so.2` ships
  beside it and reports client API **2.3**; no `libmpv.so.1*` exists anywhere in
  the file; all six bundled FFmpeg libraries report *LGPL version 2.1 or later*.
  SHA-256 `7746ba75…9ce449`.
- **The published AppImage starts the native player on a machine that is not a
  CI runner.** Launched from `AppRun` under `dbus-run-session` and `xvfb-run`
  with software GL, it logged `[player] mpv created`, `[player:linux] compositor
  installed`, `[player:linux] WebKit DMABUF renderer enabled (default)` and
  `[player:linux] mpv render context created (OpenGL backend); starting 60 Hz
  frame pump`, with no `VersionMismatch`, no HTML5 fallback and no ERROR or WARN
  line from the application.
- **The published rpm declares every library the published binary links.** Its
  29 `REQUIRENAME` entries cover all 18 `NEEDED` sonames, including
  `libmpv.so.2`, `libssl.so.3`, `libcrypto.so.3` and `libdbus-1.so.3`.
  SHA-256 `514dd3a4…e08bc4`.
- **Windows installers.** [Run 40802628345](https://github.com/nwilliams22/prexu/actions/runs/40802628345)
  **passed** both NSIS and MSI against the published 0.8.2 assets: byte digests
  matched the release API, install succeeded, a real WebView2 login screen
  appeared, the pinned ANGLE and libmpv runtime DLL hashes matched, an upgrade
  from 0.7.1 retained preferences, and uninstall left nothing behind.
  [Run 40802644915](https://github.com/nwilliams22/prexu/actions/runs/40802644915)
  **failed** both installers under fault injection, the correct result for a
  negative control. The scope limits recorded for 0.8.1 are unchanged: this is
  evidence of installation and launch, not of a frame on screen.
- **Updater payload.** `releases/latest/download/latest.json` returns 200 with
  version `0.8.2` and all six platform keys, every signature made by key id
  `b196a2228423f32a` — the same key id as the `plugins.updater.pubkey` the
  shipped application verifies against.

## [0.8.1] - 2026-10-27

Windows release, and the first installable Prexu build since 0.7.1. **0.8.0 was
tagged but never published**, so everything listed under 0.8.0 below reaches users
here for the first time, together with the fixes in this section.

Linux **AppImage and rpm bundles are published for the first time since 0.7.1,
and the files in this release are broken — do not expect the native player
from them**. Read *Linux bundles are broken* below before installing one.
macOS remains HTML5 only and is not distributed.

### Fixed

- Starting Prexu without internet access no longer signs you out. Stored
  credentials now survive an unreachable `plex.tv` when the local Plex server
  answers, so an offline start no longer forces a re-login that itself requires
  the internet (`prexu-9f4s.8`).
- Release builds for Linux produce artifacts again: the release job installs
   `libmpv-dev`, fixing the `unable to find library -lmpv` link failure that left
   0.8.0 with no Linux bundles. This fixes build-time linking only — see *Linux
   bundles are broken*.
- CI: the `player::events` mpv-teardown tests are `#[ignore]`d and run in the
  libmpv 2.x jobs instead of the Ubuntu 22.04 `linux-build` job, whose system
  libmpv is API 1.x and aborted them with `VersionMismatch`. `main` had been red
  since 2026-09-28.

### Added

- `scripts/qa-desktop-session.sh`, a desktop QA session runner (Xephyr inside a
  desktop session, Xvfb when headless).

### Verified for this release

[CI run 40180154034](https://github.com/nwilliams22/prexu/actions/runs/40180154034)
is green at `8e0432b`, the last source change before this release; the release cut
itself adds only version metadata and documentation on top of it.

The unattended Windows installer acceptance was re-run against the **published
0.8.1 assets** on 2026-10-27, with the scope limits below. The 0.8.0-era
evidence under candidate build `707e865` stands as recorded there.

- [Run 40561094786](https://github.com/nwilliams22/prexu/actions/runs/40561094786)
  **passed** both the NSIS and the MSI installers. Scope: the release asset
  bytes matched the GitHub release API digests, install succeeded, a real login
  screen appeared, an upgrade from 0.7.1 retained preferences, and uninstall
  left nothing behind. It proves **installation and launch** only — it is not
  evidence of a frame on screen.
- [Run 40561120923](https://github.com/nwilliams22/prexu/actions/runs/40561120923)
  **failed** both installers under fault injection. This is the correct result
  for a negative control: it proves the harness notices a missing runtime DLL,
  and it throws at the static runtime-DLL presence check **before** install and
  launch, so it is not evidence that a failing launch would be caught.

Read the full scope discussion in [docs/windows-candidate.md](docs/windows-candidate.md).

### Known untested on Windows

Carried forward from 0.8.0 and still true here. A hosted GitHub runner has no
graphics card and no audio device, so the checks below were not performed for
0.8.1 either. The repository owner reviewed this and chose to ship with the
limitation recorded (decisions 2026-09-28 and 2026-10-27).

- **Visible video output.** Native playback frames reaching the screen through
  libmpv → ANGLE/D3D11 → DirectComposition are unverified on real hardware. This
  is the code most affected by the Tauri 2.11.5 upgrade and the re-vendored
  composition-hosting fork on Wry 0.55.1 that ship in this release.
- **Audible playback**, including multichannel → stereo downmix behavior
  (`prexu-wiyy`).
- **Window, DPI and fullscreen transitions** at real display scale: resize,
  minimize/restore, mini-player, popout, fullscreen (`prexu-6p8k`).
- **Authenticated-media and multi-client journeys.** The acceptance run only
  reached the unauthenticated login screen; no library playback or Watch Together
  session was exercised (`prexu-vbb2.6`).
- **The signed update path.** The release workflow signs with the production key
  and the update manifest is checked by hand, but no signed end-to-end update
  from 0.7.1 to 0.8.1 has been applied on a real machine (`prexu-0qqd`).

Do not read a shipped 0.8.x release as evidence that any of the above works.

### Linux bundles are broken

Both Linux assets were inspected after publication. They are left available on
purpose, with the faults stated here rather than hidden behind a softer word.

- **The AppImage can never start the native player, on any machine.** The
  bundle ships `usr/lib/libmpv.so.1` — mpv client API 1.x — inside itself,
  while the application is built against API 2.x, which refuses a 1.x handle.
  Because the wrong library travels inside the AppImage, a correct `libmpv.so.2`
  already installed on your machine is never used. The app then falls back to
  HTML5 playback without saying so — you will see video and will not be told
  that the native player failed. Native libmpv playback, the headline Linux
  feature of 0.8.x, is absent from this file.
- **The rpm installs cleanly and then launches nothing on a current Fedora.**
  It declares no libmpv dependency, and no OpenSSL 3 (`libssl.so.3` /
  `libcrypto.so.3`) either, although the binary requires all three libraries.
  On a distribution that ships only `libmpv.so.2` — current Fedora, for
  example — the application does not launch at all.
- **No Linux artifact from this release has been installed or launched**
  successfully (`prexu-axj4.7`). A repair — building against libmpv API 2.x
  and declaring the real runtime dependencies — is in progress and will be
  verified against the built artifacts before any further release. Until then,
  Linux users should build from source: prerequisites are in
  [docs/linux-dev.md](docs/linux-dev.md).

Cause: the Linux leg of the release build ran on Ubuntu 22.04, whose
`libmpv-dev` is API 1.x.

Use the Windows installers if you want the supported path.

## [0.8.0] - 2026-09-28

**Tagged at `39ce2a7` on 2026-09-28 and never published.** The release was held as
a draft so the offline-login fix could ride in the first build a user could
install; GitHub does not serve a draft, so no user ever received 0.8.0. The draft
was removed on 2026-10-27 and the annotated tag is kept for provenance. Everything
below ships in 0.8.1.

Windows release. Linux support is **experimental**: the native player compiles and
runs on Linux, but release packaging does not provision libmpv and AppImage/rpm
runtime operation is unverified (`prexu-axj4.7`). macOS remains HTML5 only.

Windows installer acceptance for this release was run unattended on hosted GitHub
runners and is recorded in [docs/windows-candidate.md](docs/windows-candidate.md).
Read **Known untested on Windows** below before deploying: hosted runners have no
GPU and no audio device, so video output and audio playback were not verified for
this release.

### Added

- Linux native libmpv render-API playback under WebKitGTK, with engine selection,
  HTML5 fallback, mini-player subtitle compensation, and Linux popout support.
- Integration coverage for watch-state surfaces, startup, postplay, browser
  player chrome, Linux/Windows headless mpv, and hardware-probe verdicts.
- Semi-automated Linux hardware probes and advisory Xvfb process-lifecycle CI.
- macOS codec/compositing spike evidence and an accepted native opt-in ADR;
  production macOS native playback remains unimplemented.

### Changed

- Tauri upgraded to 2.11.5 and the composition-hosting fork re-vendored on Wry 0.55.1.
- Faster startup, Linux mpv warmup, streaming file proxy, library/detail caching,
  hover prefetch, virtualized grids, and narrower React updates.
- Dependency remediation, a local High/Critical vulnerability scan gate, and
  report-only security scanning in GitHub Actions.

### Fixed

- Linux first-frame reveal, mini-player/restore and popout transitions,
  compositor idle work, and diagnostic-mode explicit-sync handling.
- Stale resume/watch-state surfaces and early-stop handling for already-watched media.
- Resize-driven frontend churn; added resize-latency diagnostics. The remaining
  WebKitGTK presentation stall is still tracked in `prexu-41cw` / `prexu-v6pr`.

- Relay invites now use authenticated identity, session membership/metadata,
  and an operator-configured endpoint. Offline invite queues are bounded and
  deduplicated; WebSockets expire after 90 seconds without inbound activity.
- TMDb external-ID lookup rejects path/query injection before proxying.
- Relay session lifecycle: a reconnecting client is no longer evicted from its own
  session when the previous socket finally errors, and switching sessions no longer
  leaves a ghost participant holding the old session open.
- Watch Together client lifecycle: a healthy socket is no longer torn down on every
  reconnect-backoff interval, joining no longer gates on the wrong readiness flag,
  and relay payloads are typed at the boundary.
- Player teardown converges when mpv does not answer `quit`: the event pump is
  stopped instead of joined indefinitely, so a failed shutdown no longer leaves the
  previous player alive underneath a new one.

### Deployment notes

- The relay now requires `--public-url ws(s)://host[:port]/ws` to send invites.
  If omitted, invites fail closed; other relay features remain available.

### Verified for this release

Unattended Windows acceptance on hosted `windows-latest` runners, harness revision
`735a2f9` against candidate build `707e865`
([run 36390510490](https://github.com/nwilliams22/prexu/actions/runs/36390510490)):
fresh NSIS and MSI install, actionable login screen, native first-paint handshake,
clean exit, 0.7.1 → 0.8.0 upgrade retaining preferences, and uninstall cleanup.
The same harness correctly **fails** both formats when a runtime DLL is removed
([run 36390513402](https://github.com/nwilliams22/prexu/actions/runs/36390513402)).

### Known untested on Windows

A hosted GitHub runner has no graphics card and no audio device, so the checks below
were not performed for 0.8.0. The repository owner reviewed this and chose to ship
with the limitation recorded (decision 2026-09-28); acceptance work continues under
`prexu-0828` and the beads named here.

- **Visible video output.** Native playback frames reaching the screen through
  libmpv → ANGLE/D3D11 → DirectComposition are unverified on real hardware. This is
  the code most affected by this release's Tauri 2.11.5 upgrade and the re-vendored
  composition-hosting fork on Wry 0.55.1.
- **Audible playback**, including multichannel → stereo downmix behavior
  (`prexu-wiyy`).
- **Window, DPI and fullscreen transitions** at real display scale: resize,
  minimize/restore, mini-player, popout, fullscreen (`prexu-6p8k`).
- **Authenticated-media and multi-client journeys.** The acceptance run only reached
  the unauthenticated login screen; no library or Watch Together session was played
  (`prexu-vbb2.6`).
- **Updater signature and key matching.** The release workflow signs with the
  production key, but no signed end-to-end update from 0.7.1 to 0.8.0 has been
  exercised.

### Remaining acceptance outside Windows

- Linux libmpv release provisioning, AppImage/rpm runtime verification and build
  provenance (`prexu-axj4.7`), plus remaining hardware/codec checks. The release
  workflow's Linux leg is expected to be unreliable until `axj4.7` lands.
- Deploy and verify the relay security fixes; other `prexu-9f4s` review findings
  remain open.
- macOS platform-aware HTML5 direct-play gate (`prexu-ttz9`).

## [0.7.1] - 2026-06-26

Cross-platform build groundwork. No user-facing app changes on Windows; this
release makes non-Windows targets build and adds a Linux release.

### Added

- Linux release builds: the CI release now produces Linux **AppImage** and
  **rpm** artifacts alongside the Windows installers. Linux uses the HTML5
  `<video>` engine (the native libmpv player remains Windows-only).

### Changed

- The native player module and `libmpv2` are gated to Windows, so macOS/Linux
  compile and link without libmpv (previously failed at `-lmpv`).
- A Linux `src-tauri` build runs in CI to guard the non-Windows build.

## [0.7.0] - 2026-06-26

First release with the native Windows video player. WebView2/Chromium on
Windows cannot decode HEVC Main 10 in real time without a paid Store codec;
the native libmpv engine removes that limit.

### Added

- Native libmpv-backed video player on Windows for broad codec support,
  notably HEVC 10-bit, replacing the HTML5 `<video>` + hls.js engine on that
  platform (#10, #11).
- In-surface mpv rendering via DirectComposition, so video appears in alt-tab
  and taskbar previews instead of a black tile (#12, #13, #16).
- Cross-platform builds: Linux and macOS now compile by gating the
  Windows-only libmpv player; those platforms keep the HTML5 `<video>` engine
  (#15).
- `README.md` with a platform support matrix and known-limitations section
  (#20).

### Fixed

- "Now Playing" session lingered in Plex after an early stop (<60s watched):
  the stop now sends a `state=stopped` timeline report so the session ends
  promptly instead of waiting for the server idle timeout (#20).
- Watch Together relay: keepalive first tick delayed so a `Pong` no longer
  races the first broadcast (#17).
- Player taskbar preview now shows live video at the correct aspect ratio
  (#13).

### Changed

- Modernization pass: tooling gaps and structural debt remediation (#14).
- CI: relay-server tests run in the Ubuntu job; Linux `src-tauri` build added
  to CI (#18, #19).

## Earlier releases

See the [git tags](https://github.com/nwilliams22/prexu/tags) for the history
prior to 0.7.0 (0.5.x–0.6.x).

[Unreleased]: https://github.com/nwilliams22/prexu/compare/v0.8.2...HEAD
[0.8.2]: https://github.com/nwilliams22/prexu/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/nwilliams22/prexu/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/nwilliams22/prexu/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/nwilliams22/prexu/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/nwilliams22/prexu/compare/v0.6.3...v0.7.0
