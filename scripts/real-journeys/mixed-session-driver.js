import { clickSignIn } from '/scripts/real-journeys/driver-ui.js';
/** Mixed-session leak driver (BAD-698). Loaded only by the native journey
 *  launcher with PREXU_JOURNEY_MIXED_SESSION=1. After a real PIN sign-in it
 *  loops, without reloading the page, through: home, each library section
 *  (scrolled), the QA Seasons and QA Pattern detail pages, a short play/stop
 *  of QA Pattern, two settings categories and an idle period, until
 *  PREXU_JOURNEY_MIXED_SECONDS have elapsed. Each cycle posts in-page counters (live JS
 *  timers, DOM nodes) to the launcher, which appends them to a JSONL file for
 *  scripts/perf/sample.mjs. A stop before 60 s preserves the fixture's watched
 *  state; the launcher restores and checks it at the end. */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
import { getLibrarySections } from '/src/services/plex-library/base.ts';
import { getLibraryItems } from '/src/services/plex-library/filter.ts';
import { listen } from '/node_modules/@tauri-apps/api/event.js';
const endpoint = __JOURNEY_ENDPOINT__;
const seconds = __MIXED_SECONDS__;
// PREXU_JOURNEY_MIXED_DETAILS=<n> (BAD-729): also open the first n library items' detail pages each cycle.
const detailCount = __MIXED_DETAILS__;

// Count live JS timers created after this module loaded. The driver keeps its
// own sleeps on the originals so they do not inflate the count.
const raw = { setTimeout, clearTimeout, setInterval, clearInterval };
const liveTimeouts = new Set(), liveIntervals = new Set();
window.setTimeout = function (fn, ms, ...rest) {
  const id = raw.setTimeout.call(window, (...a) => { liveTimeouts.delete(id); return typeof fn === 'function' ? fn(...a) : undefined; }, ms, ...rest);
  liveTimeouts.add(id); return id;
};
window.clearTimeout = id => { liveTimeouts.delete(id); raw.clearTimeout.call(window, id); };
window.setInterval = function (...a) { const id = raw.setInterval.apply(window, a); liveIntervals.add(id); return id; };
window.clearInterval = id => { liveIntervals.delete(id); raw.clearInterval.call(window, id); };

