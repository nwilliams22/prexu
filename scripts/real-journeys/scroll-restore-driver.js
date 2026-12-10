/** Real QA library scroll restoration in the Tauri webview (BAD-638). */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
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
/** First grid cell whose bottom is below the top of <main>, and its px offset. */
function topItem() {
  const top = main().getBoundingClientRect().top;
  let best = null;
  for (const el of document.querySelectorAll('[data-grid-index]')) {
    const rect = el.getBoundingClientRect();
    if (rect.bottom <= top + 1) continue;
    const index = Number(el.dataset.gridIndex);
    if (!best || index < best.index) best = { index, offset: rect.top - top };
  }
  return best;
}
/** Largest stretch of <main>'s visible height not covered by a grid row
 *  (cards or skeletons, including the row gap), and the items rendered. */
function viewportGap() {
  const box = main().getBoundingClientRect();
  const spans = [...document.querySelectorAll('[data-row-kind="cards"]')]
    .filter(row => row.querySelector('[data-grid-index]'))
    .map(row => ({ rect: row.getBoundingClientRect(), index: Number(row.querySelector('[data-grid-index]').dataset.gridIndex) }))
    .filter(({ rect }) => rect.height > 0 && rect.bottom > box.top && rect.top < box.bottom);
  const intervals = spans.map(({ rect }) => [Math.max(rect.top, box.top), Math.min(rect.bottom, box.bottom)]).sort((a, b) => a[0] - b[0]);
  let gap = 0;
  let cursor = box.top;
  for (const [top, bottom] of intervals) { gap = Math.max(gap, top - cursor); cursor = Math.max(cursor, bottom); }
  gap = Math.max(gap, box.bottom - cursor);
  const indexes = spans.map(s => s.index);
  return {
    gap: Math.round(gap),
    first: indexes.length ? Math.min(...indexes) : -1,
    last: indexes.length ? Math.max(...indexes) : -1,
    rendered: document.querySelectorAll('[data-grid-index]').length,
  };
}
const NON_LIBRARY = new Set(['Home', 'Playlists', 'Downloads', 'Requests', 'Toggle sidebar']);
async function run() {
  let stage = 'native-login';
  const metrics = {};
  try {
    await saveRelayUrl('ws://127.0.0.1:1/ws');
    await until(() => [...document.querySelectorAll('button')].some(b => b.textContent.includes('Sign in with Plex')));
    [...document.querySelectorAll('button')].find(b => b.textContent.includes('Sign in with Plex')).click();
    await until(async () => Boolean((await getAuth())?.authToken));
    await until(async () => {
      const server = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'));
      if (server) server.click();
      return (await getServer())?.name === 'Prexu QA Test Server';
    });
    await emit(stage);

    stage = 'native-library-back-anchor';
    // Fresh entry from the sidebar: the first library section listed.
    metrics.step = 0;
    await until(() => nav() && [...nav().querySelectorAll('button[data-section-key]')].some(el => !NON_LIBRARY.has(el.dataset.tip)));
    metrics.step = 1;
    const candidates = [...nav().querySelectorAll('button[data-section-key]')].filter(el => !NON_LIBRARY.has(el.dataset.tip));
    metrics.sidebarCandidates = candidates.length;
    // PREXU_JOURNEY_SCROLL_SECTION picks the section (default: Movies).
    const wanted = new RegExp(__SCROLL_SECTION__, 'i');
    const section = candidates.find(el => wanted.test(el.dataset.tip)) || candidates[0];
    const sectionTitle = section.dataset.tip;
    section.click();
    await until(() => location.pathname.startsWith('/library/'));
    metrics.step = 2;
    await until(() => document.querySelector('[data-grid-index]'));
    metrics.step = 3;
    const sectionPath = location.pathname;
    await sleep(1500);
    metrics.freshEntryScrollTop = main().scrollTop;
    const maxScroll = main().scrollHeight - main().clientHeight;
    metrics.maxScroll = maxScroll;
    metrics.items = document.querySelectorAll('[data-grid-index]').length;
    // BAD-668: at any depth the viewport is filled with rendered rows (cards
    // or skeletons), right after the jump and once the range has loaded.
    stage = 'native-library-deep-fill';
    let worstGap = 0;
    for (const fraction of [0.3, 0.6, 0.9, 0.45]) {
      main().scrollTop = Math.round(maxScroll * fraction);
      const pct = Math.round(fraction * 100);
      // Time until the DOM rows cover the viewport after the jump; the
      // settled check is the pass condition, the timing is reported.
      const t0 = performance.now();
      let fillMs = -1;
      while (performance.now() - t0 < 3000) {
        if (viewportGap().gap <= 2) { fillMs = Math.round(performance.now() - t0); break; }
        await sleep(25);
      }
      metrics[`deep${pct}FillMs`] = fillMs;
      await sleep(1500);
      const settled = viewportGap();
      metrics[`deep${pct}ScrollTop`] = Math.round(main().scrollTop);
      metrics[`deep${pct}SettledGap`] = settled.gap;
      metrics[`deep${pct}First`] = settled.first;
      metrics[`deep${pct}Last`] = settled.last;
      metrics[`deep${pct}Rendered`] = settled.rendered;
      worstGap = Math.max(worstGap, settled.gap, fillMs < 0 ? 9999 : 0);
      await shot(`library-deep-${pct}`);
    }
    metrics.deepWorstGap = worstGap;
    await emit(stage, maxScroll > 0 && worstGap <= 2 ? 'PASS' : 'FAIL');

    stage = 'native-library-back-anchor';
    // Scroll part-way into the section, as a user would before opening a title.
    main().scrollTop = Math.round(maxScroll * 0.6);
    await sleep(1200);
    const before = topItem();
    metrics.beforeScrollTop = main().scrollTop;
    metrics.beforeIndex = before.index;
    metrics.beforeOffset = Math.round(before.offset);
    await shot('library-before');
    metrics.step = 4;
    // Open a fully visible card, then go Back.
    const mainTop = main().getBoundingClientRect().top;
    const visible = [...document.querySelectorAll('[data-grid-index]')]
      .filter(el => el.getBoundingClientRect().top >= mainTop && el.getBoundingClientRect().bottom <= innerHeight);
    const card = visible.sort((a, b) => Number(a.dataset.gridIndex) - Number(b.dataset.gridIndex))[0];
    (card.querySelector('img') || card.firstElementChild).click();
    await until(() => location.pathname.startsWith('/item/'));
    await until(() => !document.querySelector('[data-grid-index]'));
    await sleep(1000);
    metrics.step = 5;
    const saved = JSON.parse(sessionStorage.getItem('prexu_scroll_' + sectionPath) || '{}');
    metrics.savedTop = saved.top ?? -1;
    metrics.savedIndex = saved.anchor?.index ?? -1;
    history.back();
    const t0 = performance.now();
    for (const ms of [100, 300, 700, 1500]) {
      await until(() => performance.now() - t0 >= ms, 5000);
      const probe = location.pathname === sectionPath ? topItem() : null;
      metrics[`t${ms}Index`] = probe ? probe.index : -1;
      metrics[`t${ms}Top`] = Math.round(main().scrollTop);
      metrics[`t${ms}Height`] = Math.round(main().scrollHeight);
    }
    await until(() => location.pathname === sectionPath && document.querySelector('[data-grid-index]'));
    await sleep(4000);
    const after = topItem();
    metrics.afterScrollTop = main().scrollTop;
    metrics.afterIndex = after.index;
    metrics.afterOffset = Math.round(after.offset);
    metrics.step = 6;
    await shot('library-after-back');
    const backOk = maxScroll > 0 && after.index === before.index && Math.abs(after.offset - before.offset) <= 2;
    await emit(stage, backOk ? 'PASS' : 'FAIL');

    stage = 'native-library-fresh-top';
    // Leave via the sidebar and come back via the sidebar: a fresh visit.
    nav().querySelector('[data-tip="Home"]').click();
    await until(() => location.pathname === '/');
    await sleep(1000);
    [...nav().querySelectorAll('[data-tip]')].find(el => el.dataset.tip === sectionTitle).click();
    await until(() => location.pathname === sectionPath && document.querySelector('[data-grid-index]'));
    await sleep(2000);
    metrics.reentryScrollTop = main().scrollTop;
    await shot('library-fresh');
    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(metrics) });
    await emit(stage, metrics.reentryScrollTop === 0 && metrics.freshEntryScrollTop === 0 ? 'PASS' : 'FAIL');
    await emit('native-driver');
  } catch {
    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(metrics) }).catch(() => {});
    await emit(stage, 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}
void run();
