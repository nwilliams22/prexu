#!/usr/bin/env node
// Scenario driver. Usage: node scripts/perf/scenarios.mjs <scenario> [--duration S] [--out DIR] [--frames]
// --frames: also record frame times (X DAMAGE on the Xvfb root, frames.mjs) to <out>/<scenario>-frames.json.
// Requires PREXU_QA_PLEX_AUTH. Release binary via PERF_APP (default src-tauri/target/release/prexu).
import { spawnSync, spawn } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { startSession, sleep } from './session.mjs';
import { startGuest } from './wt-guest.mjs';
import { setFxLevel } from './fx-level.mjs';
import { startFrames } from './frames.mjs';
import { mpvStats, playbackInvalidReason, playerLogTail } from './playback-gate.mjs';

const [name, ...rest] = process.argv.slice(2);
const opt = (k, d) => { const i = rest.indexOf('--' + k); return i < 0 ? d : rest[i + 1]; };
const outDir = opt('out', 'scripts/perf/results'); mkdirSync(outDir, { recursive: true });
const duration = Number(opt('duration', 600));
const withFrames = rest.includes('--frames');
if (!['cold-start', 'idle-home', 'idle-threads', 'minimised', 'movies-scroll', 'tv-scroll', 'grid-scroll', 'search', 'filters', 'detail', 'downloads', 'offline', 'watch-together', 'downloads-pause', 'player-overlay'].includes(name)) { console.error('scenario: cold-start | idle-home'); process.exit(2); }

