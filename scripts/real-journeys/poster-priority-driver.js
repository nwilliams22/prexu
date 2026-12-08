/**
 * Poster load order after a fast library scroll (BAD-707).
 *
 * Every poster request goes through the runner's proxy, which holds it
 * `PREXU_JOURNEY_POSTER_DELAY_MS` before forwarding it to the QA server, so the
 * LAN-fast QA server answers at a realistic remote latency. The runner logs
 * each request's start/end/abort by rating key; this driver records what was
 * on screen and when, so the two can be compared.
 *
 * 1. Open Prexu QA Detail (2,200 unique posters) and time the first screen.
 * 2. Fast scroll: scrollTop steps of FAST_STEP px per frame until at least
 *    FAST_ITEMS items have passed, then stop.
 * 3. Time until every poster on screen has loaded (`visibleCompleteMs`).
 * 4. Normal-speed scroll (SLOW_STEP px per frame) for SLOW_MS: count cards
 *    on screen without a loaded poster, every frame.
 */
import { getAuth, getServer, saveServer, saveRelayUrl } from '/src/services/storage/index.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const proxy = __QUEUE_PROXY__;
const PHASE = 'poster-priority-phase';
const FAST_ITEMS = 1000;
const FAST_STEP = 240;
const SLOW_STEP = 20;
const SLOW_MS = 10000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve()));
async function until(fn, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(20); }
  throw new Error('deadline');
}
async function emit(journey, status = 'PASS') {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function shot(name) {
  const response = await fetch(`${endpoint}/screenshot`, { method: 'POST', body: name });
  if (!response.ok) throw new Error('screenshot');
}
const main = () => document.querySelector('main');
const nav = () => document.querySelector('nav[aria-label="Main navigation"]');

/** Cards whose box overlaps the scroll viewport, with their title number and poster state. */
function onScreen() {
  const view = main().getBoundingClientRect();
  const cards = [];
  for (const cell of main().querySelectorAll('[data-grid-index]')) {
    const rect = cell.getBoundingClientRect();
    if (rect.bottom <= view.top || rect.top >= view.bottom || rect.height === 0) continue;
    const number = Number(/Prexu QA Detail (\d+)/.exec(cell.textContent || '')?.[1] ?? NaN);
    // The full-resolution <img> is the card's last image; the blur-up layer is not a poster.
    const imgs = cell.querySelectorAll('img:not(.fx-blur-layer)');
    const img = imgs[imgs.length - 1];
    const shown = Boolean(img && img.complete && img.naturalWidth > 0);
    cards.push({ index: Number(cell.dataset.gridIndex), number, shown });
  }
  return cards;
}

/** Frames until every on-screen card shows its poster; returns ms or null on timeout. */
async function timeToVisible(t0, timeout = 30000) {
  while (performance.now() - t0 < timeout) {
    const cards = onScreen();
    if (cards.length > 0 && cards.every(c => c.shown)) return Math.round(performance.now() - t0);
    await frame();
  }
  return null;
}

async function signIn() {
  await saveRelayUrl('ws://127.0.0.1:1/ws');
  await until(() => [...document.querySelectorAll('button')].some(b => b.textContent.includes('Sign in with Plex')));
  await sleep(3000);
  [...document.querySelectorAll('button')].find(b => b.textContent.includes('Sign in with Plex')).click();
  await until(async () => Boolean((await getAuth())?.authToken));
  await until(async () => {
    const server = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'));
    if (server) server.click();
    return (await getServer())?.name === 'Prexu QA Test Server';
  });
  // Route every request through the runner's latency proxy, then reload so
  // every consumer picks it up.
  await saveServer({ ...await getServer(), uri: proxy });
  localStorage.setItem(PHASE, 'proxy');
}

async function measure() {
  const metrics = { fastStepPx: FAST_STEP, slowStepPx: SLOW_STEP };
  let stage = 'native-poster-open';
  try {
    if ((await getServer())?.uri !== proxy) throw new Error('proxy-not-selected');
    await fetch(`${endpoint}/resize`, { method: 'POST', body: '' });
    await sleep(1500);
    metrics.window = `${innerWidth}x${innerHeight}`;
    await until(() => nav() && [...nav().querySelectorAll('button[data-section-key]')].some(el => /Prexu QA Detail/i.test(el.dataset.tip)));
    await sleep(3000);
    const tOpen = performance.now();
    metrics.openAt = Date.now();
    [...nav().querySelectorAll('button[data-section-key]')].find(el => /Prexu QA Detail/i.test(el.dataset.tip)).click();
    await until(() => location.pathname.startsWith('/library/') && document.querySelector('[data-grid-index]'));
    metrics.openVisibleMs = await timeToVisible(tOpen);
    const first = onScreen();
    metrics.visibleCards = first.length;
    metrics.cols = new Set(first.map(c => Math.round(main().querySelector(`[data-grid-index="${c.index}"]`).getBoundingClientRect().left))).size;
    await shot('poster-open');
    await emit(stage, metrics.openVisibleMs !== null ? 'PASS' : 'FAIL');

    // Let anything still loading below the fold finish so the fast scroll starts clean.
    await sleep(3000);
    stage = 'native-poster-fast-scroll';
    const el = main();
    const startIndex = Math.min(...onScreen().map(c => c.index));
    metrics.fastStartAt = Date.now();
    const tScroll = performance.now();
    const ranges = [];
    let steps = 0;
    for (;;) {
      el.scrollTop += FAST_STEP;
      steps++;
      await frame();
      const cards = onScreen();
      if (cards.length) {
        const idx = cards.map(c => c.index);
        ranges.push([Date.now(), Math.min(...idx), Math.max(...idx)]);
      }
      const top = cards.length ? Math.min(...cards.map(c => c.index)) : startIndex;
      if (top - startIndex >= FAST_ITEMS || el.scrollTop >= el.scrollHeight - el.clientHeight - 2) break;
    }
    metrics.fastScrollMs = Math.round(performance.now() - tScroll);
    metrics.fastSteps = steps;
    metrics.stopAt = Date.now();
    const tStop = performance.now();
    const stopped = onScreen();
    metrics.fastItemsPassed = Math.min(...stopped.map(c => c.index)) - startIndex;
    metrics.stopVisibleNumbers = stopped.map(c => c.number).filter(Number.isFinite);
    metrics.stopVisibleShownAtStop = stopped.filter(c => c.shown).length;
    // [epoch ms, first grid index, last grid index] on screen, at most ~150 samples.
    metrics.fastRanges = ranges.filter((_, i) => i % Math.ceil(ranges.length / 150) === 0);
    metrics.visibleCompleteMs = await timeToVisible(tStop);
    metrics.visibleCompleteAt = Date.now();
    await shot('poster-stopped');
    await emit(stage, metrics.visibleCompleteMs !== null && metrics.fastItemsPassed >= FAST_ITEMS ? 'PASS' : 'FAIL');

    // Normal-speed scroll: 20 px per frame (~1,200 px/s at 60 fps).
    await sleep(3000);
    stage = 'native-poster-normal-scroll';
    metrics.slowStartAt = Date.now();
    const tSlow = performance.now();
    let frames = 0, blankCardFrames = 0, framesWithBlank = 0, maxBlank = 0, slowPx = 0;
    while (performance.now() - tSlow < SLOW_MS && el.scrollTop < el.scrollHeight - el.clientHeight - 2) {
      el.scrollTop += SLOW_STEP;
      slowPx += SLOW_STEP;
      await frame();
      const blank = onScreen().filter(c => !c.shown).length;
      frames++;
      blankCardFrames += blank;
      if (blank) framesWithBlank++;
      maxBlank = Math.max(maxBlank, blank);
    }
    metrics.slowEndAt = Date.now();
    Object.assign(metrics, { slowFrames: frames, slowPx, slowMs: Math.round(performance.now() - tSlow), blankCardFrames, framesWithBlank, maxBlank });
    metrics.slowSettleMs = await timeToVisible(performance.now());
    await shot('poster-normal-end');
    await emit(stage, metrics.slowSettleMs !== null ? 'PASS' : 'FAIL');
    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(metrics) });
    await emit('native-driver');
  } catch {
    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(metrics) }).catch(() => {});
    await emit(stage, 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}

async function run() {
  if (localStorage.getItem(PHASE) === 'proxy') return measure();
  try {
    await signIn();
    await emit('native-login');
    location.assign('/');
  } catch {
    await emit('native-login', 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}
void run();
