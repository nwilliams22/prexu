/**
 * Fix Match results with poster and first cast members (BAD-793), in the real
 * Tauri webview as the QA host with no relay (the relay address points at a
 * closed port, so nothing here can come from the relay or TMDb).
 *
 *   1. Movie "Prexu QA Detail 0001" (2752): title search "Dark Skies". The two
 *      same-named films are listed first, each row has a fixed-size poster slot,
 *      and cast is read per candidate guid (the 2013 film lists Keri Russell;
 *      no two different candidates share a cast line).
 *   2. A broken poster: if Plex returned no row without a thumb, one row's
 *      image is pointed at a closed loopback port so the real onError path
 *      runs; row heights must not change and the placeholder stays.
 *   3. IMDb ID search tt2387433 (Dark Skies, 2013): poster and cast.
 *   4. Show "Prexu QA Seasons" (17): title search "Dark Skies" (the 1996 series).
 *
 * Every search is real against the QA server and Plex's metadata provider.
 * Nothing is ever applied: each dialog is closed with Cancel / Escape.
 */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 60000, label = '') {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(50); }
  throw new Error(`deadline ${label}`);
}
async function emit(journey, status = 'PASS') {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function shot(name) {
  const response = await fetch(`${endpoint}/screenshot`, { method: 'POST', body: name });
  if (!response.ok) throw new Error('screenshot');
}
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
const buttons = () => [...document.querySelectorAll('button,[role="button"],[role="menuitem"]')];
const dialog = () => document.querySelector('[role="dialog"][aria-label="Fix match"]');
const setValue = (input, value) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const rows = () => [...(dialog()?.querySelectorAll('[data-testid="fix-match-result"]') ?? [])];
function readRow(li) {
  const img = li.querySelector('img');
  const slot = li.querySelector('[data-testid="fix-match-poster"]').getBoundingClientRect();
  const spans = li.querySelectorAll('span');
  return {
    title: spans[0]?.textContent ?? '',
    meta: spans[1]?.textContent ?? '',
    cast: li.querySelector('[data-testid="fix-match-cast"]')?.textContent.replace(/^Cast:\s*/, '') ?? null,
    poster: !img ? 'placeholder' : img.complete && img.naturalWidth > 0 ? 'loaded' : img.complete ? 'broken' : 'loading',
    posterHost: img ? (() => { try { return new URL(img.src).host; } catch { return 'invalid'; } })() : null,
    slot: `${Math.round(slot.width)}x${Math.round(slot.height)}`,
    rowHeight: Math.round(li.getBoundingClientRect().height),
    apply: li.querySelector('button')?.getAttribute('aria-label') ?? '',
  };
}
/** Hosts the webview requested (no paths or queries). */
const hosts = () => [...new Set(performance.getEntriesByType('resource')
  .map(e => { try { return new URL(e.name).host; } catch { return null; } })
  .filter(h => h && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h) && !/^\d+\.\d+\.\d+\.\d+(:\d+)?$/.test(h) && !/\.plex\.direct(:\d+)?$/.test(h)))].sort();

const report = { searches: {} };
async function openDialog(path) {
  go(path);
  await until(() => buttons().some(b => b.textContent.trim() === 'Fix Match'), 60000, 'fixmatch-button');
  buttons().find(b => b.textContent.trim() === 'Fix Match').click();
  await until(() => dialog(), 10000, 'fixmatch-dialog');
  await sleep(300);
  return dialog().contains(document.activeElement);
}
async function search({ imdb, title }) {
  const d = dialog();
  const mode = [...d.querySelectorAll('[role="group"] button')].find(b => b.textContent.trim() === (imdb ? 'IMDb ID' : 'Search by Title'));
  mode.click();
  await sleep(200);
  if (imdb) setValue(d.querySelector('input[aria-label="IMDb ID"]'), imdb);
  else {
    setValue(d.querySelector('input[aria-label="Title"]'), title);
    setValue(d.querySelector('input[aria-label="Year"]'), '');
  }
  await sleep(200);
  const started = performance.now();
  [...d.querySelectorAll('button')].find(b => b.textContent.trim() === 'Search').click();
  await until(() => rows().length > 0 || dialog().querySelector('[role="alert"]'), 30000, 'results');
  const firstRowsMs = Math.round(performance.now() - started);
  const firstPaint = rows().map(readRow).map(r => ({ title: r.title, meta: r.meta, cast: r.cast }));
  // Cast fills in afterwards; give the lookups time to answer, then wait for posters.
  // Posters are loading="lazy": only rows on screen are expected to load.
  const onScreen = li => { const r = li.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; };
  await until(() => rows().filter(onScreen).map(readRow).every(r => r.poster !== 'loading'), 20000, 'posters');
  await sleep(6000);
  return { firstRowsMs, firstPaint, settled: rows().map(readRow), status: dialog().querySelector('[role="status"]')?.textContent ?? '', alert: dialog().querySelector('[role="alert"]')?.textContent ?? null };
}
async function closeDialog() {
  [...dialog().querySelectorAll('button')].find(b => b.textContent.trim() === 'Cancel').click();
  await until(() => !dialog(), 5000, 'closed');
}
const order = list => list.map(r => r.title);
function fail(why) { throw new Error(why); }

