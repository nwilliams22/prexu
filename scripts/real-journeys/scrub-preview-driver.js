import { getAuth, getServer } from '/src/services/storage/index.ts';
import { setEffectsLevel } from '/src/hooks/useVisualEffects.ts';
import { listen } from '/node_modules/@tauri-apps/api/event.js';
const endpoint = __JOURNEY_ENDPOINT__;
const size = __EFFECTS_SIZE__;
const MOVIE_KEY = '13';
const SHOW_KEY = '17';
const PERF_WINDOW_MS = 20000;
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
const key = name => post('input', JSON.stringify({ action: 'key', key: name, x: 0, y: 0 }));
const fx = () => ['animations', 'blur', 'backdrops'].map(n => document.documentElement.getAttribute(`data-fx-${n}`) ?? 'on').join(',');
const report = { size, checks: {} };
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
async function level(l) {
  setEffectsLevel(l);
  await until(() => fx() === (l === 'full' ? 'on,on,on' : 'off,off,off'), 5000, `fx-${l}`);
  await sleep(600);
}
function check(name, ok, detail) {
  report.checks[name] = detail === undefined ? ok : { ok, detail };
  if (!ok) throw new Error(`check ${name} ${JSON.stringify(detail ?? '')}`);
}
const center = el => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
const rect = el => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) }; };
const overlap = (a, b) => Boolean(a && b && a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b);
const seek = () => document.querySelector('[role="slider"][aria-label="Seek"]');
const byLabel = l => [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === l);
const playButton = () => [...document.querySelectorAll('button')].find(b =>
  /^(▶\s*)?(Play|Play from Beginning|Resume.*)$/.test(b.textContent.trim()));
const speedSelect = () => document.querySelector('select[aria-label="Playback speed"]');
function chromeHidden() {
  for (let el = speedSelect() || byLabel('Stop'); el; el = el.parentElement) {
    if (Number(getComputedStyle(el).opacity) < 0.05) return true;
  }
  return false;
}
/** The bottom bar: the nearest ancestor of the seek bar that also holds Stop. */
function bar() {
  for (let el = seek(); el; el = el.parentElement) if (el.contains(byLabel('Stop'))) return el;
  return null;
}
const controlName = el => el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent.trim().slice(0, 40);
function controls() {
  const root = bar();
  if (!root) return [];
  return [...root.querySelectorAll('button, select, [role="slider"]')]
    .filter(el => el.getBoundingClientRect().width > 0)
    .map(el => controlName(el));
}
async function showControls() {
  const [x, y] = [innerWidth / 2, innerHeight / 3];
  await input('move', x, y);
  await sleep(150);
  await input('move', x + 20, y + 10);
  await until(() => byLabel('Stop') && !chromeHidden(), 5000, 'controls-shown');
}
async function realClick(el) {
  const [x, y] = center(el);
  await input('click', x, y);
}
async function pause() {
  await showControls();
  await realClick(byLabel('Pause'));
  await until(() => byLabel('Play'), 5000, 'paused');
  await sleep(800);
}
async function more(name) {
  const btn = byLabel('More controls');
  if (!btn) return null;
  await realClick(btn);
  await sleep(500);
  const items = [...document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button, [role="menu"] select')]
    .filter(el => el.getBoundingClientRect().width > 0).map(controlName);
  await shot(name);
  await key('Escape');
  await sleep(400);
  await showControls();
  return items;
}
async function startPlayback(path) {
  // The previous page (for example the movie detail after Stop) also has a
  // Play button, so only accept one rendered after the navigation.
  const stale = new Set(document.querySelectorAll('button'));
  go(path);
  let button;
  await until(() => (button = playButton()) && !stale.has(button), 60000, 'play-button');
  await sleep(500);
  let time = 0;
  const unlisten = await listen('player://time-pos', e => { time = e.payload; });
  try {
    (playButton() || button).click();
    await until(() => time > 1, 90000, 'playback');
  } finally { unlisten(); }
  await sleep(1500);
}
async function settleImages(root, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (![...root.querySelectorAll('img')].some(i => !i.complete || i.naturalWidth === 0)) return true;
    await sleep(200);
  }
  return false;
}
async function serverJson(path) {
  const server = await getServer();
  const url = `${server.uri}${path}${path.includes('?') ? '&' : '?'}X-Plex-Token=${encodeURIComponent(server.accessToken)}`;
  return (await fetch(url, { headers: { Accept: 'application/json' } })).json();
}