const sleep = ms => new Promise(resolve => raw.setTimeout.call(window, resolve, ms));
async function until(fn, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(200); }
  throw new Error('deadline');
}
async function emit(journey, status) {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function post(route, body) {
  const response = await fetch(`${endpoint}/${route}`, { method: 'POST', body });
  if (!response.ok) throw new Error(route);
}
const buttons = () => [...document.querySelectorAll('button')];
const button = label => buttons().find(b => b.getAttribute('aria-label') === label || b.title === label || b.textContent.trim() === label);
const heading = text => [...document.querySelectorAll('h1,h2')].some(h => h.textContent.trim() === text);
// Router navigation without a reload: a reload would reset the heap the run is measuring.
function go(path) {
  if (location.pathname === path) return;
  history.pushState({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
}
async function nav(label, path) {
  const b = button(label);
  if (b) b.click(); else go(path);
  await until(() => location.pathname === path || location.pathname.startsWith(`${path}/`), 15000);
  await sleep(4000);
}
let scrolledPx = 0;
// The page's tallest overflowing element (the library grid's virtual scroller, or the document).
function scroller() {
  let best = document.scrollingElement, extra = best.scrollHeight - best.clientHeight;
  for (const el of document.querySelectorAll('main, main *')) {
    const d = el.scrollHeight - el.clientHeight;
    if (d > extra && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) { best = el; extra = d; }
  }
  return best;
}
async function scrollMain(steps) {
  const el = scroller();
  for (let i = 0; i < steps; i++) { el.scrollBy(0, 600); await sleep(300); }
  scrolledPx += el.scrollTop;
  el.scrollTo(0, 0);
}

async function run() {
  let stage = 'native-login';
  try {
    await saveRelayUrl('ws://127.0.0.1:1/ws');
    await clickSignIn();
    await until(async () => Boolean((await getAuth())?.authToken));
    await until(async () => {
      buttons().find(b => b.textContent.includes('Prexu QA Test Server'))?.click();
      return (await getServer())?.name === 'Prexu QA Test Server';
    });
    await emit(stage, 'PASS');
    stage = 'mixed-session';
    const server = await getServer();
    const sections = (await getLibrarySections(server.uri, server.accessToken)).map(s => ({ key: s.key, title: s.title }));
    if (!sections.length) throw new Error('sections');
    const detailKeys = [];
    for (const s of sections) {
      if (detailKeys.length >= detailCount) break;
      const page = await getLibraryItems(server.uri, server.accessToken, s.key, { start: 0, size: detailCount - detailKeys.length });
      detailKeys.push(...page.items.map(i => i.ratingKey));
    }
    let time = 0;
    const unlisten = await listen('player://time-pos', event => { time = event.payload; });
    await until(() => location.pathname === '/' && buttons().length > 3, 30000);
    await sleep(5000);
    await post('ready', '');
    const end = Date.now() + seconds * 1000;
    let cycle = 0, errors = 0, plays = 0;
    const failedSteps = {}, failReasons = {}, failures = [];
    // BAD-811: record which throw fired and what the page showed, so a failing step names its cause.
    const label = b => (b.getAttribute('aria-label') || b.title || b.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    const step = async (name, fn) => {
      if (Date.now() >= end) return;
      try { await fn(); } catch (e) {
        errors++; failedSteps[name] = (failedSteps[name] || 0) + 1;
        const reason = `${name}:${/^[a-z0-9-]{1,30}$/.test(e?.message) ? e.message : 'other'}`;
        failReasons[reason] = (failReasons[reason] || 0) + 1;
        if (failures.length < 12) failures.push({ cycle, reason, path: location.pathname.slice(0, 60), time: Math.round(time * 10) / 10,
          headings: [...document.querySelectorAll('h1,h2')].slice(0, 8).map(h => h.textContent.trim().slice(0, 40)),
          buttons: buttons().slice(0, 60).map(label).filter(Boolean) });
        if (button('Stop')) button('Stop').click(); // never leave a player running into the next cycle
        go('/'); await sleep(2000);
      }
    };
    const within = async (fn, timeout, reason) => { try { await until(fn, timeout); } catch { throw new Error(reason); } };
    while (Date.now() < end) {
      cycle++;
      await step('home', async () => { await nav('Home', '/'); await scrollMain(4); });
      for (const s of sections) await step('library', async () => { await nav(s.title, `/library/${s.key}`); await scrollMain(8); });
      await step('detail-seasons', async () => { go('/item/17'); await until(() => heading('Prexu QA Seasons'), 20000); await sleep(3000); });
      for (const key of detailKeys) await step('detail-browse', async () => { go(`/item/${key}`); await until(() => document.querySelector('h1'), 20000); await sleep(1500); });
      await step('detail-pattern', async () => { go('/item/2'); await until(() => heading('Prexu QA Pattern'), 20000); await sleep(2000); });
      await step('play-stop', async () => {
        if (location.pathname !== '/item/2') { go('/item/2'); await within(() => heading('Prexu QA Pattern'), 20000, 'no-detail'); }
        time = 0;
        const start = button('Play from Beginning') || buttons().find(b => b.textContent.trim() === '▶ Play');
        if (!start) throw new Error('no-play-button');
        start.click();
        await within(() => time >= 8, 45000, 'time-below-8');
        if (time >= 55) throw new Error('watch-state'); // never let the fixture reach the watched threshold
        await within(() => button('Stop'), 5000, 'no-stop-button');
        button('Stop').click();
        await within(() => !button('Stop'), 15000, 'stop-stuck');
        plays++;
        await sleep(2000);
      });
      await step('settings', async () => { await nav('Settings', '/settings'); go('/settings/playback'); await sleep(3000); go('/settings/appearance'); await sleep(3000); });
      await step('idle', async () => { go('/'); await sleep(Math.min(30000, Math.max(0, end - Date.now()))); });
      await post('stats', JSON.stringify({ t: Date.now(), cycle, errors, plays, jsTimeouts: liveTimeouts.size, jsIntervals: liveIntervals.size,
        scrolledPx, domNodes: document.getElementsByTagName('*').length }));
    }
    unlisten();
    await post('summary', JSON.stringify({ cycles: cycle, errors, plays, failedSteps, failReasons, failures }));
    // Transient steps may fail over hours; the run is only useful if most cycles complete.
    await emit(stage, cycle >= 1 && plays >= 1 && errors <= Math.max(2, cycle * 0.05) ? 'PASS' : 'FAIL');
    await emit('native-driver', 'PASS');
  } catch {
    await emit(stage, 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}
void run();