let stage = 'native-login';
async function run() {
  performance.setResourceTimingBufferSize(10000);
  try {
    await saveRelayUrl('ws://127.0.0.1:1/ws');
    await until(() => buttons().some(b => b.textContent.includes('Sign in with Plex')));
    buttons().find(b => b.textContent.includes('Sign in with Plex')).click();
    await until(async () => Boolean((await getAuth())?.authToken));
    await until(async () => {
      const server = buttons().find(b => b.textContent.includes('Prexu QA Test Server'));
      if (server) server.click();
      return (await getServer())?.name === 'Prexu QA Test Server';
    });
    await emit(stage);
    const resized = await fetch(`${endpoint}/resize`, { method: 'POST' });
    if (!resized.ok) throw new Error('resize');
    await sleep(2000);

    stage = 'native-fix-match-title';
    const focusInside = await openDialog('/item/2752');
    const panel = dialog().getBoundingClientRect();
    report.dialog = { focusInside, width: Math.round(panel.width), height: Math.round(panel.height), viewport: `${innerWidth}x${innerHeight}` };
    const title = await search({ title: 'Dark Skies' });
    report.searches.title = title;
    const s = title.settled;
    const named = s.filter(r => r.title === 'Dark Skies');
    if (named.length < 2) fail('two-same-title');
    if (!s.slice(0, named.length).every(r => r.title === 'Dark Skies')) fail('exact-first');
    if (JSON.stringify(title.firstPaint.map(r => r.title + r.meta)) !== JSON.stringify(s.map(r => r.title + r.meta))) fail('reordered-after-cast');
    if (new Set(s.map(r => r.slot)).size !== 1) fail('slot-size');
    const y2013 = s.find(r => r.title === 'Dark Skies' && r.meta.startsWith('2013'));
    if (!y2013?.cast?.includes('Keri Russell')) fail('2013-cast');
    const casts = s.map(r => r.cast).filter(Boolean);
    if (new Set(casts).size !== casts.length) fail('shared-cast');
    if (!s.some(r => r.poster === 'loaded')) fail('no-poster');
    if (!s.every(r => /^Apply match: /.test(r.apply))) fail('apply-label');
    await shot('fixmatch-title');
    await emit(stage);

    stage = 'native-fix-match-missing-poster';
    const before = rows().map(readRow);
    let target = rows().findIndex(li => !li.querySelector('img'));
    report.missingPoster = { natural: target >= 0 };
    if (target < 0) {
      target = rows().length - 1;
      rows()[target].querySelector('img').src = 'http://127.0.0.1:1/missing-poster.jpg';
      await until(() => !rows()[target].querySelector('img'), 10000, 'onerror');
      await sleep(500);
    }
    const after = rows().map(readRow);
    report.missingPoster = { ...report.missingPoster, row: target, before: before[target], after: after[target] };
    if (after[target].poster !== 'placeholder' || after[target].slot !== before[target].slot) fail('placeholder');
    if (JSON.stringify(after.map(r => r.rowHeight)) !== JSON.stringify(before.map(r => r.rowHeight))) fail('layout-jump');
    rows()[target].scrollIntoView({ block: 'center' });
    await sleep(300);
    await shot('fixmatch-missing-poster');
    await emit(stage);

    stage = 'native-fix-match-imdb';
    const imdb = await search({ imdb: 'tt2387433' });
    report.searches.imdb = imdb;
    if (imdb.settled.length < 1 || imdb.settled[0].title !== 'Dark Skies' || imdb.settled[0].poster !== 'loaded' || !imdb.settled[0].cast?.includes('Keri Russell')) fail('imdb');
    await shot('fixmatch-imdb');
    await closeDialog();
    await emit(stage);

    stage = 'native-fix-match-show';
    await openDialog('/item/17');
    const show = await search({ title: 'Dark Skies' });
    report.searches.show = show;
    if (!show.settled.some(r => r.title === 'Dark Skies' && r.poster === 'loaded' && r.cast)) fail('show');
    await shot('fixmatch-show');
    await closeDialog();
    report.hosts = hosts();
    if (report.hosts.some(h => /tmdb|relay/i.test(h))) fail('relay-or-tmdb-used');
    await fetch(`${endpoint}/fixmatch`, { method: 'POST', body: JSON.stringify(report) });
    await emit(stage);
    await emit('native-driver');
  } catch (error) {
    console.error('[journey:fixmatch]', stage, error?.message);
    try {
      report.failed = `${stage}: ${error?.message}`;
      report.hosts = hosts();
      report.rowsNow = rows().map(readRow);
      await fetch(`${endpoint}/fixmatch`, { method: 'POST', body: JSON.stringify(report) });
    } catch { /* best effort */ }
    try { await shot('failure'); } catch { /* best effort */ }
    await emit(stage, 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}
void run();
