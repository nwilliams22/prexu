/** Linux native login slice. Raw app output and credentials are never exported. */
import { createServer } from 'vite';
import { downloadProxy } from './download-proxy.mjs';
import { networkGate } from './network-gate.mjs';
import { summarizePosterLog } from './poster-priority.mjs';
import { pinCode, validEvent } from './native-contract.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm, lstat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';

const cleanupMode = process.env.PREXU_JOURNEY_DOWNLOAD_CLEANUP === '1';
// PREXU_JOURNEY_OFFLINE_SYNC=1 (BAD-732): QA Pattern downloaded through the run-owned
// proxy, the proxy closed, played to EOF offline, the route reopened; search empty,
// error and Retry; Settings "Not saved" Retry/Revert from a real localStorage quota
// failure; the watched state reaching the server after an app restart.
const syncMode = process.env.PREXU_JOURNEY_OFFLINE_SYNC === '1';
const SYNC_SHOTS = ['search-empty', 'offline-played', 'search-error', 'search-retried', 'settings-not-saved', 'settings-retried', 'settings-reverted', 'watched-after', 'diagnostic'].map(n => `sync-${n}`);
const SYNC_JOURNEYS = ['offline-sync-download', 'offline-sync-search-empty', 'offline-sync-cut', 'offline-sync-search-error', 'offline-sync-search-retry', 'offline-sync-watched-queued', 'offline-sync-live', 'offline-sync-settings', 'offline-sync-after-restart'];
let syncLive;
const proxyLog = [];
const fixtureKey = cleanupMode ? '12' : '2';
const fixtureTitle = cleanupMode ? 'Prexu QA HEVC8' : 'Prexu QA Pattern';
const searchMode = process.env.PREXU_JOURNEY_SEARCH_SELECTION === '1';
const wakeMode = process.env.PREXU_JOURNEY_WAKE === '1';
const pausedMode = process.env.PREXU_JOURNEY_PAUSED_LOAD === '1';
// PREXU_JOURNEY_PERF=1: player://perf frame-drop telemetry on the 4K HEVC10 fixture (prexu-wl3b.18).
const perfMode = process.env.PREXU_JOURNEY_PERF === '1';
// PREXU_JOURNEY_STARVATION=1: dropped-frame fallback offer, accept and clean H.264 control through the player UI (prexu-wl3b.19).
const starvationMode = process.env.PREXU_JOURNEY_STARVATION === '1';
// PREXU_JOURNEY_POPOUT_RESIZE=1: dropped frames and the lower-quality offer while the
// pop-out window is resized in scripted bursts (BAD-719, popout-resize-driver.js).
const popoutResizeMode = process.env.PREXU_JOURNEY_POPOUT_RESIZE === '1';
// PREXU_JOURNEY_END_EXIT=1: no player error at a normal end of playback, resumed and
// pop-out, on the 4K HEVC10 fixture (prexu-wl3b.14, end-exit-driver.js).
const endExitMode = process.env.PREXU_JOURNEY_END_EXIT === '1';
let perfReport;
const offlineOnly = process.env.PREXU_JOURNEY_OFFLINE_ONLY === '1';
const queueOnly = process.env.PREXU_JOURNEY_QUEUE_ONLY === '1';
const storageMode = process.env.PREXU_JOURNEY_DOWNLOAD_STORAGE === '1';
const moveMode = process.env.PREXU_JOURNEY_DOWNLOAD_MOVE === '1';
const queueMode = moveMode || process.env.PREXU_JOURNEY_DOWNLOAD_QUEUE === '1';
// PREXU_JOURNEY_DOWNLOAD_SCREENS=1 (with DOWNLOAD_QUEUE): the same queue journey
// at PREXU_JOURNEY_EFFECTS_SIZE, every Downloads state captured in Full and
// Reduced, plus a real failed download (proxy 500 on media parts) and Retry (BAD-721).
const dlScreens = queueMode && !moveMode && process.env.PREXU_JOURNEY_DOWNLOAD_SCREENS === '1';
const DL_STATES = ['empty', 'paused', 'downloading', 'complete', 'delete-dialog', 'failed', 'retried', 'movie'];
let queueFixtures, queueProxy, queueProxyUrl;
// prexu-wl3b.11: on-disk download-artwork.json listings (key -> data-URL length, never the data).
const artworkListings = [];
const resumedRanges = [];
// PREXU_JOURNEY_GRID_MEMORY=1 measures web-process RSS on the 520-item QA grid (BAD-634).
const gridMode = process.env.PREXU_JOURNEY_GRID_MEMORY === '1';
// PREXU_JOURNEY_POSTER_PRIORITY=1 (with GRID_MEMORY): poster load order after a fast scroll on
// Prexu QA Detail, every poster held PREXU_JOURNEY_POSTER_DELAY_MS (default 115) by the run-owned proxy (BAD-707).
const posterMode = gridMode && process.env.PREXU_JOURNEY_POSTER_PRIORITY === '1';
const posterDelayMs = Number(process.env.PREXU_JOURNEY_POSTER_DELAY_MS || 115);
const posterEvents = [];
let posterNumbers;
// PREXU_JOURNEY_HOME_RECENT=1: Home TV row distinct shows, load time and web RSS (BAD-705).
const homeBurstMode = process.env.PREXU_JOURNEY_HOME_BURST === '1';
const homeRecentMode = homeBurstMode || process.env.PREXU_JOURNEY_HOME_RECENT === '1';
// PREXU_JOURNEY_CACHE_SWEEP=1: prexu_cache:* key count and bytes after browsing every
// library, then seeded stale entries cleared by the startup sweep (prexu-wl3b.12).
const cacheSweepMode = process.env.PREXU_JOURNEY_CACHE_SWEEP === '1';
const scrollMode = cacheSweepMode || homeRecentMode || gridMode || process.env.PREXU_JOURNEY_SCROLL_RESTORE === '1';
const distRoot = process.env.PREXU_JOURNEY_DIST ? resolve(process.env.PREXU_JOURNEY_DIST) : '';
const gridScrollMs = Number(process.env.PREXU_JOURNEY_GRID_SCROLL_MS || 180000);
const actorMode = process.env.PREXU_JOURNEY_ACTOR === '1';
// PREXU_JOURNEY_UP_NEXT=1: an episode, an app restart, then a movie; Up Next and
// Next/Previous must not offer the old episode queue (BAD-718, up-next-driver.js).
const upNextMode = process.env.PREXU_JOURNEY_UP_NEXT === '1';
// Season page cast and single-season show information (BAD-711); rides on actor mode's window/screenshot handling.
const seasonCastMode = actorMode && process.env.PREXU_JOURNEY_SEASON_CAST === '1';
// Cold first-visit timings for actor, movie and show pages (BAD-712); rides on actor mode's
// window/screenshot handling. PREXU_JOURNEY_TIMING_RELAY overrides the derived relay address.
const timingMode = actorMode && process.env.PREXU_JOURNEY_DETAIL_TIMING === '1';
// Watch Together invite picker (prexu-9a2z): lists the QA guest from allFriendsV2, never calls
// plex.tv /api/v2/friends. Rides on actor mode's window/screenshot handling; needs PREXU_QA_PLEX_GUEST_AUTH.
const inviteMode = actorMode && process.env.PREXU_JOURNEY_INVITE === '1';
let inviteGuest = '';
// Fix Match results with poster and cast (BAD-793): real searches, never applied, no relay.
const matchMergeMode = actorMode && process.env.PREXU_JOURNEY_MATCH_MERGE === '1';
const fixMatchMode = actorMode && (matchMergeMode || process.env.PREXU_JOURNEY_FIX_MATCH === '1');
let fixMatchReport;
let inviteReport;
// Player chrome auto-hide after real native speed picks and window blur (BAD-624).
const controlsMode = process.env.PREXU_JOURNEY_CONTROLS_AUTOHIDE === '1';
// Visual effects levels: first guess, forced choppy run, restart, Full/Reduced screens (BAD-683).
const effectsMode = process.env.PREXU_JOURNEY_EFFECTS === '1';
// Rail collapse kept across two real restarts, expanded then collapsed (prexu-0vvj / BAD-814).
const sidebarMode = process.env.PREXU_JOURNEY_SIDEBAR === '1';
const SIDEBAR_JOURNEYS = ['sidebar-expand-saved', 'sidebar-expanded-after-restart', 'sidebar-collapse-saved', 'sidebar-collapsed-after-restart'];
let sidebarReport;
// Mixed-session leak run for scripts/perf/sample.mjs (BAD-698): browse, detail, play/stop,
// settings and idle in a loop for PREXU_JOURNEY_MIXED_SECONDS. On /ready the app's process-group
// root pid goes to PREXU_JOURNEY_PIDFILE; per-cycle in-page counters append to PREXU_JOURNEY_STATS.
const mixedMode = process.env.PREXU_JOURNEY_MIXED_SESSION === '1';
const mixedSeconds = Number(process.env.PREXU_JOURNEY_MIXED_SECONDS || 600);
if (mixedMode && (!Number.isInteger(mixedSeconds) || mixedSeconds < 60 || mixedSeconds > 6 * 3600)) throw new Error('PREXU_JOURNEY_MIXED_SECONDS');
// PREXU_JOURNEY_MIXED_DETAILS=<n> (BAD-729): the mixed session also opens n distinct detail pages per cycle.
const mixedDetails = Number(process.env.PREXU_JOURNEY_MIXED_DETAILS || 0);
if (mixedMode && (!Number.isInteger(mixedDetails) || mixedDetails < 0 || mixedDetails > 200)) throw new Error('PREXU_JOURNEY_MIXED_DETAILS');
let mixedSummary;
// App shell (icon rail, floating controls, sign-in, empty/error states) at
// both window sizes, Full and Reduced, plus a real-keyboard rail pass (BAD-662).
const shellMode = process.env.PREXU_JOURNEY_SHELL === '1';
// PREXU_JOURNEY_SHELL_EXTRA=1 (with SHELL): sign-in copy/cancel with a held
// PIN, real right-click section menu, downloads badge on a real throttled QA
// download, offline banner after the run-owned server route is cut, and the
// update badge when PREXU_JOURNEY_EXPECT_UPDATE=1 (BAD-699).
// PREXU_JOURNEY_SHELL_ACTIVITY=1 (with SHELL): the rail activity ring keeps
// turning while a real server task runs, with the panel opened and closed by
// real clicks and Escape, after an X unmap/map (pop-out tile-break), and pulsing
// with animations off; ring crops straight from the X screen (BAD-722,
// activity-ring-driver.js).
const shellActivity = shellMode && process.env.PREXU_JOURNEY_SHELL_ACTIVITY === '1';
const ACTIVITY_JOURNEYS = ['activity-ring-closed', 'activity-ring-hover', 'activity-ring-open', 'activity-ring-reclosed', 'activity-ring-escape', 'activity-ring-hide-show', 'activity-ring-reduced', 'activity-ring-ends'];
const shellExtra = shellMode && !shellActivity && process.env.PREXU_JOURNEY_SHELL_EXTRA === '1';
const expectUpdate = shellExtra && process.env.PREXU_JOURNEY_EXPECT_UPDATE === '1';
// PREXU_JOURNEY_SHELL_SEARCH=1 (with SHELL): floating pill readability over a
// near-white and a near-black hero image and the search activation path, with
// real clicks and keys (BAD-706, driver shell-search-driver.js).
// PREXU_JOURNEY_SHELL_SEARCH_BASELINE=1 records without failing (older builds).
const shellSearch = shellMode && !shellActivity && !shellExtra && process.env.PREXU_JOURNEY_SHELL_SEARCH === '1';
const shellSearchBaseline = shellSearch && process.env.PREXU_JOURNEY_SHELL_SEARCH_BASELINE === '1';
// PREXU_JOURNEY_HOME=1 (with SHELL): Cinema Home and Library (BAD-663): hero,
// landscape Continue row, poster rows, library grid, collections, playlists
// and history, each in Full and Reduced, with layout facts. Read-only.
const homeMode = shellMode && !shellActivity && !shellExtra && !shellSearch && process.env.PREXU_JOURNEY_HOME === '1';
// PREXU_JOURNEY_SCREENS=1 (with SHELL): Settings (every category and Visual
// effects), search results, Downloads and Requests in Full and Reduced (BAD-666).
const screensMode = shellMode && !shellActivity && !shellExtra && !shellSearch && !homeMode && process.env.PREXU_JOURNEY_SCREENS === '1';
// PREXU_JOURNEY_DETAILS=1 (with SHELL): A · Cinema movie, show, season,
// episode and actor pages (BAD-664) in Full and Reduced, top and scrolled, with
// layout facts (floating pills clear, no horizontal overflow, facts panel).
// Also allows the 2560x1080 ultrawide size. Read-only on the server except the
// one-time Fix Match of the owner-approved "Prexu QA Rated" movie (DT-05).
const detailsMode = shellMode && !shellActivity && !shellExtra && !shellSearch && !homeMode && !screensMode && process.env.PREXU_JOURNEY_DETAILS === '1';
// PREXU_JOURNEY_POSTPLAY=1 (with SHELL): the split A · Cinema post-play screen
// (BAD-665). Plays Prexu QA Seasons S01E01 to its end and captures post-play in
// Full, Reduced and the light theme, with layout facts. Allows the 2560x1080 and
// 3440x1440 ultrawide sizes. Read-only on the server apart from the watch state
// playback writes.
const postplayMode = shellMode && !shellActivity && !shellExtra && !shellSearch && !homeMode && !screensMode && !detailsMode && process.env.PREXU_JOURNEY_POSTPLAY === '1';
const POSTPLAY_SHOTS = ['postplay-full', 'postplay-reduced', 'postplay-light'];
// PREXU_JOURNEY_SKIPSTACK=1 (with POSTPLAY): the skip/next stack sits above the
// seek bar and its time labels while the controls are shown and drops back
// when they hide, also with a wrapped "Ends" label and in fullscreen (BAD-838,
// skipstack-driver.js). Same fixture and sizes as post-play.
const skipstackMode = postplayMode && process.env.PREXU_JOURNEY_SKIPSTACK === '1';
const SKIPSTACK_SHOTS = ['skipstack-controls-shown', 'skipstack-controls-hidden', 'skipstack-long-ends', 'skipstack-fullscreen'];
const SKIPSTACK_JOURNEYS = ['skipstack-start', 'skipstack-shown', 'skipstack-hidden', 'skipstack-long-ends', 'skipstack-fullscreen'];
// PREXU_JOURNEY_PLAYERCHROME=1 (with SHELL): A · Cinema player controls
// (BAD-665): chapter ticks, scrub preview, glass pills in Full, Reduced and the
// light theme, More, the episode bar, and player://perf with the controls
// shown and hidden. Read-only on the server apart from playback watch state.
const playerchromeMode = shellMode && !shellActivity && !shellExtra && !shellSearch && !homeMode && !screensMode && !detailsMode && !postplayMode && process.env.PREXU_JOURNEY_PLAYERCHROME === '1';
const scrubMode = playerchromeMode && process.env.PREXU_JOURNEY_SCRUB === '1';
const SCRUB_SHOTS = ['scrub-index-25', 'scrub-index-75', 'scrub-no-index'];
const SCRUB_JOURNEYS = ['scrub-index', 'scrub-no-index'];
const PLAYERCHROME_SHOTS = ['playerchrome-full', 'playerchrome-scrub', 'playerchrome-reduced', 'playerchrome-light', 'playerchrome-more', 'playerchrome-episode', 'playerchrome-episode-more'];
// PREXU_JOURNEY_PLAYER_INVENTORY=1 (with PLAYERCHROME): the BAD-649 feature
// inventory pass for the player (PC, PM, PK, MP items) in
// player-inventory-driver.js. Every control is used through real X input and
// every shortcut is a real key press; facts go to the effects report.
const playerInvMode = playerchromeMode && process.env.PREXU_JOURNEY_PLAYER_INVENTORY === '1';
const fullscreenOnly = playerInvMode && process.env.PREXU_JOURNEY_FULLSCREEN_ONLY === '1';
const PINV_SHOTS = ['loading', 'bar', 'volume', 'speed', 'speed-focused', 'subtitles-embedded', 'subtitles-online', 'subtitles-style', 'audio', 'enhancements', 'queue', 'shortcuts', 'fullscreen', 'more', 'mini', 'popout', 'chapters', 'skip-pill', 'error', 'playback-timeout'].map(n => `pinv-${n}`);
const PINV_JOURNEYS = fullscreenOnly ? ['pinv-keys'] : ['pinv-bar', 'pinv-panels', 'pinv-keys', 'pinv-mini', 'pinv-popout', 'pinv-chapters', 'pinv-overlays'];
const PINV_KEYS = ['space', 'k', 'Left', 'Right', 'shift+Left', 'shift+Right', 'Up', 'Down', 'f', 'm', 'bracketleft', 'bracketright', 'n', 'shift+n', 'shift+p', 'p', 'question', 's', 'Escape'];
const DETAILS_PAGES = ['movie', 'movie-chapters', 'show-multi', 'season', 'show-single', 'episode', 'actor'];
// Dialogs and states after the pages (CD-10, DT-04, DT-05, DT-12, AC-03). "rated"
// runs only when a QA item carries ratings and "discover" only with a TMDb relay,
// so a missing one is reported NOT_RUN rather than failed.
const DETAILS_STEPS = ['fixmatch', 'subtitles', 'rated', 'skeleton', 'error', 'discover-norelay', 'discover', 'restricted'];
const DETAILS_SHOTS = [...DETAILS_PAGES, 'rated', 'discover'].flatMap(n => [`${n}-full`, `${n}-reduced`, `${n}-scrolled`])
  .concat(['fixmatch-full', 'fixmatch-reduced', 'fixmatch-results', 'rated-fixmatch-results', 'rated-match-applied', 'skeleton-full', 'skeleton-reduced', 'subtitles-embedded', 'subtitles-reduced', 'subtitles-online', 'error-full', 'error-reduced', 'discover-norelay', 'restricted-toast']);
