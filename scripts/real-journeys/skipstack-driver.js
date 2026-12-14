/**
 * Skip Intro / Skip Credits / Next Episode stack clears the seek bar while the
 * controls are shown (BAD-838), in the real Tauri webview against the QA
 * server. Window size comes from PREXU_JOURNEY_EFFECTS_SIZE (1280x800,
 * 1920x1080, 2560x1080 or 3440x1440).
 *
 * 1. Sign in, open "Prexu QA Markers" S01E01 and press Play, so the app builds
 *    its episode queue and "Next Episode" is offered. Its 240 s episodes are
 *    longer than the 90 s synthetic credits window (no QA episode carries a
 *    Plex credits marker, and "Prexu QA Seasons" episodes are only 60 s).
 * 2. Seek into the end-credits window and wait for the skip stack.
 * 3. Wake the controls with real pointer motion: every stack rect must sit
 *    above the seek block's time labels ("Ends …", remaining time) and the bar.
 * 4. Let the controls auto-hide: the stack drops back to 100 px.
 * 5. Force the "Ends …" label to wrap onto extra lines: the stack follows.
 * 6. Fullscreen with the controls shown: still clear. Leave fullscreen.
 * Stops the player before the countdown/auto-advance can start the next episode.
 */
import { getAuth, getServer } from '/src/services/storage/index.ts';
import { invoke } from '/node_modules/@tauri-apps/api/core.js';
import { listen } from '/node_modules/@tauri-apps/api/event.js';
const endpoint = __JOURNEY_ENDPOINT__;
const size = __EFFECTS_SIZE__;
const SHOW_TITLE = 'Prexu QA Markers';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 60000, label = '') {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(50); }
  throw new Error(`deadline ${label} path=${location.pathname}`);
}
async function emit(journey, status = 'PASS') {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function post(path, body) {
  const response = await fetch(`${endpoint}/${path}`, { method: 'POST', body });
  if (!response.ok) throw new Error(path);
}
const shot = name => post('screenshot', `shell-${size}-${name}`);
const input = (action, x, y) => post('input', JSON.stringify({ action, x: Math.round(x), y: Math.round(y) }));
const report = { size, checks: {} };
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
function check(name, ok, detail) {
  report.checks[name] = detail === undefined ? ok : { ok, detail };
  if (!ok) throw new Error(`check ${name} ${JSON.stringify(detail ?? '')}`);
}
const playButton = () => [...document.querySelectorAll('button')].find(b =>
  /^(▶\s*)?(Play|Play from Beginning|Resume.*)$/.test(b.textContent.trim()));
const stack = () => document.querySelector('[data-testid="skip-segment-stack"]');
const chrome = () => document.querySelector('[data-player-bottom-chrome]');
const chromeShown = () => { const c = chrome()?.parentElement; return Boolean(c) && getComputedStyle(c).opacity === '1'; };
const chromeHidden = () => { const c = chrome()?.parentElement; return Boolean(c) && getComputedStyle(c).opacity === '0'; };
const rect = el => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) }; };

/** Layout facts: the stack, its buttons, and the seek block it must clear. */
function facts() {
  const s = stack();
  return {
    window: `${innerWidth}x${innerHeight}`,
    stack: rect(s),
    stackBottomStyle: s?.style.bottom ?? null,
    buttons: s ? [...s.querySelectorAll('button')].map(b => ({ label: b.getAttribute('aria-label'), ...rect(b) })) : [],
    labels: rect(document.querySelector('.pc-seek-labels')),
    ends: rect(document.querySelector('.pc-seek-ends')),
    endsText: document.querySelector('.pc-seek-ends')?.textContent ?? null,
    bar: rect(document.querySelector('.pc-seek-bar')),
    chromeShown: chromeShown(),
  };
}
/** Every stack rect sits fully above the seek labels (and so above the bar). */
function clearOfSeek(f) {
  if (!f.stack || !f.labels) return false;
  return f.stack.b <= f.labels.t && f.buttons.every(b => b.b <= f.labels.t);
}
async function showChrome(step) {
  await input('move', innerWidth / 2 + step, innerHeight / 3);
  await input('move', innerWidth / 2 + step + 40, innerHeight / 3 + 20);
  await until(chromeShown, 5000, 'chrome-shown');
  // Let the 0.3 s fade and the stack's 0.3 s rise finish.
  await sleep(900);
}
/** Screenshot with the controls held up: capture takes longer than the 3 s auto-hide,
 *  so keep nudging the real pointer (40 px, above the 5 px jitter threshold) meanwhile. */
async function shotShown(name, step) {
  let i = 0, busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await input('move', innerWidth / 2 + step + (i++ % 2) * 40, innerHeight / 3); } finally { busy = false; }
  }, 600);
  try {
    await until(chromeShown, 5000, 'chrome-shown-shot');
    await shot(name);
  } finally { clearInterval(timer); }
}
async function expectHidden() {
  await until(chromeHidden, 8000, 'chrome-hidden');
  await sleep(1200);
}

