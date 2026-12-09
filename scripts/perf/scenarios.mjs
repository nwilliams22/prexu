#!/usr/bin/env node
// Scenario driver. Usage: node scripts/perf/scenarios.mjs <cold-start|idle-home> [--duration S] [--out DIR]
// Requires PREXU_QA_PLEX_AUTH. Release binary via PERF_APP (default src-tauri/target/release/prexu).
import { spawnSync, spawn } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { startSession, sleep } from './session.mjs';

const [name, ...rest] = process.argv.slice(2);
const opt = (k, d) => { const i = rest.indexOf('--' + k); return i < 0 ? d : rest[i + 1]; };
const outDir = opt('out', 'scripts/perf/results'); mkdirSync(outDir, { recursive: true });
const duration = Number(opt('duration', 600));
if (!['cold-start', 'idle-home', 'idle-threads', 'minimised', 'movies-scroll', 'tv-scroll', 'grid-scroll', 'search', 'filters', 'detail', 'downloads', 'offline'].includes(name)) { console.error('scenario: cold-start | idle-home'); process.exit(2); }

const s = await startSession({});
const frameHash = f => { s.shot(f); return createHash('md5').update(readFileSync(f)).digest('hex'); };
const shotFile = `${s.root}/f.png`;
let code = 0;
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
  await s.relaunch();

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
    const NAV = { 'movies-scroll': [235, 368], 'tv-scroll': [243, 492], 'grid-scroll': [258, 614], filters: [243, 492], detail: [243, 492], downloads: [235, 368] };
    if (NAV[name]) { s.x('xdotool', 'mousemove', ...NAV[name].map(String), 'click', '1'); await sleep(8000); s.shot(`${outDir}/${name}-grid.png`); }
    const pid = s.appPid(); if (!pid) throw new Error('app pid not found');
    const child = spawn('node', ['scripts/perf/sample.mjs', '--root-pid', String(pid), '--duration', String(duration), '--interval', '2',
      '--scenario', name, '--out', `${outDir}/${name}.json`, '--data-dir', `${s.root}/data`, '--data-dir', `${s.root}/config`, '--data-dir', `${s.root}/cache`],
      { stdio: 'inherit' });
    const done = new Promise(r => child.on('exit', c => r(c ?? 1)));
    let finished = false; done.then(() => { finished = true; });
    // Drive input while sampling: scroll soak = wheel down 25 notches then up 25, ~every 1 s at the content area;
    // search = type a query, clear, repeat every 20 s.
    let n = 0;
    while (!finished && (NAV[name] || name === 'search')) {
      if (name === 'filters') {
        // toggle the Unwatched filter on/off every 10 s (re-queries and re-renders the 320-show grid)
        s.x('xdotool', 'mousemove', '1041', '264', 'click', '1'); if (n++ === 0) { await sleep(3000); s.shot(`${outDir}/filters-on.png`); }
        await Promise.race([sleep(10000), done]);
      } else if (name === 'downloads') {
        // first pass: Download the first 3 movies (12 s per detail page so the layout is settled), then sit on the Downloads page.
        // The QA fixtures are ~28 MB each and finish in seconds, so pause/resume cannot be exercised with them.
        if (n === 0) {
          for (const x of [500, 740, 985]) {
            s.x('xdotool', 'mousemove', String(x), '440', 'click', '1'); await Promise.race([sleep(12000), done]);
            s.x('xdotool', 'mousemove', '1382', '321', 'click', '1'); await Promise.race([sleep(3000), done]);
            s.x('xdotool', 'mousemove', '415', '126', 'click', '1'); await Promise.race([sleep(5000), done]);
          }
          s.x('xdotool', 'mousemove', '250', '266', 'click', '1'); await Promise.race([sleep(6000), done]); s.shot(`${outDir}/downloads-page.png`);
        }
        n++; await Promise.race([sleep(20000), done]);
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
  }
} catch (e) { console.error('FAILED:', e.message); code = 1; }
finally { await s.stop(); }
process.exit(code);