const SCREENS_SETTINGS = ['playback', 'audio', 'subtitles', 'appearance', 'connections', 'parental-controls', 'about'];
const SCREENS_SHOTS = ['settings-effects-auto', 'settings-effects-reduced', 'settings-effects-switch', 'settings-narrow-nav', 'settings-row-saved', ...[...SCREENS_SETTINGS.map(c => `settings-${c}`), 'settings-search', 'settings-colour', 'settings-discard', 'parental-list', 'parental-edit', 'parental-edit-rating', 'parental-saved', 'search', 'downloads', 'requests'].flatMap(n => [`${n}-full`, `${n}-reduced`]), ...SCREENS_SETTINGS.map(c => `settings-${c}-end`), 'requests-form', ...(process.env.PREXU_JOURNEY_ACTOR_RELAY_URL ? ['requests-results', 'requests-confirm', 'requests-submitted', 'requests-listed'].flatMap(n => [`${n}-full`, `${n}-reduced`]) : [])];
// PREXU_JOURNEY_HOME_INVENTORY=1 (with SHELL and HOME): the BAD-649 feature
// inventory pass for those screens (home-inventory-driver.js). Creates and
// deletes a temp playlist and plays QA Continue items for a few seconds.
const inventoryMode = homeMode && process.env.PREXU_JOURNEY_HOME_INVENTORY === '1';
// PREXU_JOURNEY_HOME_FIT=1 (with SHELL and HOME): Home hero share, hero text
// and poster-row sizes, rows in view and page scroll at the window size, at
// 1x or with GDK_SCALE=2 (BAD-839, driver home-fit-driver.js). Read-only.
const homeFitMode = homeMode && !inventoryMode && process.env.PREXU_JOURNEY_HOME_FIT === '1';
const INVENTORY_SHOTS = ['hero-resume', 'hero-not-interested', 'continue-hover', 'resume-popover', 'context-menu', 'fix-match', 'playlist-picker', 'row-scrolled', 'card-hover-buttons', 'episode-expander', 'settings-dashboard-off', 'badges-tv', 'filters', 'library-empty-filters', 'alpha-jump', 'show-expansion', 'collections-empty', 'library-collections', 'collections-browser', 'collection-detail', 'playlists', 'playlist-grouped', 'playlist-grouped-panel', 'playlist-reordered', 'playlist-edit', 'playlist-delete-confirm', 'history'].map(n => `inv-${n}`);
const HOME_SCREENS = ['home', 'home-rows', 'library', 'library-hover', 'collections', 'playlists', 'history'];
// Hero label/title over every slide in dark and light, each with a text-hidden
// "-bare" pair for measure-hero-contrast.mjs (prexu-dy1a).
const HERO_TEXT_SHOTS = ['dark', 'light'].flatMap(t => Array.from({ length: 12 }, (_, i) => [`home-hero-${t}-${i + 1}`, `home-hero-${t}-${i + 1}-bare`]).flat());
const effectsLike = effectsMode || shellMode;
const effectsSize = process.env.PREXU_JOURNEY_EFFECTS_SIZE || '1920x1080';
const sized = effectsLike || dlScreens || sidebarMode;
const DL_SHOTS = DL_STATES.flatMap(n => [`dl-${effectsSize}-${n}-full`, `dl-${effectsSize}-${n}-reduced`]);
if (sized && !['1920x1080', '1280x800', ...(shellMode ? ['800x600'] : []), ...(detailsMode || postplayMode ? ['2560x1080'] : []), ...(postplayMode || homeFitMode ? ['3440x1440'] : []), ...(homeFitMode ? ['3840x2160'] : [])].includes(effectsSize)) throw new Error('PREXU_JOURNEY_EFFECTS_SIZE');
const SHELL_SEARCH_SHOTS = [...['white', 'dark'].flatMap(h => ['full', 'reduced'].flatMap(l => [`${h}-${l}-idle`, `${h}-${l}-active`])), 'typed', 'home-suggestions', 'results', 'results-typed'].map(name => `search-${effectsSize}-${name}`);
const SHELL_SHOTS = shellActivity ? ['activity-ring-closed', 'activity-ring-open'].map(name => `shell-${effectsSize}-${name}`) : shellSearch ? SHELL_SEARCH_SHOTS : (detailsMode ? DETAILS_SHOTS : postplayMode ? (skipstackMode ? SKIPSTACK_SHOTS : POSTPLAY_SHOTS) : playerchromeMode ? (scrubMode ? SCRUB_SHOTS : playerInvMode ? PINV_SHOTS : PLAYERCHROME_SHOTS) : screensMode ? SCREENS_SHOTS : homeFitMode ? ['fit-top', 'fit-end'] : inventoryMode ? INVENTORY_SHOTS : homeMode ? [...HOME_SCREENS.flatMap(n => [`${n}-full`, `${n}-reduced`]), ...HERO_TEXT_SHOTS, 'home-continue-hover', 'home-continue-menu', 'library-small', 'library-large'] : shellExtra ? ['signin-copied', 'signin-cancelled', 'section-menu', 'update-badge', 'downloads-badge', 'offline-recovered'] : ['signin-system', 'signin-full', 'signin-reduced', 'home-full', 'watch-together-open', 'home-reduced', 'rail-expanded', 'account-menu', 'activity-panel', 'empty-full', 'empty-reduced', 'error-full', 'error-reduced', 'keyboard-focus', 'library-full', 'rail-scrolled']).map(name => `shell-${effectsSize}-${name}`);
const SHELL_JOURNEYS = shellActivity ? ACTIVITY_JOURNEYS : shellSearch ? ['shell-search-readability', 'shell-search-activation', 'shell-search-results'] : detailsMode ? [...DETAILS_PAGES, ...DETAILS_STEPS].map(n => `details-${n}`) : postplayMode ? (skipstackMode ? SKIPSTACK_JOURNEYS : ['postplay-start', 'postplay-shown', 'postplay-full', 'postplay-reduced', 'postplay-light', 'postplay-keys']) : playerchromeMode ? (scrubMode ? SCRUB_JOURNEYS : playerInvMode ? PINV_JOURNEYS : ['playerchrome-full', 'playerchrome-scrub', 'playerchrome-reduced', 'playerchrome-light', 'playerchrome-perf', 'playerchrome-episode']) : screensMode ? ['screens-settings-effects', 'screens-settings-controls', 'screens-settings', 'screens-parental', 'screens-search', 'screens-downloads', 'screens-requests', ...(process.env.PREXU_JOURNEY_ACTOR_RELAY_URL ? ['screens-request-submit'] : [])] : inventoryMode ? ['inv-hero', 'inv-cards', 'inv-settings', 'inv-library', 'inv-collections', 'inv-playlists', 'inv-history'] : homeFitMode ? ['home-fit-top', 'home-fit-rows'] : homeMode ? ['home-top', 'home-continue-menu', 'home-rows', 'home-library', 'home-poster-size', 'home-collections', 'home-playlists', 'home-history'] : shellExtra ? ['shell-signin-copy', 'shell-signin-cancel', 'shell-section-menu', ...(expectUpdate ? ['shell-update-badge'] : []), 'shell-downloads-badge', 'shell-offline-banner', 'shell-offline-recovered'] : ['shell-signin', 'shell-home', 'shell-rail-expanded', 'shell-account-menu', 'shell-activity-panel', 'shell-empty-state', 'shell-error-state', 'shell-keyboard', 'shell-library', 'shell-signout'];
let heldPinUrl, proxyCut = false, gate;
const SHELL_KEYS = ['Tab', 'shift+Tab', 'Return', 'Escape', ...(shellSearch ? ['ctrl+k', 'q', 'a', 'ctrl+a', 'space', 's', 'e', 'Down'] : []), ...(inventoryMode ? ['Up', 'Down', 'Left', 'Right', 'space'] : []), ...(screensMode ? ['Up'] : []), ...(playerInvMode ? PINV_KEYS : [])];
const SIDEBAR_SHOTS = ['1-fresh-collapsed', '1-expanded-by-click', '2-expanded-after-restart', '2-collapsed-by-click', '3-collapsed-after-restart'].map(name => `sidebar-${effectsSize}-${name}`);
const EFFECTS_SHOTS = ['auto-switched-message', 'full-home', 'full-library', 'full-detail', 'reduced-home', 'reduced-library', 'reduced-detail'].map(name => `effects-${effectsSize}-${name}`);
let effectsReport;
// The debug binary loads its devUrl; a binary built with another devUrl port
// (TAURI_CONFIG) can run beside another agent's journey that holds 1420.
const vitePort = Number(process.env.PREXU_JOURNEY_PORT || 1420);
if (!Number.isInteger(vitePort) || vitePort < 1024 || vitePort > 65535) throw new Error('PREXU_JOURNEY_PORT');
const CONTROLS_SHOTS = ['1-speed-popup-open', '2-speed-1.25-picked', '3-hidden-after-mouse-pick', '4-speed-1-picked-keyboard', '5-hidden-after-keyboard-pick', '6-other-app-focused', '7-hidden-after-window-blur'];
const CONTROLS_KEYS = ['Down', 'Up', 'Return', 'space'];
let scrollMetrics;
let displayNumber;
const rows = [];
const watchComparisons = [];
const diagnostics = [];
let restoreCheck;
const add = (journey, status) => { const reason = status === 'UNSUPPORTED' ? 'QA fixture is too short for the 60-second resume threshold' : status === 'SKIP' ? 'Pending second account: PREXU_QA_PLEX_GUEST_AUTH is not provisioned' : status === 'NOT_RUN' ? 'Required scenario did not complete' : undefined; rows.push({ journey, status, ...(reason ? { reason } : {}) }); if (process.env.PREXU_JOURNEY_PROGRESS === '1') process.stderr.write(`${journey}: ${status}\n`); };
const token = process.env.PREXU_QA_PLEX_AUTH;
const appPath = resolve(process.env.PREXU_JOURNEY_APP || 'src-tauri/target/debug/prexu');
let applicationSha256;
let server, baseline, watchComparison, appClient;
let serviceContended = false;
let root, vite, app, xvfb, stage = 'prerequisites';
let finish, restartApp;
let restarted = false, ending = false, restartCount = 0;
const completed = new Promise(resolve => { finish = resolve; });
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => finish('interrupted'));
const children = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function child(command, args, env) {
  const process = spawn(command, args, { env, detached: true, stdio: 'ignore' });
  children.push(process);
  process.on('error', () => finish('child-start'));
  return process;
}
/** RSS of the app's process tree from /proc: WebKitWebProcess alone (current
 *  and high-water mark) and the whole tree, in MiB. */