async function run() {
  let stage = 'native-login';
  let stopped = false;
  try {
    await post('resize', '');
    if (!(await getAuth())?.authToken) {
      await until(() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Sign in with Plex'), 60000, 'signin');
      const { clickSignIn } = await import('/scripts/real-journeys/driver-ui.js');
      await clickSignIn();
    }
    await until(async () => Boolean((await getAuth())?.authToken));
    await until(async () => {
      const server = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'));
      if (server) server.click();
      return (await getServer())?.name === 'Prexu QA Test Server';
    });
    await emit(stage);
    await post('resize', '');
    await sleep(2000);

    stage = 'skipstack-start';
    const server = await getServer();
    const auth = `X-Plex-Token=${encodeURIComponent(server.accessToken)}`;
    const getJson = async path => (await fetch(`${server.uri}${path}${path.includes('?') ? '&' : '?'}${auth}`, { headers: { Accept: 'application/json' } })).json();
    const sections = (await getJson('/library/sections')).MediaContainer.Directory.filter(d => d.type === 'show');
    let show;
    for (const sec of sections) {
      show = ((await getJson(`/library/sections/${sec.key}/all`)).MediaContainer.Metadata || []).find(m => m.title === SHOW_TITLE);
      if (show) break;
    }
    if (!show) throw new Error('no fixture show');
    const SHOW_KEY = show.ratingKey;
    const leaves = await getJson(`/library/metadata/${SHOW_KEY}/allLeaves`);
    const eps = leaves.MediaContainer.Metadata || [];
    const first = eps.find(e => e.parentIndex === 1 && e.index === 1) || eps[0];
    if (!first) throw new Error('no episodes');
    report.fixture = { show: SHOW_KEY, episode: first.ratingKey, title: first.title, episodes: eps.length, durationMs: first.duration };
    // A Play button from the previous page (Home's hero) can still be in the DOM right
    // after navigating; clicking it plays the wrong item. Wait for a new one.
    const stale = new Set(document.querySelectorAll('button'));
    go(`/item/${first.ratingKey}`);
    let button;
    await until(() => (button = playButton()) && !stale.has(button), 60000, 'play-button');
    let time = 0, duration = 0;
    const unlistenTime = await listen('player://time-pos', e => { time = e.payload; });
    const unlistenDur = await listen('player://duration', e => { duration = e.payload; });
    try {
      button.click();
      await until(() => time > 1 && duration > 0, 90000, 'playback');
      await sleep(1000);
      const total = duration;
      report.durationS = total;
      if (Math.abs(total - first.duration / 1000) > 5) throw new Error(`wrong item playing: ${total}s, expected ${first.duration / 1000}s`);
      // 45 s before the end: inside the credits window (marker or synthetic).
      await invoke('player_seek', { seconds: Math.max(1, total - 45) });
      await until(() => time > total - 50, 15000, 'seeked');
      await until(() => stack(), 20000, 'skip-stack');
    } finally { unlistenTime(); unlistenDur(); }
    await emit(stage);

    stage = 'skipstack-shown';
    await showChrome(0);
    report.shown = facts();
    check('shown-clear-of-seek', clearOfSeek(report.shown), report.shown);
    check('shown-next-episode', report.shown.buttons.some(b => b.label === 'Next Episode'), report.shown.buttons.map(b => b.label));
    await shotShown('skipstack-controls-shown', 0);
    await emit(stage);

    stage = 'skipstack-hidden';
    await expectHidden();
    report.hidden = facts();
    check('hidden-rest', report.hidden.stackBottomStyle === '100px', report.hidden.stackBottomStyle);
    check('hidden-lower', report.hidden.stack.b > report.shown.stack.b, { shown: report.shown.stack, hidden: report.hidden.stack });
    await shot('skipstack-controls-hidden');
    await emit(stage);

    stage = 'skipstack-long-ends';
    const style = document.createElement('style');
    style.textContent = '.pc-seek-ends{display:inline-block;max-width:4ch;white-space:normal;}';
    document.head.appendChild(style);
    await showChrome(-80);
    report.longEnds = facts();
    await shotShown('skipstack-long-ends', -80);
    style.remove();
    check('long-ends-taller', report.longEnds.labels.b - report.longEnds.labels.t > report.shown.labels.b - report.shown.labels.t, { long: report.longEnds.labels, normal: report.shown.labels });
    check('long-ends-clear-of-seek', clearOfSeek(report.longEnds), report.longEnds);
    await emit(stage);

    stage = 'skipstack-fullscreen';
    await showChrome(60);
    document.querySelector('[aria-label="Fullscreen"]')?.click();
    report.enteredFullscreen = await until(() => document.querySelector('[aria-label="Exit fullscreen"]'), 5000, 'fs').then(() => true, () => false);
    await sleep(1500);
    await showChrome(-40);
    report.fullscreen = facts();
    check('fullscreen-clear-of-seek', clearOfSeek(report.fullscreen), report.fullscreen);
    await shotShown('skipstack-fullscreen', -40);
    document.querySelector('[aria-label="Exit fullscreen"]')?.click();
    await sleep(1000);
    await emit(stage);

    await invoke('player_stop').catch(() => {});
    stopped = true;
    await post('effects', JSON.stringify(report));
    await emit('native-driver');
  } catch (error) {
    report.failure = { stage, message: String(error?.message || error) };
    try { report.atFailure = facts(); } catch { /* no player */ }
    if (!stopped) await invoke('player_stop').catch(() => {});
    await post('effects', JSON.stringify(report)).catch(() => {});
    await emit(stage, 'FAIL').catch(() => {});
    await emit('native-driver', 'FAIL');
  }
}
void run();
