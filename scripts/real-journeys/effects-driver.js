/**
 * Visual effects levels in the real Tauri webview against the QA server
 * (prexu-6blw.3 / BAD-683). Window size comes from PREXU_JOURNEY_EFFECTS_SIZE.
 *
 * First launch (fresh profile, Auto):
 *   - the Auto first guess from the real get_hardware_hints is read and reported;
 *   - forced choppy run: Xvfb renders in software, so the real first guess is
 *     Reduced and the monitor would never run. The driver sets the Auto guess
 *     to Full (what a GPU machine gets), then scrolls the library while every
 *     frame is made to take ~70 ms. Auto must switch to Reduced once, with one
 *     message, and keep scrolling choppy without a second message.
 * After a real process restart:
 *   - the Auto correction is still in force, and no message shows again;
 *   - manual Full and Reduced: home, library and detail screenshots, checking
 *     the root attributes and a computed style per level;
 *   - manual Full under forced choppiness stays Full with no message.
 */
import { getAuth, getServer } from '/src/services/storage/index.ts';
import {
  getVisualEffectsState, setAutoGuess, setEffectsLevel,
} from '/src/hooks/useVisualEffects.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const restarted = __JOURNEY_RESTARTED__;
const size = __EFFECTS_SIZE__;
const MESSAGE = 'Visual effects reduced to keep things smooth. Change in Settings.';
// The 520-item QA grid section: tall enough to scroll at 1920x1080.
const GRID = /QA Grid/i;
const NON_LIBRARY = new Set(['Home', 'Playlists', 'Downloads', 'Requests', 'Toggle sidebar']);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 60000, label = '') {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(50); }
  throw new Error(`deadline ${label} fx=${fx()} monitor=${getVisualEffectsState().monitorChoppiness} path=${location.pathname} messages=${messageCount()}`);
}
async function emit(journey, status = 'PASS') {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function post(path, body) {
  const response = await fetch(`${endpoint}/${path}`, { method: 'POST', body });
  if (!response.ok) throw new Error(path);
}
const shot = name => post('screenshot', `effects-${size}-${name}`);
const main = () => document.querySelector('main');
const nav = () => document.querySelector('nav[aria-label="Main navigation"]');
const messageCount = () => [...document.body.querySelectorAll('*')]
  // Visible toasts only: the screen-reader announcer keeps the last message in a 1 px live region.
  .filter(el => el.childElementCount === 0 && el.textContent.trim() === MESSAGE && el.getBoundingClientRect().width > 20).length;
const fx = () => ['animations', 'blur', 'backdrops'].map(n => document.documentElement.getAttribute(`data-fx-${n}`) ?? 'on').join(',');
const report = {};

function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}

async function openLibrary(title = /movie/i) {
  await until(() => nav() && [...nav().querySelectorAll('button[data-section-key]')].some(el => !NON_LIBRARY.has(el.dataset.tip)));
  const candidates = [...nav().querySelectorAll('button[data-section-key]')].filter(el => !NON_LIBRARY.has(el.dataset.tip));
  (candidates.find(el => title.test(el.dataset.tip)) || candidates[0]).click();
  await until(() => location.pathname.startsWith('/library/'), 60000, 'library-route');
  await until(() => document.querySelector('[data-grid-index]'), 60000, 'grid');
}

/** Scroll the library for `ms` while every frame takes ~`frameCostMs` of main-thread work. */
async function choppyScroll(ms, frameCostMs = 70) {
  const scroller = scrollerOf(document.querySelector('[data-grid-index]'));
  const max = scroller.scrollHeight - scroller.clientHeight;
  if (max < 200) throw new Error(`no-scroll-room ${scroller.tagName}.${scroller.className} max=${max}`);
  let scrolls = 0;
  const counted = () => { scrolls++; };
  document.addEventListener('scroll', counted, { capture: true, passive: true });
  let running = true;
  const burn = () => {
    if (!running) return;
    const end = performance.now() + frameCostMs;
    while (performance.now() < end) { /* forced frame cost */ }
    scroller.scrollTop = (scroller.scrollTop + 40) % Math.max(1, max);
    requestAnimationFrame(burn);
  };
  requestAnimationFrame(burn);
  await sleep(ms);
  running = false;
  document.removeEventListener('scroll', counted, { capture: true });
  report.scrollEvents = [...(report.scrollEvents || []), scrolls];
  await sleep(300);
}

/** The element that actually scrolls the library grid. */
function scrollerOf(el) {
  for (let node = el?.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (/(auto|scroll)/.test(overflowY) && node.scrollHeight - node.clientHeight > 200) return node;
  }
  return document.scrollingElement || main();
}