async function appMemory() {
  const { readdir } = await import('node:fs/promises');
  const procs = new Map();
  for (const pid of (await readdir('/proc')).filter(name => /^\d+$/.test(name))) {
    try {
      const status = await readFile(`/proc/${pid}/status`, 'utf8');
      const field = name => Number(status.match(new RegExp(`^${name}:\\s+(\\S+)`, 'm'))?.[1] || 0);
      procs.set(Number(pid), { ppid: field('PPid'), name: status.match(/^Name:\s+(.*)$/m)?.[1] || '', rss: field('VmRSS'), hwm: field('VmHWM') });
    } catch { /* Exited while scanning. */ }
  }
  const tree = new Set(app?.pid ? [app.pid] : []);
  for (let grown = true; grown;) {
    grown = false;
    for (const [pid, p] of procs) if (!tree.has(pid) && tree.has(p.ppid)) { tree.add(pid); grown = true; }
  }
  let webRss = 0, webPeak = 0, treeRss = 0;
  for (const pid of tree) {
    const p = procs.get(pid);
    if (!p) continue;
    treeRss += p.rss;
    if (p.name.startsWith('WebKitWebProces')) { webRss += p.rss; webPeak += p.hwm; }
  }
  const mb = kb => Math.round(kb / 1024);
  return { webRssMB: mb(webRss), webPeakMB: mb(webPeak), treeRssMB: mb(treeRss) };
}
/** Context switches of the app's `mpv-event-pump` thread(s): how often the
 *  pump woke. Used by the perf slice to record pump wake-ups while paused. */
async function pumpSwitches() {
  const { readdir } = await import('node:fs/promises');
  let total = 0, threads = 0;
  for (const pid of (await readdir('/proc')).filter(name => /^\d+$/.test(name))) {
    try {
      for (const tid of await readdir(`/proc/${pid}/task`)) {
        const status = await readFile(`/proc/${pid}/task/${tid}/status`, 'utf8');
        if (!/^Name:\s+mpv-event-pump$/m.test(status) || !/^Tgid:\s+/m.test(status)) continue;
        if (Number(status.match(/^Tgid:\s+(\d+)/m)[1]) !== Number(pid)) continue;
        total += Number(status.match(/^voluntary_ctxt_switches:\s+(\d+)/m)?.[1] || 0) +
          Number(status.match(/^nonvoluntary_ctxt_switches:\s+(\d+)/m)?.[1] || 0);
        threads++;
      }
    } catch { /* Exited while scanning. */ }
  }
  return { switches: total, threads };
}
async function request(url, options = {}) {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Accept: 'application/json', 'X-Plex-Token': token,
      'X-Plex-Client-Identifier': 'prexu-native-journeys', ...options.headers } });
  if (!response.ok) throw new Error(`service-${response.status}`);
  return response;
}
async function serviceIsExclusive() {
  const data = await (await request(`${server.uri}/status/sessions`, { headers: { 'X-Plex-Token': server.token } })).json();
  const other = (data.MediaContainer.Metadata || []).some(item => item.Player?.state !== 'stopped' && item.Player?.machineIdentifier !== appClient);
  serviceContended ||= other;
  return !other && !serviceContended;
}