const s = await startSession({});
const frameHash = f => { s.shot(f); return createHash('md5').update(readFileSync(f)).digest('hex'); };
const shotFile = `${s.root}/f.png`;
let code = 0, relay, guest, proxy, frames;
try {
  // 1. sign in once so the profile persists, then relaunch = real cold start with a stored session.
  await s.windowId();
  await sleep(2500);
  s.x('xdotool', 'mousemove', '800', '596', 'click', '1');
  for (let i = 0; i < 60 && !s.linked; i++) await sleep(500);
  if (!s.linked) throw new Error('PIN never linked');
  await sleep(8000); // let the app persist the token
  // offline: relaunch with a dead proxy so the QA server is unreachable (no root/netns needed); signed-in profile persists.
  if (name === 'offline') Object.assign(s.env, { http_proxy: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9', no_proxy: '' });
  // downloads-pause: route the app through a counting proxy that throttles the QA server to 0.5 MB/s so a 317 MB download
  // stays in progress and can be paused/resumed. Counts are per host (HTTPS CONNECT tunnels), not per path.
  if (name === 'downloads-pause') {
    const px = 'http://127.0.0.1:18920';
    proxy = spawn('node', ['scripts/perf/throttle-proxy.mjs', '--port', '18920', '--rate', process.env.PERF_RATE || '500000', '--stats', `${outDir}/${name}-proxy.json`], { detached: true, stdio: 'ignore' });
    await sleep(800);
    Object.assign(s.env, { http_proxy: px, https_proxy: px, no_proxy: '' });
  }
  // PERF_FX_LEVEL=full|reduced stores that Visual effects level before the measured launch (BAD-677).
  // Unset = Auto, which is Reduced under Xvfb/llvmpipe.
  // PERF_FX_OVERRIDES='{"backdrops":false}' adds per-switch overrides on top of it, to split a level's cost.
  const fxLevel = process.env.PERF_FX_LEVEL;
  const fxOverrides = JSON.parse(process.env.PERF_FX_OVERRIDES || '{}');
  await s.relaunch(fxLevel ? async () => { console.log('fx level', fxLevel, JSON.stringify(fxOverrides), setFxLevel(s.root, fxLevel, fxOverrides).length, 'db'); } : undefined);

  // 2. cold start: app_ready log line, window visible, then home content settled
  //    (screen differs from the first frame and is unchanged for 3 consecutive 500 ms polls).
  const tWin = await (async () => { const w = await s.windowId(); return w ? Date.now() - s.t0 : null; })();
  let tReady = null, first = null, last = null, same = 0, tHome = null;
  const firstFrame = () => frameHash(shotFile);
  for (let i = 0; i < 240 && tHome == null; i++) {
    if (tReady == null && /app_ready/.test(readFileSync(`${s.root}/app.log`, 'utf8'))) tReady = Date.now() - s.t0;
    const h = firstFrame(); first ??= h;
    if (h !== first && h === last) { if (++same >= 3) tHome = Date.now() - s.t0 - 1500; } else same = 0;
    last = h; await sleep(500);
  }
  s.shot(`${outDir}/${name}-home.png`);
  const result = { scenario: name, app: s.appPath, window_ms: tWin, app_ready_ms: tReady, home_settled_ms: tHome,
    note: 'home_settled = first frame stable x3 polls (~1.5 s granularity). Xvfb/llvmpipe software rendering.' };
  if (name === 'cold-start') { writeFileSync(`${outDir}/cold-start.json`, JSON.stringify(result, null, 2)); console.log(result); }
  else if (name === 'idle-threads') {
    await sleep(20000);
    const pid = s.appPid(); if (!pid) throw new Error('app pid not found');
    const r = spawnSync('node', ['scripts/perf/threads.mjs', '--root-pid', String(pid), '--duration', String(duration), '--out', `${outDir}/idle-threads.json`], { stdio: 'inherit' });
    code = r.status ?? 1;
  } else {
    await sleep(5000);
    if (name === 'offline') { await sleep(15000); s.shot(`${outDir}/offline-page.png`); }
    if (name === 'minimised') { const w = await s.windowId(); s.x('xdotool', 'windowminimize', w); await sleep(3000); }
    // UI coordinates are absolute on the 1600x1000 Xvfb screen; the 1280x800 app window sits at (160,100).
    // The sidebar is an icon rail of libraries (QA server order: Movies, Continue Shows, Recent TV, TV Grid) that
    // scrolls once a lower library is active, so these clicks hold only from a fresh launch, which is when they run.
    // Rail positions re-checked on 2026-12-11 (BAD-799): the old (235,368)/(243,492) clicks landed on Home's hero.
    // grid-scroll, downloads and downloads-pause re-checked on 2026-12-12 (BAD-804). Prexu QA Grid is the 8th
    // library and sits below the rail's fold: the "more below" chevron (198,662) scrolls the rail to its end,
    // where QA Grid is at (198,638). Other fixed points: logo (198,135) = Home, which also scrolls the rail back to
    // its top; Downloads (198,360); back (271,135); search field (1080,140); detail Download (578,441).
    const NAV = { 'movies-scroll': [[198, 484]], 'tv-scroll': [[198, 640]], 'grid-scroll': [[198, 662], [198, 638]], filters: [[198, 640]], detail: [[198, 640]], downloads: [[198, 484]], 'downloads-pause': [[198, 484]], 'player-overlay': [[198, 484]] };
    const RAIL = { logo: [198, 135], movies: [198, 484], downloads: [198, 360] }, BACK = [271, 135], SEARCH = [1080, 140], DOWNLOAD = [578, 441];
    const at = ([x, y]) => ['mousemove', String(x), String(y), 'click', '1'];
    if (NAV[name]) {
      for (const p of NAV[name]) { s.x('xdotool', ...at(p)); await sleep(1500); }
      await sleep(6500); s.shot(`${outDir}/${name}-grid.png`);
    }
    if (name === 'watch-together') {
      // Release relay + protocol guest (PREXU_QA_PLEX_GUEST_AUTH). The host is the release app driven by xdotool:
      // Settings > Connections > custom relay URL, then Watch Together on a QA movie, invite the guest, Start Session.
      const relayBin = process.env.PERF_RELAY || 'relay-server/target/release/prexu-relay';
      const rport = process.env.PERF_RELAY_PORT || '18911', rurl = `ws://127.0.0.1:${rport}/ws`;
      relay = spawn(relayBin, ['--host', '127.0.0.1', '--port', rport, '--public-url', rurl], { detached: true, stdio: 'ignore' });
      await sleep(1000);
      // Icon-rail positions re-checked on 2026-12-14 (BAD-832): the old avatar-menu (1390,126)/(1243,359) path to
      // Settings is gone; the rail's gear (198,808) opens it. xdotool has no DOM selectors, so the one text-driven step
      // is the invite: typing the guest's name into the dialog's focused friend search leaves it as the only row.
      const click = (x, y, ms) => { s.x('xdotool', 'mousemove', String(x), String(y), 'click', '1'); return sleep(ms); };
      await click(198, 808, 4000);                                       // rail: Settings (gear)
      await click(366, 620, 3000);                                       // Connections & notifications
      s.x('xdotool', 'mousemove', '1000', '600'); for (let i = 0; i < 15; i++) { s.x('xdotool', 'click', '5'); await sleep(100); }
      await sleep(1500); await click(645, 458, 1500);                    // Relay connection: Use custom relay URL (page end)
      s.x('xdotool', 'type', '--delay', '40', rurl); await sleep(500); s.x('xdotool', 'key', 'Return'); await sleep(5000);
      s.shot(`${outDir}/watch-together-relay.png`);
      guest = startGuest(rurl); await sleep(4000);
      if (!guest.authed) throw new Error('guest not authenticated on relay');
      await click(...RAIL.movies, 7000); await click(500, 440, 12000);  // rail: Movies > second card (Prexu QA, 2022)
      await click(497, 386, 5000);                                       // detail: Watch Together
      s.x('xdotool', 'type', '--delay', '40', guest.username || 'plex.1776'); await sleep(1500);
      s.shot(`${outDir}/watch-together-dialog.png`);
      await click(800, 531, 800); await click(927, 604, 15000);          // the one filtered friend row, Start Session
      if (!guest.joined) throw new Error('guest did not join the session; events: ' + guest.events.join(','));
      s.shot(`${outDir}/watch-together-playing.png`);
    }
    // player-overlay: play a Movies-library item in the native player (software decode + llvmpipe under Xvfb),
    // then show and hide the player overlay by moving the mouse; restart playback whenever the item ends.
    const PLAY = [332, 374];             // detail page Play button
    const OVERLAY_ITEM = [360, 500];     // Movies grid, first card
    let plays = 0, logStart = 0;
    const play = async () => { s.x('xdotool', 'mousemove', ...PLAY.map(String), 'click', '1'); await sleep(6000); plays++; };
    // Ended = the player page tore down after the last load: set_timeline_context is logged when a play starts and
    // clear_timeline_context only when the player is left. (Counting 'unload' or ordering 'stop' misfired: a finished
    // clip logs 'unload' twice, and a re-click during playback lands on the video and pauses it.)
    const ended = () => { const l = readFileSync(`${s.root}/app.log`, 'utf8'); return l.lastIndexOf('[player:cmd] clear_timeline_context') > l.lastIndexOf('[player:cmd] set_timeline_context'); };
    const appLog = () => readFileSync(`${s.root}/app.log`, 'utf8');
    if (name === 'player-overlay') {
      s.x('xdotool', 'mousemove', ...OVERLAY_ITEM.map(String), 'click', '1'); await sleep(8000);
      await play();
      if (!/\[player:events\] first duration=/.test(appLog())) throw new Error('playback did not start (no stream opened in app.log)');
      s.shot(`${outDir}/player-overlay-playing.png`);
    }
    logStart = appLog().length;
    if (withFrames) frames = await startFrames(s.display, s.root);
    const pid = s.appPid(); if (!pid) throw new Error('app pid not found');
    const child = spawn('node', ['scripts/perf/sample.mjs', '--root-pid', String(pid), '--duration', String(duration), '--interval', '2',
      '--scenario', name, '--out', `${outDir}/${name}.json`, '--data-dir', `${s.root}/data`, '--data-dir', `${s.root}/config`, '--data-dir', `${s.root}/cache`],
      { stdio: 'inherit' });
    const done = new Promise(r => child.on('exit', c => r(c ?? 1)));
    let finished = false; done.then(() => { finished = true; });
    // Drive input while sampling: scroll soak = wheel down 25 notches then up 25, ~every 1 s at the content area;
    // search = type a query, clear, repeat every 20 s.
    let n = 0;
    if (name === 'watch-together') {
      // every 60 s the guest sends Pause, then Play, then Seek so the host handles real sync traffic
      let k = 0;
      while (!finished) {
        await Promise.race([sleep(60000), done]); if (finished) break;
        const now = Date.now(), ct = 5 + (k % 5), kind = ['pause', 'play', 'seek'][k++ % 3];
        guest.send({ type: kind, current_time: ct, timestamp: now });
      }
      console.log('guest events', guest.events.length, 'closed', guest.closed, 'sent', guest.sent);
    }
    while (!finished && (NAV[name] || name === 'search')) {
      if (name === 'player-overlay') {
        // every 15 s: move the mouse over the video (overlay shows), then leave it still so the overlay hides again.
        // The QA items are short clips: when one ends the app unloads back to its detail page, so press Play again
        // (checked every second, so the screen is never left on the detail page for long).
        if (ended()) await play();
        for (const [x, y] of [[700, 500], [760, 540], [820, 520]]) { s.x('xdotool', 'mousemove', String(x), String(y)); await sleep(300); }
        if (n++ === 0) { await sleep(500); s.shot(`${outDir}/player-overlay-shown.png`); }
        for (let i = 0; i < 14 && !finished; i++) { await Promise.race([sleep(1000), done]); if (!finished && ended()) await play(); }
        if (n === 1 && !finished) s.shot(`${outDir}/player-overlay-hidden.png`);
      } else if (name === 'filters') {
        // toggle the Unwatched filter on/off every 10 s (re-queries and re-renders the 320-show grid)
        s.x('xdotool', 'mousemove', '911', '298', 'click', '1'); if (n++ === 0) { await sleep(3000); s.shot(`${outDir}/filters-on.png`); }
        await Promise.race([sleep(10000), done]);
      } else if (name === 'downloads') {
        // first pass: Download the first 3 movies (12 s per detail page so the layout is settled), then sit on the Downloads page.
        // The one-time setup passes here and in downloads-pause use plain sleeps, not races with the sampler: once a short
        // run had ended they fired every remaining click at once and the page screenshot showed wherever that landed.
        // The QA fixtures are ~28 MB each and finish in seconds, so pause/resume cannot be exercised with them.
        if (n === 0) {
          for (const x of [500, 740, 985]) {
            s.x('xdotool', 'mousemove', String(x), '440', 'click', '1'); await sleep(12000);
            s.x('xdotool', ...at(DOWNLOAD)); await sleep(3000);
            s.x('xdotool', ...at(BACK)); await sleep(5000);
          }
          s.x('xdotool', ...at(RAIL.downloads)); await sleep(6000); s.shot(`${outDir}/downloads-page.png`);
        }
        n++; await Promise.race([sleep(20000), done]);
      } else if (name === 'downloads-pause') {
        // queue: Prexu QA 4K Subtitled (317 MB) via search, then two small movies from the Movies grid; then every 90 s
        // Pause all for 15 s and Resume all (Downloads page buttons: Pause all (1027,321), Resume all (1113,321); BAD-804).
        if (n === 0) {
          const dl = async () => { await sleep(12000); s.x('xdotool', ...at(DOWNLOAD)); await sleep(3000); };
          s.x('xdotool', ...at(SEARCH)); s.x('xdotool', 'type', '--delay', '100', '4K Subtitled'); await sleep(4000);
          s.x('xdotool', 'key', 'Return'); await sleep(5000);
          s.x('xdotool', 'mousemove', '368', '460', 'click', '1'); await dl();                 // first search result
          for (const x of [740, 985]) {
            // The search page scrolls the rail; Home (logo) brings it back to the top so Movies is at its fresh-launch spot.
            s.x('xdotool', ...at(RAIL.logo)); await sleep(3000);
            s.x('xdotool', ...at(RAIL.movies)); await sleep(8000);
            s.x('xdotool', 'mousemove', String(x), '440', 'click', '1'); await dl();
          }
          s.x('xdotool', ...at(RAIL.downloads)); await sleep(6000); s.shot(`${outDir}/downloads-pause-queue.png`);
        }
        await Promise.race([sleep(90000), done]); if (finished) break;
        s.x('xdotool', 'mousemove', '1027', '321', 'click', '1'); await Promise.race([sleep(3000), done]); if (n === 0) s.shot(`${outDir}/downloads-pause-paused.png`);
        await Promise.race([sleep(12000), done]); s.x('xdotool', 'mousemove', '1113', '321', 'click', '1'); n++;
      } else if (name === 'detail') {
        // open first show detail, hold 20 s, go back, repeat
        s.x('xdotool', 'mousemove', '500', '440', 'click', '1'); await Promise.race([sleep(4000), done]); if (n++ === 0) s.shot(`${outDir}/detail-page.png`);
        await Promise.race([sleep(16000), done]); s.x('xdotool', 'mousemove', '415', '126', 'click', '1'); await Promise.race([sleep(4000), done]);
      } else if (NAV[name]) {
        const btn = Math.floor(n / 25) % 2 === 0 ? '5' : '4';
        s.x('xdotool', 'mousemove', '900', '500', 'click', btn); n++; await Promise.race([sleep(1000), done]);
      } else {
        s.x('xdotool', 'mousemove', '720', '126', 'click', '1', 'key', 'ctrl+a'); s.x('xdotool', 'type', '--delay', '120', ['Prexu', 'QA', 'Detail', 'Grid'][n++ % 4]);
        await Promise.race([sleep(4000), done]); if (n === 1) s.shot(`${outDir}/search-results.png`);
        s.x('xdotool', 'key', 'ctrl+a', 'BackSpace'); await Promise.race([sleep(16000), done]);
      }
    }
    code = await done;
    // Record which visual-effects level the run measured (BAD-809), from the app's `ui:effects` log lines.
    // requested: PERF_FX_LEVEL, or "auto" when unset. autoGuess: what Auto resolves to on this machine (expected
    // "reduced" under llvmpipe). applied: the last switch change the app logged, or null — on the measured
    // relaunch the stored guess is usually applied before the webview logger is up, so that line can be missing.
    {
      const f = `${outDir}/${name}.json`, log = appLog();
      const last = re => { const m = [...log.matchAll(re)].pop(); try { return m ? JSON.parse(m[1]) : null; } catch { return null; } };
      try {
        const r = JSON.parse(readFileSync(f, 'utf8'));
        r.fxEffects = { requested: fxLevel || 'auto', overrides: fxOverrides,
          autoGuess: last(/\[ui:effects\] auto first guess (\{.*\})/g), applied: last(/\[ui:effects\] visual effects applied (\{.*\})/g) };
        writeFileSync(f, JSON.stringify(r, null, 2)); console.log('fx effects', JSON.stringify(r.fxEffects));
      } catch (e) { console.error('fx effects: cannot record in', f, e.message); }
    }
    if (name === 'player-overlay') {
      // Playback gate (BAD-800): a run that stalled or paused after the first Play click is an idle app, not
      // the overlay. Mark it invalid in its result file (both gate classes) and exit 3 like any discarded run.
      const log = appLog().slice(logStart), samples = mpvStats(log).length;
      const reason = playbackInvalidReason({ plays, samples });
      const f = `${outDir}/${name}.json`;
      try {
        const r = JSON.parse(readFileSync(f, 'utf8'));
        r.playback = { plays, mpvStatsSamples: samples, valid: !reason };
        if (reason) {
          Object.assign(r, { valid: false, validTiming: false, validResources: false });
          r.invalidReason = r.invalidReason ? `${r.invalidReason}; ${reason}` : reason;
          writeFileSync(`${outDir}/${name}-player-log.txt`, playerLogTail(appLog()).join('\n') + '\n');
          console.error('INVALID:', reason);
          if (code === 0) code = 3;
        }
        writeFileSync(f, JSON.stringify(r, null, 2));
      } catch (e) { console.error('playback gate: cannot update', f, e.message); code = code || 1; }
    }
    if (frames) {
      const out = { scenario: name, ...(await frames.stop()) };
      frames = null;
      if (name === 'player-overlay') {
        // the app's own mpv render stats ([player:stats], every 5 s while playing) for the same window
        const st = mpvStats(appLog().slice(logStart));
        const med = a => { const v = [...a].sort((x, y) => x - y); return v.length ? v[v.length >> 1] : null; };
        out.mpv = { samples: st.length, frameDrops: st.reduce((a, b) => a + b.drops, 0), renderMsP50Median: med(st.map(x => x.p50)), renderMsP95Median: med(st.map(x => x.p95)), plays };
      }
      writeFileSync(`${outDir}/${name}-frames.json`, JSON.stringify(out, null, 2)); console.log('frames', JSON.stringify(out));
    }
  }
} catch (e) { console.error('FAILED:', e.message); code = 1; }
finally { try { await frames?.stop(); } catch {} try { guest?.close(); } catch {} if (relay) try { process.kill(-relay.pid, 'SIGTERM'); } catch {} if (proxy) try { process.kill(-proxy.pid, 'SIGTERM'); } catch {} await s.stop(); }
process.exit(code);