/** Computed styles that tell the levels apart on the current screen. */
function computed() {
  const blurred = document.querySelector('[style*="backdrop-filter"]');
  return {
    fx: fx(),
    backdropFilter: blurred ? getComputedStyle(blurred).backdropFilter || getComputedStyle(blurred).webkitBackdropFilter : null,
    fxMotion: getComputedStyle(document.documentElement).getPropertyValue('--fx-motion').trim(),
  };
}

async function screens(level) {
  const expected = level === 'full' ? 'on,on,on' : 'off,off,off';
  setEffectsLevel(level);
  await until(() => fx() === expected, 5000);
  const seen = {};
  go('/');
  await until(() => document.querySelector('[data-testid="hero-backdrop"]') || main()?.textContent.includes('Continue Watching'), 30000).catch(() => {});
  await sleep(4000);
  seen.home = computed();
  await shot(`${level}-home`);
  await openLibrary();
  await sleep(3000);
  seen.library = computed();
  await shot(`${level}-library`);
  go('/item/17'); // Prexu QA Seasons
  await until(() => main()?.textContent.includes('Prexu QA Seasons'));
  await sleep(4000);
  seen.detail = computed();
  await shot(`${level}-detail`);
  if (Object.values(seen).some(s => s.fx !== expected)) throw new Error('fx-attrs');
  if (level === 'reduced' && Object.values(seen).some(s => s.backdropFilter && s.backdropFilter !== 'none')) throw new Error('blur-left');
  report[level] = seen;
}

async function run() {
  let stage = 'native-login';
  try {
    if (!(await getAuth())?.authToken) {
      const { clickSignIn } = await import('/scripts/real-journeys/driver-ui.js');
      await clickSignIn();
    }
    await until(async () => Boolean((await getAuth())?.authToken));
    await until(async () => {
      const server = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'));
      if (server) server.click();
      return (await getServer())?.name === 'Prexu QA Test Server';
    });
    if (!restarted) await emit(stage);
    await post('resize', '');
    await sleep(2000);

    stage = 'effects-first-guess';
    await until(() => getVisualEffectsState().guess !== null, 20000);
    report.firstGuess = { restarted, guess: getVisualEffectsState().guess, base: getVisualEffectsState().base, fx: fx(), hardwareConcurrency: navigator.hardwareConcurrency };
    await emit(stage);

    if (!restarted) {
      stage = 'effects-auto-switched';
      if (getVisualEffectsState().stored.userChose) throw new Error('profile-not-fresh');
      // A GPU machine's guess; Xvfb's own (software) guess would skip the monitor.
      setAutoGuess({ level: 'full', reasons: [] });
      await until(() => fx() === 'on,on,on' && getVisualEffectsState().monitorChoppiness, 5000, 'full-guess');
      await openLibrary(GRID);
      await sleep(6000); // past the monitor's startup grace
      if (messageCount() !== 0) throw new Error('early-message');
      await choppyScroll(6000);
      await until(() => fx() === 'off,off,off', 3000, 'switch');
      await until(() => messageCount() === 1, 3000, 'message');
      report.autoSwitch = { fx: fx(), stored: getVisualEffectsState().stored, messages: messageCount() };
      await shot('auto-switched-message');
      await emit(stage);

      stage = 'effects-notice-once';
      await choppyScroll(5000);
      await sleep(9000); // the first message times out
      await choppyScroll(5000);
      if (messageCount() !== 0) throw new Error('second-message');
      await emit(stage);
      await post('effects', JSON.stringify(report));
      await post('restart', '');
      return;
    }

    stage = 'effects-persisted-after-restart';
    const s = getVisualEffectsState();
    if (!s.stored.autoReducedForChoppiness || s.base !== 'reduced' || fx() !== 'off,off,off' || s.monitorChoppiness) throw new Error('not-persisted');
    await openLibrary(GRID);
    await sleep(6000);
    await choppyScroll(5000);
    if (messageCount() !== 0) throw new Error('message-again');
    report.afterRestart = { fx: fx(), stored: s.stored };
    await emit(stage);

    stage = 'effects-full-screens';
    await screens('full');
    await emit(stage);
    stage = 'effects-reduced-screens';
    await screens('reduced');
    await emit(stage);

    stage = 'effects-manual-not-overridden';
    setEffectsLevel('full');
    await openLibrary(GRID);
    await sleep(6000);
    await choppyScroll(8000);
    await sleep(1000);
    if (fx() !== 'on,on,on' || messageCount() !== 0) throw new Error('overridden');
    report.manual = { fx: fx(), stored: getVisualEffectsState().stored };
    await emit(stage);
    await post('effects', JSON.stringify(report));
    await emit('native-driver');
  } catch (error) {
    report.error = { stage, message: String(error?.message || error) };
    await post('effects', JSON.stringify(report)).catch(() => {});
    await emit(stage, 'FAIL').catch(() => {});
    await emit('native-driver', 'FAIL');
  }
}
void run();