try {
  if (process.env.DEBUG || !token || process.platform !== 'linux' || ((cleanupMode || queueMode || storageMode || effectsLike) && !process.env.PREXU_JOURNEY_SCREENSHOTS)) throw new Error('prerequisites');
  const hash = createHash('sha256');
  // A debug binary loads the devUrl baked in at build time. If that port is not
  // this launcher's, the app attaches to whatever Vite holds it -- possibly
  // another agent's journey and driver -- so refuse the mismatch up front.
  const devPorts = new Set();
  let carry = '';
  for await (const chunk of createReadStream(appPath)) {
    hash.update(chunk);
    const text = carry + chunk.toString('latin1');
    for (const m of text.matchAll(/http:\/\/localhost:(\d{4,5})\b/g)) devPorts.add(Number(m[1]));
    carry = text.slice(-32);
  }
  applicationSha256 = hash.digest('hex');
  stage = 'dev-url-port';
  if (devPorts.size && !devPorts.has(vitePort)) throw new Error('dev-url-port');
  // Refuse accounts with other servers: normal native discovery must stay QA-only.
  stage = 'qa-account-scope';
  const resources = await (await request('https://plex.tv/api/v2/resources?includeHttps=1')).json();
  const servers = resources.filter(r => r.provides.split(',').includes('server'));
  if (servers.length !== 1 || servers[0].name !== 'Prexu QA Test Server') throw new Error('scope');
  if (inviteMode) {
    stage = 'qa-guest-identity';
    const guestToken = process.env.PREXU_QA_PLEX_GUEST_AUTH;
    if (!guestToken || guestToken === token) throw new Error('guest');
    inviteGuest = (await (await request('https://plex.tv/api/v2/user', { headers: { 'X-Plex-Token': guestToken } })).json()).username || '';
    if (!/^[\w.@+-]{1,64}$/.test(inviteGuest)) throw new Error('guest');
  }
  stage = 'qa-fixture';
  for (const connection of servers[0].connections) {
    try {
      const uri = new URL(connection.uri);
      if (!['http:', 'https:'].includes(uri.protocol) || uri.username || uri.password) continue;
      const candidate = { uri: uri.origin, token: servers[0].accessToken };
      const data = await (await request(`${candidate.uri}/library/metadata/${fixtureKey}`, { headers: { 'X-Plex-Token': candidate.token } })).json();
      const item = data.MediaContainer.Metadata?.[0];
      if (item?.title !== fixtureTitle || item.duration < 30000 || item.duration >= 120000) continue;
      server = candidate;
      baseline = { offset: item.viewOffset || 0, duration: item.duration, watched: Boolean(item.viewCount) };
      break;
    } catch { /* Only the named QA resource's connections are eligible. */ }
  }
  if (!server) throw new Error('fixture');
  stage = 'qa-service-idle';
  const sessions = await (await request(`${server.uri}/status/sessions`, { headers: { 'X-Plex-Token': server.token } })).json();
  if ((sessions.MediaContainer.Metadata || []).some(item => item.Player?.state !== 'stopped')) {
    // Do not restore or otherwise mutate a fixture owned by another session.
    server = undefined;
    baseline = undefined;
    throw new Error('busy');
  }
  stage = 'qa-fixture-state';
  if (!upNextMode && !cleanupMode && !searchMode && !actorMode && !effectsLike && !perfMode && !starvationMode && !popoutResizeMode && !endExitMode && !queueMode && !storageMode && !offlineOnly && !syncMode && !baseline.watched) { server = undefined; baseline = undefined; throw new Error('fixture-state'); }
  if (syncMode) {
    // The sync is only observable on an unwatched fixture; cleanup puts baseline.watched back.
    stage = 'qa-sync-unwatch';
    if (baseline.watched) await request(`${server.uri}/:/unscrobble?identifier=com.plexapp.plugins.library&key=${fixtureKey}`, { headers: { 'X-Plex-Token': server.token } });
    const data = await (await request(`${server.uri}/library/metadata/${fixtureKey}`, { headers: { 'X-Plex-Token': server.token } })).json();
    if (data.MediaContainer.Metadata?.[0]?.viewCount) throw new Error('fixture-state');
  }
  if (moveMode) {
    stage = 'qa-download-fixtures';
    queueFixtures = [];
    for (const [key, title] of [['13', 'Prexu QA Lossless Surround'], ['3', 'Prexu QA Surround']]) {
      const data = await (await request(`${server.uri}/library/metadata/${key}`, { headers: { 'X-Plex-Token': server.token } })).json();
      const item = data.MediaContainer.Metadata?.[0];
      if (item?.title !== title || item.type !== 'movie' || !(item.Media?.[0]?.Part?.[0]?.size > 50000000)) throw new Error('fixtures');
      queueFixtures.push({ key, title });
    }
  }
  if (storageMode || (queueMode && !moveMode) || shellExtra || upNextMode) {
    stage = queueMode ? 'qa-download-fixtures' : 'qa-storage-fixtures';
    const data = await (await request(`${server.uri}/library/metadata/17/allLeaves`, { headers: { 'X-Plex-Token': server.token } })).json();
    const episodes = data.MediaContainer.Metadata || [];
    queueFixtures = episodes.filter(item => item.grandparentTitle === 'Prexu QA Seasons' && item.parentIndex === 1 && [1, 2].includes(item.index))
      .sort((a, b) => a.index - b.index).map(item => ({ key: item.ratingKey, title: item.title, seasonKey: item.parentRatingKey, offset: item.viewOffset || 0, watched: Boolean(item.viewCount) }));
    if (queueFixtures.length !== 2 || !queueFixtures[0].seasonKey) throw new Error('fixtures');
  }
  if (posterMode) {
    // Rating key -> title number, so the proxy log (keys only) can be compared with the screen.
    const sections = await (await request(`${server.uri}/library/sections`, { headers: { 'X-Plex-Token': server.token } })).json();
    const section = sections.MediaContainer.Directory.find(d => d.title === 'Prexu QA Detail');
    if (!section) throw new Error('fixtures');
    const all = await (await request(`${server.uri}/library/sections/${section.key}/all`, { headers: { 'X-Plex-Token': server.token } })).json();
    posterNumbers = new Map((all.MediaContainer.Metadata || []).map(m => [m.ratingKey, Number(/(\d+)/.exec(m.title)?.[1])]));
    if (posterNumbers.size < 2000) throw new Error('fixtures');
  }
  if ((queueMode && !moveMode) || shellExtra || posterMode || syncMode) {
    // Real QA bytes, bounded to a repeatable speed so Pause can interrupt a
    // nonempty transfer. No metadata, file contents, or download state is seeded.
    queueProxy = await downloadProxy({ uri: server.uri, token: server.token, onResume: offset => resumedRanges.push(offset), ...(syncMode ? { onRequest: path => { if (/^\/(:|video|status|library\/metadata\/\d+$)/.test(path)) proxyLog.push([Date.now(), path.replace(/\d{3,}/g, 'N')]); } } : {}),
      origins: [`http://localhost:${vitePort}`, `http://127.0.0.1:${vitePort}`], ...(shellExtra ? { delayMs: 250 } : dlScreens ? { delayMs: 60 } : {}), ...(posterMode ? { photoDelayMs: posterDelayMs, onPhoto: e => posterEvents.push(e) } : {}) });
    queueProxyUrl = queueProxy.url;
  }
  root = await mkdtemp(`${tmpdir()}/prexu-native-journey-`);
  await mkdir(`${root}/bin`);
  const nonce = randomBytes(24).toString('hex');
  const endpoint = `/__journey/${nonce}`;
  let linked = false;
  stage = 'vite-start';
  vite = await createServer({ logLevel: 'silent', server: { host: '127.0.0.1', port: vitePort, strictPort: true, open: false }, plugins: [{
    name: 'isolated-native-journey',
    transformIndexHtml() { return [{ tag: 'script', attrs: { type: 'module', src: `${endpoint}/driver.js` }, injectTo: 'body' }]; },
    configureServer(viteServer) {
      // PREXU_JOURNEY_DIST=<dir>: serve that production build (`vite build`)
      // as the app, with the driver injected; only the driver's own imports go
      // through the dev transform. Measures the release bundle (BAD-686).
      if (distRoot) viteServer.middlewares.use(async (req, res, next) => {
        const path = decodeURIComponent((req.url || '/').split('?')[0]);
        if (path === '/' || path === '/index.html') {
          res.setHeader('Content-Type', 'text/html');
          res.end((await readFile(`${distRoot}/index.html`, 'utf8')).replace('</body>', `<script type="module" src="${endpoint}/driver.js"></script></body>`));
          return;
        }
        if (/^\/(src|@|node_modules|__)/.test(path)) return next();
        const file = resolve(distRoot, `.${path}`);
        if (!file.startsWith(`${distRoot}/`)) return next();
        try {
          const body = await readFile(file);
          const types = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', json: 'application/json', woff2: 'font/woff2', woff: 'font/woff', ico: 'image/x-icon' };
          res.setHeader('Content-Type', types[file.split('.').pop()] || 'application/octet-stream');
          res.end(body);
        } catch { next(); }
      });
      viteServer.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith(endpoint)) return next();
        try {
          if (req.url === `${endpoint}/driver.js` && req.method === 'GET') {
            res.setHeader('Content-Type', 'text/javascript');
            res.end((await readFile(new URL(wakeMode ? './wake-driver.js' : syncMode ? './offline-sync-driver.js' : shellActivity ? './activity-ring-driver.js' : endExitMode ? './end-exit-driver.js' : popoutResizeMode ? './popout-resize-driver.js' : upNextMode ? './up-next-driver.js' : mixedMode ? './mixed-session-driver.js' : shellSearch ? './shell-search-driver.js' : shellExtra ? './shell-extra-driver.js' : detailsMode ? './details-driver.js' : postplayMode ? (skipstackMode ? './skipstack-driver.js' : './postplay-driver.js') : playerchromeMode ? (scrubMode ? './scrub-preview-driver.js' : playerInvMode ? './player-inventory-driver.js' : './playerchrome-driver.js') : screensMode ? './screens-driver.js' : homeFitMode ? './home-fit-driver.js' : inventoryMode ? './home-inventory-driver.js' : homeMode ? './home-driver.js' : shellMode ? './shell-driver.js' : sidebarMode ? './sidebar-persist-driver.js' : effectsMode ? './effects-driver.js' : controlsMode ? './controls-autohide-driver.js' : actorMode ? (matchMergeMode ? './match-merge-driver.js' : fixMatchMode ? './fix-match-driver.js' : inviteMode ? './invite-picker-driver.js' : timingMode ? './detail-timing-driver.js' : seasonCastMode ? './season-cast-driver.js' : './actor-driver.js') : scrollMode ? (cacheSweepMode ? './cache-sweep-driver.js' : homeRecentMode ? (homeBurstMode ? './home-burst-driver.js' : './home-recent-driver.js') : gridMode ? (posterMode ? './poster-priority-driver.js' : './grid-memory-driver.js') : './scroll-restore-driver.js') : cleanupMode ? './download-cleanup-driver.js' : searchMode ? './search-selection-driver.js' : moveMode ? './download-move-driver.js' : storageMode ? './download-storage-driver.js' : starvationMode ? './starvation-driver.js' : perfMode ? './perf-driver.js' : pausedMode ? './paused-load-driver.js' : queueMode ? './download-queue-driver.js' : './native-driver.js', import.meta.url), 'utf8')).replace('__WAKE_HTML5__', JSON.stringify(process.env.PREXU_JOURNEY_WAKE_HTML5 === '1')).replace('__QUEUE_PROXY__', JSON.stringify(queueProxyUrl)).replace('__MOVE_DIRECTORY__', JSON.stringify(`${root}/moved`)).replace('__JOURNEY_ENDPOINT__', JSON.stringify(endpoint)).replace('__PERF_TRANSCODE__', JSON.stringify(process.env.PREXU_JOURNEY_PERF_TRANSCODE === '1')).replace('__POPOUT_FIXTURE__', JSON.stringify(/^\d+$/.test(process.env.PREXU_JOURNEY_POPOUT_FIXTURE || '') ? process.env.PREXU_JOURNEY_POPOUT_FIXTURE : '3')).replace('__ACTOR_DETAILS_ONLY__', JSON.stringify(process.env.PREXU_JOURNEY_ACTOR_DETAILS_ONLY === '1')).replace('__ACTOR_RELAY__', JSON.stringify(process.env.PREXU_JOURNEY_ACTOR_RELAY_URL || '')).replace('__INVITE_GUEST__', JSON.stringify(inviteGuest)).replace('__TIMING_RELAY__', JSON.stringify(process.env.PREXU_JOURNEY_TIMING_RELAY || '')).replace('__QUEUE_FIXTURES__', JSON.stringify(queueFixtures)).replace('__JOURNEY_BASELINE__', JSON.stringify(baseline)).replace('__JOURNEY_OFFLINE_ONLY__', JSON.stringify(offlineOnly)).replace('__JOURNEY_QUEUE_ONLY__', JSON.stringify(queueOnly)).replace('__JOURNEY_RESTARTED__', JSON.stringify(restarted)).replace('__JOURNEY_RESTART_COUNT__', JSON.stringify(restartCount)).replace('__GRID_SCROLL_MS__', JSON.stringify(gridScrollMs)).replace('__GRID_EXPERIMENT__', JSON.stringify(process.env.PREXU_JOURNEY_GRID_EXPERIMENT || '')).replace('__SCROLL_SECTION__', JSON.stringify(process.env.PREXU_JOURNEY_SCROLL_SECTION || 'movie')).replace('__EFFECTS_SIZE__', JSON.stringify(effectsSize)).replace('__PLAYER_FULLSCREEN_ONLY__', JSON.stringify(fullscreenOnly)).replace('__DL_SCREENS__', JSON.stringify(dlScreens)).replace('__SEARCH_BASELINE__', JSON.stringify(shellSearchBaseline)).replace('__EXPECT_UPDATE__', JSON.stringify(expectUpdate)).replace('__MIXED_SECONDS__', JSON.stringify(mixedSeconds)).replace('__MIXED_DETAILS__', JSON.stringify(mixedDetails)));
            return;
          }
          if (req.method !== 'POST') throw new Error('method');
          let body = '', reply = 'ok';
          for await (const chunk of req) { body += chunk; if (body.length > (perfMode || starvationMode || popoutResizeMode || endExitMode || effectsLike || posterMode || fixMatchMode ? 65536 : 4096)) throw new Error('size'); }
          if (wakeMode && req.url === `${endpoint}/wake-capture`) {
            if (!['wake-playing','wake-paused'].includes(body)) throw new Error('event');
            if (process.env.PREXU_JOURNEY_SCREENSHOTS) {
              await mkdir(process.env.PREXU_JOURNEY_SCREENSHOTS, { recursive: true });
              const shot = spawnSync('import', ['-display', `:${displayNumber}`, '-window', 'root', resolve(process.env.PREXU_JOURNEY_SCREENSHOTS, `${body}.png`)], { stdio: 'ignore', timeout: 10000 });
              if (shot.status !== 0) throw new Error('event');
            }
            res.end('ok'); return;
          }
          if (wakeMode && req.url === `${endpoint}/wake-close`) {
            res.end('ok');
            const xenv = { PATH: process.env.PATH, DISPLAY: `:${displayNumber}` };
            const wid = spawnSync('xdotool', ['search', '--onlyvisible', '--name', '^Prexu$'], { env: xenv, encoding: 'utf8', timeout: 1000 }).stdout?.trim().split('\n').at(-1);
            if (!/^\d+$/.test(wid || '')) throw new Error('event');
            spawnSync('/usr/bin/python3', [resolve('scripts/real-journeys/wake-close.py'), wid], { env: xenv, timeout: 1000 });
            return;
          }
          if (wakeMode && req.url === `${endpoint}/wake-diagnostic`) {
            const input = JSON.parse(body);
            if (Object.keys(input).sort().join(',') !== 'ended,error,events,paused,ready,seeking,time' ||
                ['ended','paused','seeking'].some(k => typeof input[k] !== 'boolean') ||
                ['error','ready','time'].some(k => !Number.isFinite(input[k])) || !Array.isArray(input.events) || input.events.some(e => !['play','playing','pause','seeking','seeked','waiting','ended','error'].includes(e))) throw new Error('event');
            diagnostics.push(input); res.end('ok'); return;
          }
          if (wakeMode && req.url === `${endpoint}/wake-state`) {
            res.setHeader('Content-Type', 'application/json');
            res.end(await readFile(`${root}/wake.json`, 'utf8')); return;
          }
          if (req.url === `${endpoint}/open`) {
            if (moveMode && body === `${root}/moved/Prexu`) {
              add('download-move-open-folder', 'PASS'); res.end('ok'); return;
            }
            if (linked) throw new Error('duplicate');
            const code = pinCode(body);
            appClient = new URLSearchParams(new URL(body).hash.slice(2)).get('clientID');
            if (!appClient || !/^[a-zA-Z0-9_-]{1,128}$/.test(appClient)) throw new Error('pin');
            if (shellExtra && !heldPinUrl) {
              // First attempt: the browser "opens" but nobody signs in, so the
              // user can copy the link and cancel. The PIN is never linked.
              heldPinUrl = body;
              res.end('ok'); return;
            }
            await request('https://plex.tv/api/v2/pins/link', { method: 'PUT',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Plex-Product': 'Plex Web' }, body: new URLSearchParams({ code }) });
            linked = true;
            if (queueMode || storageMode) add('download-pin-linked', 'PASS');
          } else if (moveMode && req.url === `${endpoint}/choose-folder`) {
            await mkdir(`${root}/moved`, { recursive: true });
            await sleep(1500);
            const env = { ...process.env, DISPLAY: `:${displayNumber}` };
            const dialog = spawnSync('xdotool', ['search', '--onlyvisible', '--name', '^Choose an empty folder for downloads$'], { env, encoding: 'utf8', timeout: 5000 }).stdout?.trim().split('\n').at(-1);
            if (!/^\d+$/.test(dialog || '')) throw new Error('event');
            spawnSync('xdotool', ['windowfocus', dialog], { env, stdio: 'ignore', timeout: 5000 });
            // GTK's Recent view does not accept an empty typed folder reliably.
            // Home is the isolated profile; select its existing moved folder.
            for (const args of [['key', 'alt+Home'], ['key', 'ctrl+l'], ['type', '--clearmodifiers', `${root}/moved`]]) {
              if (spawnSync('xdotool', args, { env, stdio: 'ignore', timeout: 5000 }).status !== 0) throw new Error('event');
              await sleep(500);
            }
            spawnSync('xdotool', ['key', 'Return'], { env, stdio: 'ignore', timeout: 5000 });
            await sleep(1000);
            spawnSync('xdotool', ['key', 'alt+o'], { env, stdio: 'ignore', timeout: 5000 });
          } else if (req.url === `${endpoint}/restart`) {
            if (!linked || !restartApp || restartCount >= (cleanupMode || sidebarMode ? 2 : 1) || !rows.some(row => ['sidebar-collapse-saved', 'sidebar-expand-saved', 'offline-sync-settings', 'upnext-episode-queue', 'effects-notice-once', 'native-download', 'download-queue-reordered', 'cleanup-current-session-on', 'cleanup-current-session-off'].includes(row.journey) && row.status === 'PASS')) throw new Error('event');
            const restart = restartApp;
            restartCount++;
            res.end('ok');
            await restart();
            return;
          } else if (req.url === `${endpoint}/diagnostic`) {
            const input = JSON.parse(body);
            if (!['native-login', 'native-queue-start', 'native-queue-eof', 'native-queue-postplay', 'native-offline', 'native-offline-missing-file'].includes(input.stage) ||
                !Number.isFinite(input.time) || input.time < 0 || input.time > 130 ||
                Object.keys(input).sort().join(',') !== 'errorWords,invalidUrl,loadFailed,missing,nativeError,noMedia,offlineEndpointSelected,retry,scheme,stage,time' ||
                ['retry','missing','scheme','noMedia','loadFailed','invalidUrl','offlineEndpointSelected'].some(key => typeof input[key] !== 'boolean')) throw new Error('event');
            if (!Array.isArray(input.errorWords) || input.errorWords.some(word => !['mpv','file','invalid','permission','denied','download','resolve','stream','load','format','argument','fetch','network','http','empty','scheme','protocol','channel','closed','ipc','undefined','null','cannot','video','media','abort','timeout','connection','refused','failed','error'].includes(word))) throw new Error('event');
            if (!/^Raw\(-?\d+\)$/.test(input.nativeError) && !['none','other','InvalidUtf8','Null'].includes(input.nativeError)) throw new Error('event');
            diagnostics.push(input);
          } else if (req.url === `${endpoint}/watch`) {
            if (!await serviceIsExclusive()) throw new Error('service-busy');
            const data = await (await request(`${server.uri}/library/metadata/${fixtureKey}`, { headers: { 'X-Plex-Token': server.token } })).json();
            const item = data.MediaContainer.Metadata?.[0];
            if (item?.title !== fixtureTitle) throw new Error('event');
            res.setHeader('Content-Type', 'application/json');
            const input = JSON.parse(body);
            if (!Number.isFinite(input.expectedMs) || input.expectedMs < 0 || input.expectedMs > 120000) throw new Error('event');
            watchComparison = { expectedMs: input.expectedMs, observedMs: item.viewOffset || 0, watched: Boolean(item.viewCount) };
            if (watchComparisons.length < 20 && JSON.stringify(watchComparisons.at(-1)) !== JSON.stringify(watchComparison)) watchComparisons.push(watchComparison);
            res.end(JSON.stringify({ offset: item.viewOffset || 0, watched: Boolean(item.viewCount) }));
            return;
          } else if ((controlsMode || shellMode || sidebarMode) && req.url === `${endpoint}/input`) {
            // Real X input on the private display only, from a fixed action set.
            const input = JSON.parse(body);
            if (!Number.isInteger(input.x) || !Number.isInteger(input.y) || input.x < 0 || input.y < 0 || input.x > 4000 || input.y > 4000) throw new Error('event');
            const env = { PATH: process.env.PATH, DISPLAY: `:${displayNumber}` };
            const xdo = args => { if (spawnSync('xdotool', args, { env, stdio: 'ignore', timeout: 3000 }).status !== 0) throw new Error('event'); };
            const find = args => spawnSync('xdotool', ['search', '--onlyvisible', ...args], { env, encoding: 'utf8', timeout: 1000 }).stdout?.trim().split('\n').at(-1);
            const win = find(['--name', '^Prexu$']);
            if (!/^\d+$/.test(win || '')) throw new Error('event');
            if (input.action === 'move') xdo(['mousemove', '--window', win, String(input.x), String(input.y)]);
            else if (input.action === 'click') { xdo(['mousemove', '--window', win, String(input.x), String(input.y)]); xdo(['click', '1']); }
            else if (input.action === 'wheel' && shellMode) { xdo(['mousemove', '--window', win, String(input.x), String(input.y)]); xdo(['click', '5']); }
            else if (input.action === 'dblclick' && playerInvMode) { xdo(['mousemove', '--window', win, String(input.x), String(input.y)]); xdo(['click', '--repeat', '2', '--delay', '80', '1']); }
            else if (input.action === 'rightclick' && shellMode) { xdo(['mousemove', '--window', win, String(input.x), String(input.y)]); xdo(['click', '3']); }
            else if (input.action === 'type' && inventoryMode && typeof input.text === 'string' && /^[A-Za-z0-9 ]{1,40}$/.test(input.text)) xdo(['type', '--delay', '40', input.text]);
            else if (input.action === 'key' && (shellMode ? SHELL_KEYS : CONTROLS_KEYS).includes(input.key)) xdo(['key', input.key]);
            else if (input.action === 'blur') {
              // Another X client takes the pointer and the input focus.
              const other = find(['--class', 'Xmessage']);
              if (!/^\d+$/.test(other || '')) throw new Error('event');
              xdo(['mousemove', '--window', other, '20', '10']);
              xdo(['windowfocus', other]);
            } else throw new Error('event');
          } else if (mixedMode && req.url === `${endpoint}/ready`) {
            if (!app?.pid) throw new Error('event');
            if (process.env.PREXU_JOURNEY_PIDFILE) await writeFile(process.env.PREXU_JOURNEY_PIDFILE, `${app.pid}\n`, { mode: 0o600 });
          } else if (mixedMode && (req.url === `${endpoint}/stats` || req.url === `${endpoint}/summary`)) {
            const input = JSON.parse(body);
            const numeric = v => typeof v === 'number' && Number.isFinite(v);
            const ok = req.url.endsWith('/stats') ? input && Object.values(input).every(numeric)
              : input && numeric(input.cycles) && numeric(input.errors) && numeric(input.plays) && Object.entries(input.failedSteps || {}).every(([k, v]) => /^[a-z-]{1,20}$/.test(k) && numeric(v))
                && Object.entries(input.failReasons || {}).every(([k, v]) => /^[a-z-]{1,20}:[a-z0-9-]{1,30}$/.test(k) && numeric(v))
                && Array.isArray(input.failures ?? []) && (input.failures ?? []).length <= 12 && JSON.stringify(input.failures ?? []).length <= 40000;
            if (!ok) throw new Error('event');
            if (req.url.endsWith('/summary')) mixedSummary = input;
            else if (process.env.PREXU_JOURNEY_STATS) { const { appendFile } = await import('node:fs/promises'); await appendFile(process.env.PREXU_JOURNEY_STATS, JSON.stringify(input) + '\n', { mode: 0o600 }); }
          } else if (shellExtra && req.url === `${endpoint}/clipboard`) {
            // Read the X CLIPBOARD selection the app owns; report only whether
            // it is the held PIN URL, never the URL itself.
            if (!heldPinUrl || linked) throw new Error('event');
            const read = spawnSync('python3', ['-I', '-c', "import gi\ngi.require_version('Gtk','3.0')\nfrom gi.repository import Gtk, Gdk\nimport sys\nt=Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD).wait_for_text()\nsys.stdout.write(t or '')"],
              { env: { PATH: process.env.PATH, DISPLAY: `:${displayNumber}` }, encoding: 'utf8', timeout: 10000 });
            const text = read.status === 0 ? read.stdout : '';
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ matches: text === heldPinUrl, length: text.length }));
            return;
          } else if ((shellExtra || syncMode) && req.url === `${endpoint}/cut`) {
            // Stop reaching the server: the run-owned route closes and refuses.
            if (!queueProxy || proxyCut) throw new Error('event');
            proxyCut = true;
            if (syncMode) proxyLog.push([Date.now(), 'CUT']);
            // The banner can last well under a second when discovery finds
            // another route, so record the screen from the cut onwards.
            if (shellExtra && process.env.PREXU_JOURNEY_SCREENSHOTS) child('ffmpeg', ['-loglevel', 'error', '-f', 'x11grab', '-framerate', '20', '-video_size', effectsSize, '-i', `:${displayNumber}`, '-t', '15', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', resolve(process.env.PREXU_JOURNEY_SCREENSHOTS, `shell-${effectsSize}-offline-cut.mkv`)], { PATH: process.env.PATH });
            await sleep(500);
            gate?.cut();
            await queueProxy.close();
          } else if (syncMode && req.url === `${endpoint}/restore`) {
            // The same address answers again: the route is back, nothing else changes.
            if (!proxyCut) throw new Error('event');
            await queueProxy.reopen();
            gate?.restore();
            proxyLog.push([Date.now(), 'RESTORE']);
            proxyCut = false;
          } else if (syncMode && /^\/mark-(play|eof)$/.test(req.url.slice(endpoint.length))) {
            proxyLog.push([Date.now(), req.url.slice(endpoint.length + 1)]);
          } else if (syncMode && (req.url === `${endpoint}/live-yes` || req.url === `${endpoint}/live-no`)) {
            syncLive = req.url.endsWith('/live-yes');
          } else if (shellActivity && req.url === `${endpoint}/ring`) {
            // One crop of the ring straight from the X screen; no paint nudge,
            // so a ring the compositor stopped repainting shows as identical crops.
            const input = JSON.parse(body);
            if (!/^[a-z0-9-]{1,40}$/.test(input.name || '') || ![input.x, input.y, input.w, input.h].every(n => Number.isInteger(n) && n >= 0 && n <= 4000) || !displayNumber || !process.env.PREXU_JOURNEY_SCREENSHOTS) throw new Error('event');
            await mkdir(resolve(process.env.PREXU_JOURNEY_SCREENSHOTS, 'ring'), { recursive: true });
            const file = resolve(process.env.PREXU_JOURNEY_SCREENSHOTS, 'ring', `${input.name}.png`);
            const grab = spawnSync('import', ['-display', `:${displayNumber}`, '-window', 'root', '-crop', `${input.w}x${input.h}+${input.x}+${input.y}`, '+repage', file], { stdio: 'ignore', timeout: 10000 });
            if (grab.status !== 0) throw new Error('event');
            const pixels = spawnSync('convert', [file, 'rgba:-'], { timeout: 10000, maxBuffer: 1 << 24 });
            if (pixels.status !== 0) throw new Error('event');
            reply = createHash('sha256').update(pixels.stdout).digest('hex').slice(0, 16);
          } else if (fixMatchMode && req.url === `${endpoint}/fixmatch`) {
            // Titles, years, cast names, hosts and sizes only; no URLs or tokens.
            const input = JSON.parse(body);
            if (!input || typeof input !== 'object' || Array.isArray(input) || JSON.stringify(input).length > 100000) throw new Error('event');
            fixMatchReport = input;
          } else if (inviteMode && req.url === `${endpoint}/invite`) {
            // Names and plex.tv paths only; the driver never sends a token or query string.
            const input = JSON.parse(body);
            if (!input || typeof input !== 'object' || Array.isArray(input) || JSON.stringify(input).length > 20000) throw new Error('event');
            inviteReport = input;
          } else if (effectsLike && req.url === `${endpoint}/effects`) {
            const input = JSON.parse(body);
            if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('event');
            effectsReport = { ...effectsReport, ...input };
          } else if (sidebarMode && req.url === `${endpoint}/sidebar`) {
            const input = JSON.parse(body);
            if (!input || typeof input !== 'object' || Array.isArray(input) || JSON.stringify(input).length > 4000) throw new Error('event');
            sidebarReport = { ...sidebarReport, ...input };
          } else if (dlScreens && (req.url === `${endpoint}/proxy-fail` || req.url === `${endpoint}/proxy-pass`)) {
            queueProxy.setFailParts(req.url.endsWith('/proxy-fail'));
          } else if ((cleanupMode || queueMode || storageMode || searchMode || actorMode || controlsMode || effectsLike || sidebarMode || posterMode) && req.url === `${endpoint}/resize`) {
            const env = { PATH: process.env.PATH, DISPLAY: `:${displayNumber}` };
            const windows = spawnSync('xdotool', ['search', '--onlyvisible', '--name', '^Prexu$'], { env, encoding: 'utf8', timeout: 1000 });
            const windowId = windows.stdout?.trim().split('\n').at(-1);
            if (!/^\d+$/.test(windowId || '')) throw new Error('event');
            const [effectsW, effectsH] = effectsSize.split('x');
            const resized = spawnSync('xdotool', ['windowsize', windowId, sized ? effectsW : searchMode ? '1200' : actorMode ? '1280' : '1900', sized ? effectsH : searchMode ? '760' : actorMode ? '800' : '1000', 'windowmove', windowId, '0', '0'], { env, stdio: 'ignore', timeout: 1000 });
            if (resized.status !== 0) throw new Error('event');
          } else if ((perfMode || shellActivity) && (req.url === `${endpoint}/unmap` || req.url === `${endpoint}/map`)) {
            // No WM under Xvfb to minimise with; unmapping the window makes
            // GTK report it WITHDRAWN, the same hidden state the app gates on.
            const xenv = { PATH: process.env.PATH, DISPLAY: `:${displayNumber}` };
            const wid = spawnSync('xdotool', ['search', '--name', '^Prexu$'], { env: xenv, encoding: 'utf8', timeout: 1000 }).stdout?.trim().split('\n').at(-1);
            if (!/^\d+$/.test(wid || '')) throw new Error('event');
            const op = req.url.endsWith('/unmap') ? 'windowunmap' : 'windowmap';
            if (spawnSync('xdotool', [op, wid], { env: xenv, stdio: 'ignore', timeout: 2000 }).status !== 0) throw new Error('event');
          } else if (perfMode && req.url === `${endpoint}/wakeups`) {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(await pumpSwitches()));
            return;
          } else if (popoutResizeMode && req.url === `${endpoint}/popout-resize`) {
            // One burst like the owner's drag (BAD-719 log: 805x545 to ~1878x1088
            // in about a second), then straight back so the window rests at
            // 805x545 between bursts: 12 X ConfigureWindow steps each way,
            // 40 ms apart, no WM.
            const xenv = { PATH: process.env.PATH, DISPLAY: `:${displayNumber}` };
            const wid = spawnSync('xdotool', ['search', '--onlyvisible', '--name', '^Prexu$'], { env: xenv, encoding: 'utf8', timeout: 1000 }).stdout?.trim().split('\n').at(-1);
            if (!/^\d+$/.test(wid || '')) throw new Error('event');
            const steps = 12, stepMs = 40, small = [805, 545], large = [1878, 1088];
            const sizes = [];
            for (let i = 1; i <= steps; i++) sizes.push(small.map((v, k) => Math.round(v + (large[k] - v) * i / steps)));
            sizes.push(...sizes.slice(0, -1).reverse(), small);
            const started = Date.now();
            for (const [w, h] of sizes) {
              if (spawnSync('xdotool', ['windowsize', wid, String(w), String(h)], { env: xenv, stdio: 'ignore', timeout: 1000 }).status !== 0) throw new Error('event');
              await sleep(stepMs);
            }
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ steps: sizes.length, ms: Date.now() - started }));
            return;
          } else if ((perfMode || starvationMode || popoutResizeMode || endExitMode) && req.url === `${endpoint}/perf`) {
            const input = JSON.parse(body);
            if (!input || !Array.isArray(input.samples) || input.samples.length > 200) throw new Error('event');
            perfReport = input;
          } else if ((gridMode || homeRecentMode) && req.url === `${endpoint}/rss`) {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(await appMemory()));
            return;
          } else if ((scrollMode || timingMode) && req.url === `${endpoint}/metrics`) {
            const input = JSON.parse(body);
            // Poster mode also reports on-screen index lists, a window size and null for a timeout.
            const num = v => typeof v === 'number' && Number.isFinite(v);
            const ok = v => num(v) || (posterMode && (v === null || (typeof v === 'string' && /^\d+x\d+$/.test(v)) ||
              (Array.isArray(v) && v.every(x => num(x) || (Array.isArray(x) && x.every(num))))));
            if (!input || typeof input !== 'object' || Object.values(input).some(v => !ok(v))) throw new Error('event');
            scrollMetrics = input;
          } else if ((syncMode || cleanupMode || queueMode || storageMode || searchMode || scrollMode || actorMode || controlsMode || starvationMode || effectsLike || sidebarMode || upNextMode || endExitMode) && req.url === `${endpoint}/screenshot`) {
            if (!(inventoryMode && /^shell-\d+x\d+-inv-diag-[A-Z]{2}-\d\d$/.test(body)) && !(endExitMode && /^end-exit-(resumed|popout)-[1-3]$/.test(body)) && ![...(shellMode ? SHELL_SHOTS : effectsMode ? EFFECTS_SHOTS : sidebarMode ? SIDEBAR_SHOTS : dlScreens ? DL_SHOTS : []), ...(controlsMode ? CONTROLS_SHOTS : []), ...(syncMode ? SYNC_SHOTS : []), ...(upNextMode ? ['upnext-episode', 'upnext-movie-panel', 'upnext-movie'] : []), ...(actorMode ? ['actor-off-server-details', 'actor-off-server-filmography', 'actor-off-server-request', 'actor-plex-person', 'actor-on-server', 'watch-together-not-set-up', 'actor-plex-person-relay-up', 'actor-on-server-relay-up', 'watch-together-relay-up', 'season-single-skip-on', 'season-single-skip-on-cast', 'season-anthology-s2', 'season-anthology-s3', 'season-single-skip-off-show', 'season-single-skip-off-season', 'timing-actor-on-server', 'timing-actor-plex-person', 'timing-movie', 'timing-show', 'invite-picker', 'match-normal', 'match-merged', 'fixmatch-title', 'fixmatch-missing-poster', 'fixmatch-imdb', 'fixmatch-show'] : []), ...(cacheSweepMode ? ['cache-sweep-browsed', 'cache-sweep-restarted'] : []), ...(gridMode ? ['grid-loaded', 'grid-mid', 'grid-end', 'poster-open', 'poster-stopped', 'poster-normal-end'] : []), ...(homeRecentMode ? ['home-burst', 'home-recent-tv', 'home-recent-tv-end', 'home-recent-tv-expanded', 'home-recent-tv-show-detail'] : []), ...(starvationMode ? ['starvation-offer', 'starvation-switched', 'starvation-h264'] : []), ...(scrollMode ? ['library-before', 'library-after-back', 'library-fresh', 'library-deep-30', 'library-deep-60', 'library-deep-90', 'library-deep-45'] : []), 'setting-on', 'setting-off', 'same-session-on', 'same-session-off', 'enabled-removed', 'disabled-retained', 'failure', 'grouped', 'artwork-evicted', 'search-detail', 'paused', 'complete', 'diagnostic', 'storage-summary', 'storage-warning', 'move-confirm', 'move-complete', 'move-playback'].includes(body) || !displayNumber || !process.env.PREXU_JOURNEY_SCREENSHOTS) throw new Error('event');
            await mkdir(process.env.PREXU_JOURNEY_SCREENSHOTS, { recursive: true });
            // No nudge during playback captures: the resize leaves the native video
            // area unpainted under Xvfb and the whole capture comes out black.
            if ((actorMode || starvationMode || sized || homeRecentMode || upNextMode) && !playerchromeMode) {
              // WebKit under Xvfb can leave the last frame on screen; a size
              // nudge forces a fresh paint before the capture.
              const xenv = { PATH: process.env.PATH, DISPLAY: `:${displayNumber}` };
              const wid = spawnSync('xdotool', ['search', '--onlyvisible', '--name', '^Prexu$'], { env: xenv, encoding: 'utf8', timeout: 1000 }).stdout?.trim().split('\n').at(-1);
              if (/^\d+$/.test(wid || '')) {
                spawnSync('xdotool', ['windowfocus', wid, 'mousemove', '--window', wid, '700', '400'], { env: xenv, stdio: 'ignore', timeout: 1000 });
                const [w, h] = (sized ? effectsSize : '1280x800').split('x').map(Number);
                spawnSync('xdotool', ['windowsize', wid, String(w - 1), String(h - 1)], { env: xenv, stdio: 'ignore', timeout: 1000 });
                await new Promise(r => setTimeout(r, 700));
                spawnSync('xdotool', ['windowsize', wid, String(w), String(h)], { env: xenv, stdio: 'ignore', timeout: 1000 });
                await new Promise(r => setTimeout(r, 3000));
              }
            }
            // On an oversized screen (PREXU_JOURNEY_XVFB_SCREEN) keep only the app window at 0,0.
            const crop = process.env.PREXU_JOURNEY_XVFB_SCREEN && sized ? ['-crop', `${effectsSize}+0+0`, '+repage'] : [];
            const shot = spawnSync('import', ['-display', `:${displayNumber}`, '-window', 'root', ...crop, resolve(process.env.PREXU_JOURNEY_SCREENSHOTS, `${body}.png`)], { stdio: 'ignore', timeout: 10000 });
            if (shot.status !== 0) throw new Error('event');
          } else if (queueMode && !moveMode && req.url === `${endpoint}/artwork-listing`) {
            if (!/^[a-z-]{1,40}$/.test(body)) throw new Error('event');
            const file = `${root}/data/com.prexu.client/download-artwork.json`;
            const data = JSON.parse(await readFile(file, 'utf8').catch(() => '{}'));
            const entries = Object.entries(data).map(([key, value]) => ({ key, chars: typeof value === 'string' ? value.length : 0 }));
            const bytes = (await lstat(file).catch(() => ({ size: 0 }))).size;
            artworkListings.push({ label: body, file: 'data/com.prexu.client/download-artwork.json', bytes, entries });
            reply = JSON.stringify(entries.map(e => e.key));
          } else if (req.url === endpoint) {
            const event = JSON.parse(body);
            if (!validEvent(event)) throw new Error('event');
            if (event.journey === 'native-login' && event.status === 'PASS' && !linked) throw new Error('unlinked');
            add(event.journey, event.status);
            if (event.journey === 'native-driver') finish(event.status);
          } else throw new Error('route');
          res.end(reply);
        } catch (error) { res.statusCode = 400; res.end('failed'); finish('bridge-' + (/^(service-[0-9]{3}|service-busy|method|size|duplicate|origin|pin|event|unlinked|route)$/.test(error.message) ? error.message : 'failed')); }
      });
    },
  }] });
  await vite.listen();
  // The real shell-open command reaches this per-run desktop URL handler. It
  // links only the newly-created PIN using the authorized protected QA token.
  await writeFile(`${root}/bin/xdg-open`, `#!/usr/bin/python3\nimport sys, urllib.request\ntry:\n r=urllib.request.Request('http://127.0.0.1:${vitePort}${endpoint}/open', data=sys.argv[1].encode(), method='POST')\n urllib.request.urlopen(r, timeout=20).read()\nexcept Exception:\n sys.exit(1)\n`, { mode: 0o700 });
  // Xvfb allocates an unused display itself, avoiding another run's display.
  stage = 'display-start';
  const displayFile = `${root}/display`;
  const { open } = await import('node:fs/promises');
  const display = await open(displayFile, 'wx', 0o600);
  // PREXU_JOURNEY_XVFB_SCREEN (for example 2560x1440) makes the virtual screen
  // larger than the app window. A window exactly the size of the screen comes out
  // with a black video area under Xvfb during playback captures.
  const xvfbScreen = /^\d{3,4}x\d{3,4}$/.test(process.env.PREXU_JOURNEY_XVFB_SCREEN || '') ? process.env.PREXU_JOURNEY_XVFB_SCREEN : null;
  xvfb = spawn('Xvfb', ['-displayfd','3','-screen','0',xvfbScreen ? `${xvfbScreen}x24` : sized ? `${effectsSize}x24` : queueMode || controlsMode || posterMode || popoutResizeMode || endExitMode ? '1920x1080x24' : '1280x800x24','-nolisten','tcp','-ac'],
    { detached: true, stdio: ['ignore','ignore','ignore',display.fd] });
  children.push(xvfb);
  xvfb.on('error', () => finish('display-start'));
  await display.close();
  let number;
  for (let i=0; i<50; i++) { number = (await readFile(displayFile,'utf8')).trim(); if (/^\d+$/.test(number)) break; await sleep(100); }
  if (!/^\d+$/.test(number)) throw new Error('display');
  displayNumber = number;
  const env = {};
  for (const name of ['PATH','LANG','LD_LIBRARY_PATH','PREXU_STOCK_WEBVIEW','GTK_THEME','GDK_SCALE']) if (process.env[name]) env[name] = process.env[name];
  // WebKit / allocator A/B switches for memory measurements (BAD-686).
  for (const name of Object.keys(process.env)) if (/^(PREXU_WEBKIT_|WEBKIT_|MALLOC_)|^GLIBC_TUNABLES$/.test(name)) env[name] = process.env[name];
  // Heap profiler preload (e.g. a profiling libjemalloc) for allocation attribution (prexu-9334).
  if (process.env.PREXU_JOURNEY_LD_PRELOAD) env.LD_PRELOAD = process.env.PREXU_JOURNEY_LD_PRELOAD;
  Object.assign(env, { PATH: `${root}/bin:${env.PATH}`, HOME: root, XDG_CONFIG_HOME: `${root}/config`,
    XDG_DATA_HOME: `${root}/data`, XDG_CACHE_HOME: `${root}/cache`, XDG_RUNTIME_DIR: root,
    DISPLAY: `:${number}`, GDK_BACKEND: 'x11', LIBGL_ALWAYS_SOFTWARE: '1' });
  if (storageMode) env.PREXU_QA_DOWNLOAD_FREE_BYTES = '1';
  if (syncMode) {
    // Every off-host connection goes through the run-owned gate, so the cut
    // also stops plex.tv discovery from finding the server's real address.
    gate = await networkGate();
    for (const name of ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY']) env[name] = gate.url;
    env.no_proxy = env.NO_PROXY = 'localhost,127.0.0.1,::1';
  }
  stage = 'native-run';
  function launch() {
    const launched = child('dbus-run-session', wakeMode ? ['--', '/usr/bin/python3', resolve('scripts/real-journeys/wake-portal.py'), `${root}/wake.json`, appPath] : ['--', appPath], env);
    app = launched;
    launched.on('exit', async (code, signal) => {
      if (!ending && wakeMode && rows.some(r => r.journey === 'wake-before-exit' && r.status === 'PASS')) {
        try {
          const snapshot = JSON.parse(await readFile(`${root}/wake.json`, 'utf8'));
          const pass = snapshot.active === 0 && snapshot.events.every(e => e.active <= 1);
          add('wake-exit', pass ? 'PASS' : 'FAIL');
          if (process.env.PREXU_JOURNEY_WAKE_REPORT) await writeFile(process.env.PREXU_JOURNEY_WAKE_REPORT, JSON.stringify(snapshot, null, 2));
          finish(pass ? 'PASS' : 'FAIL');
        } catch { finish('wake-exit-check'); }
        return;
      }
      if (app === launched) finish(`app-exit-${Number.isInteger(code) ? code : signal === 'SIGABRT' ? 'abort' : 'signal'}`);
    });
  }
  restartApp = async () => {
    // Allow WebKit localStorage and the native secure store to flush to disk.
    await sleep(2000);
    if (ending) return;
    restarted = true;
    const previous = app;
    app = undefined;
    const closed = new Promise(resolve => previous.once('close', resolve));
    globalThis.process.kill(-previous.pid, 'SIGTERM');
    const force = setTimeout(() => {
      try { globalThis.process.kill(-previous.pid, 'SIGKILL'); } catch { /* Already exited. */ }
    }, 3000);
    await closed;
    clearTimeout(force);
    if (!ending) launch();
  };
  launch();
  // Stands in for the other application the user switches to.
  if (controlsMode) child('xmessage', ['-geometry', '+1500+900', 'Another application'], env);
  const timer = setTimeout(() => finish('deadline'), 480000 + (syncMode ? 300000 : 0) + (inventoryMode ? 900000 : 0) + (gridMode ? gridScrollMs : 0) + (mixedMode ? mixedSeconds * 1000 : 0));
  const result = await completed;
  clearTimeout(timer);
  if (result !== 'PASS') { stage = result === 'FAIL' ? 'native-run' : result; throw new Error('native'); }
} catch { add(stage, 'FAIL'); }
finally {
  ending = true;
  let clean = true;
  for (const process of children.reverse()) {
    if (!process.pid) continue;
    try { globalThis.process.kill(-process.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') { add('process-cleanup-' + (['EPERM','EINVAL'].includes(error.code) ? error.code : 'error'), 'FAIL'); clean = false; } }
  }
  await Promise.all(children.map(p => p.exitCode !== null || p.signalCode !== null ? Promise.resolve() : new Promise(resolve => { p.once('close', resolve); setTimeout(resolve, 3000).unref(); })));
  if (queueProxy && !proxyCut) await queueProxy.close();
  if (gate) await gate.close();
  if (queueMode && !moveMode && rows.some(row => row.journey === 'download-queue-complete' && row.status === 'PASS')) add('download-queue-range-resume', resumedRanges.length ? 'PASS' : 'FAIL');
  try { await vite?.close(); } catch { clean = false; }
  if (server && baseline && app && !queueMode && !storageMode && !searchMode && !scrollMode && !actorMode && !effectsLike) {
    try {
      const exclusive = await serviceIsExclusive();
      if (!exclusive) {
        add('service-state-restoration-skipped-busy', 'FAIL');
        clean = false;
      } else {
      if (cleanupMode || syncMode) await request(`${server.uri}/:/${baseline.watched ? 'scrobble' : 'unscrobble'}?identifier=com.plexapp.plugins.library&key=${fixtureKey}`, { headers: { 'X-Plex-Token': server.token } });
      const query = new URLSearchParams({ ratingKey: fixtureKey, key: `/library/metadata/${fixtureKey}`, state: 'stopped',
        time: String(baseline.offset), duration: String(baseline.duration), 'X-Plex-Client-Identifier': appClient });
      // The offline-only slice never plays against the live server. Verify
      // its state without issuing a synthetic timeline mutation.
      if (!offlineOnly && !syncMode) await request(`${server.uri}/:/timeline?${query}`, { headers: { 'X-Plex-Token': server.token, 'X-Plex-Client-Identifier': appClient } });
      let item, restored = false;
      // A scrobble can take a moment to show in metadata; re-read briefly.
      for (let attempt = 0; attempt < 10 && !restored; attempt++) {
        if (attempt) await sleep(500);
        const data = await (await request(`${server.uri}/library/metadata/${fixtureKey}`, { headers: { 'X-Plex-Token': server.token } })).json();
        item = data.MediaContainer.Metadata?.[0];
        restored = item?.title === fixtureTitle && (item.viewOffset || 0) === baseline.offset && Boolean(item.viewCount) === baseline.watched;
      }
      // Numbers only, so a failed restore says what the server still reports.
      if (!restored) restoreCheck = { titleMatches: item?.title === fixtureTitle, viewOffset: item?.viewOffset || 0, watched: Boolean(item?.viewCount), expected: { viewOffset: baseline.offset, watched: baseline.watched } };
      add('service-state-restored', restored ? 'PASS' : 'FAIL');
      if (!restored) clean = false;
      }
    } catch (error) { restoreCheck = { error: /^service-\d{3}$/.test(error?.message) ? error.message : error?.name || 'error' }; add('service-state-restored', 'FAIL'); clean = false; }
  }
  if (upNextMode && queueFixtures && server && app) {
    // S01E01 was played for a few seconds: put its resume point back.
    try {
      const ep = queueFixtures[0];
      if (await serviceIsExclusive()) {
        const data = await (await request(`${server.uri}/library/metadata/${ep.key}`, { headers: { 'X-Plex-Token': server.token } })).json();
        const duration = data.MediaContainer.Metadata?.[0]?.duration || 0;
        const query = new URLSearchParams({ ratingKey: ep.key, key: `/library/metadata/${ep.key}`, state: 'stopped',
          time: String(ep.offset), duration: String(duration), 'X-Plex-Client-Identifier': appClient });
        await request(`${server.uri}/:/timeline?${query}`, { headers: { 'X-Plex-Token': server.token, 'X-Plex-Client-Identifier': appClient } });
        const after = (await (await request(`${server.uri}/library/metadata/${ep.key}`, { headers: { 'X-Plex-Token': server.token } })).json()).MediaContainer.Metadata?.[0];
        const ok = (after?.viewOffset || 0) === ep.offset && Boolean(after?.viewCount) === ep.watched;
        add('upnext-episode-state-restored', ok ? 'PASS' : 'FAIL');
        if (!ok) clean = false;
      } else { add('upnext-episode-state-restored', 'FAIL'); clean = false; }
    } catch { add('upnext-episode-state-restored', 'FAIL'); clean = false; }
  }
  if (((queueMode && !moveMode) || shellExtra) && queueFixtures && server && app) {
    try {
      let unchanged = await serviceIsExclusive();
      for (const fixture of queueFixtures) {
        const data = await (await request(`${server.uri}/library/metadata/${fixture.key}`, { headers: { 'X-Plex-Token': server.token } })).json();
        const item = data.MediaContainer.Metadata?.[0];
        unchanged &&= item?.title === fixture.title && (item.viewOffset || 0) === fixture.offset && Boolean(item.viewCount) === fixture.watched;
      }
      add('service-state-restored', unchanged ? 'PASS' : 'FAIL');
      if (!unchanged) clean = false;
    } catch { add('service-state-restored', 'FAIL'); clean = false; }
  }
  if (effectsLike && root && process.env.PREXU_JOURNEY_EFFECTS_LOG) {
    // Effects and hardware-hint lines only: no URLs, tokens or other app output.
    try {
      const { readdir } = await import('node:fs/promises');
      const logs = (await readdir(root, { recursive: true })).filter(name => name.endsWith('.log'));
      const lines = [];
      for (const name of logs) lines.push(...(await readFile(resolve(root, name), 'utf8')).split('\n').filter(line => /ui:effects|system:hints|system_hints/.test(line) && !/token/i.test(line)).map(line => line.replace(/https?:\/\/\S+/g, '<url>')));
      await writeFile(process.env.PREXU_JOURNEY_EFFECTS_LOG, lines.join('\n') + '\n', { mode: 0o600 });
    } catch { add('effects-log-export', 'FAIL'); }
  }
  if ((wakeMode || perfMode || starvationMode || popoutResizeMode || endExitMode) && root && process.env.PREXU_JOURNEY_PERF_LOG) {
    // Telemetry lines only: no URLs, tokens or mpv log forwarding.
    try {
      const { readdir } = await import('node:fs/promises');
      const logs = (await readdir(root, { recursive: true })).filter(name => name.endsWith('.log'));
      const keep = wakeMode ? /\[player:wake\]/ : endExitMode ? /mpv error|received error event|eof-reached=true|EOF with no continuation|EndFile\(|\[player\] destroy|detach_mpv|render context freed|enter_popout|exit_popout|hwdec-current=|\[player:cmd\] (unload|stop)$/ : popoutResizeMode ? /\[player:perf\]|\[player:stats\]|GLArea resize|margin active|video-margin-ratio applied|property writes blocked|enter_popout|exit_popout|quality-fallback|sustained dropped|Audio device underrun/ : /\[player:perf\]|sourceDecision|transcodeDecision|ffmpeg: https: HTTP error \d+|\[player:init\] hwdec|\[player:stats\]|\[player:hwdec\]|hwdec-current=|core-idle=|paused=/;
      const lines = [];
      for (const name of logs) lines.push(...(await readFile(resolve(root, name), 'utf8')).split('\n').filter(line => keep.test(line)));
      await writeFile(process.env.PREXU_JOURNEY_PERF_LOG, lines.join('\n') + '\n', { mode: 0o600 });
    } catch { add('perf-log-export', 'FAIL'); }
  }
  try { if (root) { spawnSync('fusermount3', ['-u', `${root}/doc`], { stdio: 'ignore' }); await rm(root, { recursive: true, force: true, maxRetries: 3 });
    let absent = false;
    try { await lstat(root); } catch (error) { if (error.code === 'ENOENT') absent = true; else throw error; }
    if (!absent) throw new Error('profile-remains');
    if (moveMode) add('download-move-folders-cleaned', 'PASS');
  } } catch (error) { add('profile-cleanup-' + (/^[A-Z_]+$/.test(error.code || '') ? error.code : 'error'), 'FAIL'); clean = false; }
  add('cleanup', clean ? 'PASS' : 'FAIL');
}
if (shellMode && rows.some(row => row.journey === 'native-login')) {
  for (const journey of SHELL_JOURNEYS) {
    if (!rows.some(row => row.journey === journey)) add(journey, 'NOT_RUN');
  }
}
if (sidebarMode && rows.some(row => row.journey === 'native-login')) {
  for (const journey of SIDEBAR_JOURNEYS) {
    if (!rows.some(row => row.journey === journey)) add(journey, 'NOT_RUN');
  }
}
if (effectsMode && rows.some(row => row.journey === 'native-login')) {
  for (const journey of ['effects-first-guess', 'effects-auto-switched', 'effects-notice-once', 'effects-persisted-after-restart', 'effects-full-screens', 'effects-reduced-screens', 'effects-manual-not-overridden']) {
    if (!rows.some(row => row.journey === journey)) add(journey, 'NOT_RUN');
  }
}
if (fixMatchMode && rows.some(row => row.journey === 'native-login')) {
  for (const journey of (matchMergeMode ? ['native-match-normal', 'native-match-merged', 'native-match-restored'] : ['native-fix-match-title', 'native-fix-match-missing-poster', 'native-fix-match-imdb', 'native-fix-match-show'])) {
    if (!rows.some(row => row.journey === journey)) add(journey, 'NOT_RUN');
  }
}
if (upNextMode && rows.some(row => row.journey === 'native-login')) {
  for (const journey of ['upnext-episode-queue', 'upnext-restored-after-restart', 'upnext-movie-cleared', 'upnext-movie-next-prev']) {
    if (!rows.some(row => row.journey === journey)) add(journey, 'NOT_RUN');
  }
}
if (!upNextMode && !mixedMode && !cleanupMode && !searchMode && !actorMode && !controlsMode && !effectsLike && !sidebarMode && !wakeMode && !pausedMode && !perfMode && !starvationMode && !popoutResizeMode && !endExitMode && !queueMode && !storageMode && !offlineOnly && !syncMode && !scrollMode && rows.some(row => row.journey === 'native-login')) {
  if (!rows.some(row => row.journey === 'native-queue-postplay')) add('queue-postplay', 'NOT_RUN');
  add('two-client-relay', 'NOT_RUN');
}
if (syncMode && rows.some(row => row.journey === 'native-login')) {
  for (const journey of SYNC_JOURNEYS) {
    if (!rows.some(row => row.journey === journey)) add(journey, 'NOT_RUN');
  }
}
if (!queueMode && offlineOnly && rows.some(row => row.journey === 'native-login')) {
  for (const journey of ['native-download', 'native-offline', 'native-offline-missing-file']) {
    if (!rows.some(row => row.journey === journey)) add(journey, 'NOT_RUN');
  }
}
if (queueMode && !moveMode && rows.some(row => row.journey === 'native-login')) {
  for (const journey of ['download-queue-paused', 'download-queue-reordered', 'download-queue-restart', 'download-grouping', 'download-artwork-evicted', 'download-queue-complete', 'download-queue-delete', 'download-queue-settings', ...(dlScreens ? ['download-screens-empty', 'download-screens-downloading', 'download-screens-delete-dialog', 'download-failed', 'download-retry', 'download-screens-movie'] : [])]) {
    if (!rows.some(row => row.journey === journey)) add(journey, 'NOT_RUN');
  }
}
const report = { schema: 1, applicationSha256, fixtureDurationMs: baseline?.duration, watchComparison, watchComparisons, diagnostics, ...(wakeMode ? { wakeEngine: process.env.PREXU_JOURNEY_WAKE_HTML5 === '1' ? 'html5' : 'native' } : {}), ...(scrollMode ? { scrollMetrics } : {}), ...(posterMode ? { posterDelayMs, posterSummary: summarizePosterLog(posterEvents, scrollMetrics, posterNumbers ?? new Map()) } : {}), ...(inviteMode ? { inviteReport: inviteReport ?? null } : {}), ...(fixMatchMode ? { fixMatchReport: fixMatchReport ?? null } : {}), ...(timingMode ? { timingMetrics: scrollMetrics, timingRelay: process.env.PREXU_JOURNEY_TIMING_RELAY ? 'override' : 'derived from server' } : {}), ...(perfMode || starvationMode || popoutResizeMode || endExitMode ? { perfReport } : {}), ...(effectsLike ? { effectsReport } : {}), ...(sidebarMode ? { sidebarReport: sidebarReport ?? null } : {}), ...(mixedMode ? { mixedSummary, mixedSeconds } : {}), ...(queueMode && !moveMode ? { artworkListings } : {}), ...(syncMode ? { syncedWhileRunning: syncLive ?? null, networkGate: gate ? { ...gate.counts, refusedByKind: gate.refusedByKind } : null, restoreCheck: restoreCheck ?? null, proxyLog: proxyLog.slice(-200) } : {}), binarySourceRevision: 'not independently verified', scope: actorMode && process.env.PREXU_JOURNEY_ACTOR_DETAILS_ONLY === '1' ? 'real desktop actor details: Known For and Filmography open Knight Rider (2008), exact title/year/type in request confirmation, no submission; on-server navigation; Watch Together excluded' : scrubMode ? 'real Tauri seek-bar previews: QA Pattern indexed images at 25% and 75%, QA HEVC8 time-only fallback, no eager index requests' : fullscreenOnly ? 'PK-02 real native fullscreen entry only: QA Seasons S01E02, real pointer clicks, native/UI state before and after; not a full player inventory' : syncMode ? 'real desktop offline watched sync (QA Pattern download played to EOF with the run-owned route closed, route reopened, server checked live and after an app restart), search empty/error/Retry across the cut, Settings Not saved Retry/Revert from a real localStorage quota failure' : inventoryMode ? `real desktop feature inventory for Cinema Home, Library, Collections, Playlists and History at ${effectsSize} (BAD-663): hero, cards, menus, resume popover, playlist picker, expanders, filters, sort, A-Z, collections, playlist edit/reorder/delete on a temp playlist, Play All/Shuffle playback` : popoutResizeMode ? 'real desktop pop-out resize: H.264 1080p QA Surround through the player UI, Pop out clicked, two scripted 805x545 to 1878x1088 and back resize bursts (xdotool, no WM); player://perf drops and the lower-quality offer' : upNextMode ? 'real desktop Up Next after an app restart: QA Seasons S01E01 played (automatic queue), app restarted, QA Pattern movie played; Up Next panel, count and Shift+N/Shift+P' : detailsMode ? `real desktop A · Cinema details pages at ${effectsSize}: movie, multi- and single-season show, season, episode and actor on QA fixtures, each in Full and Reduced, top and scrolled, with floating-pill clearance and overflow facts; read-only` : shellSearch ? `real desktop floating search and Watch Together pills at ${effectsSize} over generated near-white and near-black hero images in Full and Reduced, idle and after a real rail click; rail activation, typing, second click, Escape focus return, Shift+Tab and Ctrl+K${shellSearchBaseline ? ' (baseline: recorded, not enforced)' : ''}` : homeFitMode ? `real desktop Home sizing at ${effectsSize}${process.env.GDK_SCALE ? ` GDK_SCALE=${process.env.GDK_SCALE}` : ''}: hero share of the window, hero text, poster rows in view and page scroll, top and end; read-only` : screensMode ? `real desktop Settings (every category, Visual effects picked by real clicks), search results, Downloads and Requests at ${effectsSize}, each in Full and Reduced; read-only on the server` : homeMode ? `real desktop Cinema home and library at ${effectsSize}: full-bleed hero, landscape Continue row and its menu, poster rows, library grid with hover lift, collections, playlists and history, each in Full and Reduced; read-only` : shellExtra ? `real desktop app shell extras at ${effectsSize}: sign-in copy link (held PIN, X clipboard checked) and cancel, real right-click section menu, ${expectUpdate ? 'update badge from the real release feed, ' : ''}downloads badge on a real throttled QA episode download, offline banner after the run-owned server route is cut and recovery by discovery` : mixedMode ? `real desktop mixed session for leak sampling: home, libraries, detail, play/stop QA Pattern, settings, idle; ${mixedSeconds} s` : sidebarMode ? `real desktop rail collapse persistence at ${effectsSize}: fresh profile collapsed (default), real click to expand, real restart shows expanded, real click to collapse, real restart shows collapsed; stored preference read each time` : shellMode ? `real desktop app shell at ${effectsSize}: sign-in, icon rail, floating back/forward and search, rail expand, account menu, activity panel, empty and error states in Full and Reduced, real-keyboard Tab pass through the rail` : effectsMode ? `real desktop visual effects levels at ${effectsSize}: real Auto first guess, forced choppy run (guess set to Full, ~70 ms frames) switching Auto once with one message, kept after restart, manual Full/Reduced screens, manual Full not overridden` : controlsMode ? 'real desktop player chrome auto-hide after native speed picks (mouse, keyboard) and window blur' : timingMode ? 'real desktop cold first-visit timings: actor (on-server fixture and Plex-known person), movie and show detail pages; no relay' : matchMergeMode ? 'real desktop Fix Match apply: normal match, merge into an existing movie, duplicate click, survivor navigation and fixture restoration' : fixMatchMode ? 'real desktop Fix Match results with no relay: movie title search with two same-title results, a broken poster, IMDb ID search and a show title search; poster, first cast and exact-title order; never applied' : inviteMode ? 'real desktop Watch Together invite picker as the QA host: lists the QA guest from community.plex.tv allFriendsV2 and Plex Home; no plex.tv /api/v2/friends request' : seasonCastMode ? 'real desktop season pages on QA cast fixtures: single-season show info and full cast with skip on and off, Back, anthology season cast' : actorMode ? (process.env.PREXU_JOURNEY_ACTOR_RELAY_URL ? 'real desktop actor pages and Watch Together with a running relay (no TMDb key): Plex person metadata, on-server rows, Watch Together connects' : 'real desktop actor pages and Watch Together with no relay: Plex person metadata, on-server rows, not-set-up state') : cacheSweepMode ? 'real desktop prexu_cache:* bound: every library browsed, 400 expired and 300 live old entries seeded, app reloaded; key count and bytes before and after the startup sweep' : homeBurstMode ? 'real desktop Home during a burst of library notifications (scan + empty trash of every QA section, repeated): dashboard requests per row, rows still filled' : homeRecentMode ? 'real desktop Home: Recently Added in TV Shows distinct cards, cold-cache row time and web-process RSS' : scrollMode ? 'real desktop library scroll: deep-scroll rows fill the viewport; Back restores the top item; sidebar re-entry starts at the top' : cleanupMode ? 'real desktop watched download cleanup across two process restarts; QA HEVC8 only' : searchMode ? 'real desktop rapid search suggestion selection; detail retained after 500 ms' : moveMode ? 'real desktop folder picker, verified move, open-folder dispatch and local playback from QA download' : storageMode ? 'real desktop storage summary and QA season warning/cancel; debug free-space override of 1 byte' : starvationMode ? 'real desktop dropped-frame fallback through the player UI: 4K HEVC10 offer, accept to 1080p transcode at the same position, 1080p H.264 direct-play control' : perfMode ? 'real desktop native player://perf telemetry on the QA 4K HEVC Main10 fixture: playing, paused, resumed, unmapped; native IPC, no player UI' : wakeMode ? 'real desktop playback with isolated mock idle+suspend portal; UI play/pause/stop/exit; native seek/fullscreen/mini/pop-out; HTML5 lifecycle without seeking' : pausedMode ? 'real desktop native IPC paused preparation; lobby integration not exercised' : queueMode ? (dlScreens ? `real desktop Downloads at ${effectsSize} in Full and Reduced with QA season episodes: empty, paused queue, downloading, complete grouped, delete dialog, real failed download (proxy 500) and Retry` : 'real desktop download queue controls with QA season episodes') : offlineOnly ? 'native offline slice; NOT full journey acceptance' : queueOnly ? 'native queue/offline slice; NOT full journey acceptance' : 'native single-user slice; NOT full journey acceptance', rows };
const output = JSON.stringify(report, null, 2) + '\n';
if (process.env.PREXU_JOURNEY_REPORT) await writeFile(process.env.PREXU_JOURNEY_REPORT, output, { mode: 0o600 });
process.stdout.write(output);
process.exitCode = rows.some(row => ['FAIL', 'UNSUPPORTED', 'NOT_RUN', 'BLOCKED', 'SKIP'].includes(row.status)) ? 1 : 0;