async function run() {
  let stage = 'native-login';
  try {
    await post('resize', '');
    if (!(await getAuth())?.authToken) {
      const { clickSignIn } = await import('/scripts/real-journeys/driver-ui.js');
      await clickSignIn();
    }
    await until(async () => Boolean((await getAuth())?.authToken));
    await until(async () => {
      const button = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'));
      if (button) button.click();
      return (await getServer())?.name === 'Prexu QA Test Server';
    });
    await emit(stage);
    for (const [ratingKey, indexed] of [['12', false], ['2', true]]) {
      stage = indexed ? 'scrub-index' : 'scrub-no-index';
      const meta = (await serverJson(`/library/metadata/${ratingKey}`)).MediaContainer.Metadata[0];
      const part = meta.Media[0].Part[0];
      check(`${stage}-fixture`, (part.indexes === 'sd') === indexed);
      performance.clearResourceTimings();
      await startPlayback(`/item/${ratingKey}`);
      await pause();
      const indexRequests = () => performance.getEntriesByType('resource').filter(e => {
        const u = new URL(e.name);
        return u.pathname.includes('/indexes/') || (u.searchParams.get('url') || '').includes('/indexes/');
      });
      const before = indexRequests().length;
      await sleep(300);
      check(`${stage}-no-eager-fetch`, before === 0 && indexRequests().length === 0);
      for (const fraction of indexed ? [0.25, 0.75] : [0.5]) {
        const t = seek().getBoundingClientRect();
        await input('move', t.left + t.width * fraction - 6, t.top + t.height / 2);
        await sleep(150);
        await input('move', t.left + t.width * fraction, t.top + t.height / 2);
        await until(() => document.querySelector('[data-testid="seek-preview"]'), 5000, 'preview');
        if (indexed) {
          await until(() => {
            const i = document.querySelector('.pc-seek-preview img');
            return i?.naturalWidth > 0 && getComputedStyle(i).display !== 'none';
          }, 15000, 'indexed-image');
          const image = document.querySelector('.pc-seek-preview img');
          const path = new URL(image.src).searchParams.get('url');
          const expected = Math.floor(meta.duration / 1000 * fraction) * 1000;
          check(`offset-${fraction}`, path.startsWith(`/library/parts/${part.id}/indexes/sd/`) && Math.abs(Number(path.split('/').pop()) - expected) <= 1000);
          report[`image-${fraction}`] = { path, width: image.naturalWidth, height: image.naturalHeight };
        } else {
          await sleep(400);
          check('no-index-time-only', !document.querySelector('.pc-seek-preview img'));
          check('no-index-no-fetch', indexRequests().length === before);
        }
        // Image load and React layout precede the WebKit compositor paint.
        await sleep(800);
        await shot(indexed ? `scrub-index-${fraction * 100}` : 'scrub-no-index');
      }
      report[stage] = { requests: indexRequests().length - before };
      await showControls();
      await realClick(byLabel('Stop'));
      await until(() => !seek(), 10000, 'stopped');
      await emit(stage);
    }
    await post('effects', JSON.stringify(report));
    await emit('native-driver');
  } catch (error) {
    report.failure = { stage, message: String(error?.message || error) };
    await post('effects', JSON.stringify(report)).catch(() => {});
    await emit(stage, 'FAIL').catch(() => {});
    await emit('native-driver', 'FAIL');
  }
}
void run();
