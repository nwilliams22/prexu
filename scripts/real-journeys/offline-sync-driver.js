import { clickSignIn } from '/scripts/real-journeys/driver-ui.js';
/**
 * BAD-732: watched-while-offline sync (DL-06), search empty/error/Retry (SR-01)
 * and Settings "Not saved" Retry/Revert (ST-03) in the real desktop app.
 *
 * The profile's server address is the run-owned proxy to the QA server, with a
 * client identifier discovery cannot match, so the app cannot quietly switch to
 * the direct route. The route is cut by closing the proxy and restored by
 * reopening it on the same port. Nothing in the app or Plex is mocked; the
 * Settings failure is a real WebKit localStorage quota exhaustion.
 */
import { getAuth, getServer, saveRelayUrl, getDownloadItems, saveServer, getPendingWatchSync } from '/src/services/storage/index.ts';
import { getLocalFilePath } from '/src/services/downloads.ts';
import { listen } from '/node_modules/@tauri-apps/api/event.js';
const endpoint = __JOURNEY_ENDPOINT__;
const proxy = __QUEUE_PROXY__;
const restarted = __JOURNEY_RESTARTED__;
const FIXTURE = '2';
const TITLE = 'Prexu QA Pattern';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 60000, interval = 50) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(interval); }
  throw new Error('deadline');
}
function visible(element) {
  if (!element) return false;
  const rect = element.getBoundingClientRect();
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  return rect.width > 0 && rect.height > 0 && hit && element.contains(hit);
}
const button = label => [...document.querySelectorAll('button')].find(b => !b.disabled && visible(b) &&
  (b.getAttribute('aria-label') === label || b.title === label || b.textContent.trim() === label));
async function click(label, timeout) { await until(() => button(label), timeout); button(label).click(); }
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
async function emit(journey, status = 'PASS') {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function bridge(path) {
  const response = await fetch(`${endpoint}/${path}`, { method: 'POST' });
  if (!response.ok) throw new Error(path);
}
async function shot(name) {
  await sleep(2000);
  const response = await fetch(`${endpoint}/screenshot`, { method: 'POST', body: `sync-${name}` });
  if (!response.ok) throw new Error('screenshot');
}
async function serverWatched() {
  const response = await fetch(`${endpoint}/watch`, { method: 'POST', body: JSON.stringify({ expectedMs: 0 }) });
  if (!response.ok) throw new Error('watch');
  return (await response.json()).watched;
}
const text = () => document.body.textContent;
async function search(query) {
  go(`/search?q=${encodeURIComponent(query)}`);
  await until(() => location.pathname === '/search');
}
// Fill this origin's localStorage to its real quota with run-owned keys.
function fillQuota() {
  let chunk = 'x'.repeat(1 << 18), n = 0;
  while (chunk.length >= 1) {
    try { localStorage.setItem(`journey-fill-${n}`, chunk); n++; }
    catch { chunk = chunk.slice(0, chunk.length >> 1); }
  }
  return n;
}
function clearQuota() {
  for (const key of Object.keys(localStorage)) if (key.startsWith('journey-fill-')) localStorage.removeItem(key);
}
// The Video Quality row (preferenceRows P2); other rows keep their own status.
const status = () => document.querySelector('#preference-P2 [role="status"]')?.textContent;
const qualitySelect = () => [...document.querySelectorAll('select')].find(s => s.querySelector('option[value="original"]'));
function choose(select, value) {
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}
async function run() {
  let stage = 'native-login';
  try {
    await saveRelayUrl('ws://127.0.0.1:1/ws');
    if (!localStorage.getItem('sync-login')) {
      await clickSignIn();
      await until(async () => Boolean((await getAuth())?.authToken), 120000, 200);
      let selected = false;
      await until(async () => {
        const server = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'));
        if (server && !selected) { selected = true; server.click(); }
        return (await getServer())?.name === 'Prexu QA Test Server';
      }, 60000, 200);
      await emit('native-login');
      // Keep the real identifier for the later restore; the decoy stops discovery.
      const real = await getServer();
      localStorage.setItem('sync-real-id', real.clientIdentifier);
      await saveServer({ ...real, uri: proxy, clientIdentifier: 'qa-offline-unavailable' });
      localStorage.setItem('sync-login', 'yes');
      location.assign(`/item/${FIXTURE}`);
      return;
    }
    await until(() => button('Downloads'));
    if (!restarted) {
      stage = 'offline-sync-download';
      if ((await getServer())?.uri !== proxy) throw new Error('proxy-not-selected');
      if (await serverWatched()) throw new Error('fixture-watched');
      await click('Download for offline');
      await until(async () => (await getDownloadItems()).some(d => d.ratingKey === FIXTURE && d.status === 'complete'), 120000);
      if (!await getLocalFilePath(FIXTURE)) throw new Error('file');
      await emit(stage);

      stage = 'offline-sync-search-empty';
      await search('zqxjv no such title');
      await until(() => text().includes('No results found for "zqxjv no such title"') && !button('Retry'), 30000);
      await shot('search-empty');
      await emit(stage);

      // SR-01 first: the health probe runs every 15 s and, once it marks the
      // server unreachable, routes everything but Downloads and Settings to
      // Downloads. Search fails in the window before that, as it would for a user.
      stage = 'offline-sync-cut';
      await bridge('cut');
      await emit(stage);
      stage = 'offline-sync-search-error';
      await search(TITLE);
      await until(() => button('Retry') && location.pathname === '/search', 10000);
      await sleep(800);
      const shotError = await fetch(`${endpoint}/screenshot`, { method: 'POST', body: 'sync-search-error' });
      if (!shotError.ok || location.pathname !== '/search') throw new Error('screenshot');
      await emit(stage);
      stage = 'offline-sync-search-retry';
      await bridge('restore');
      await click('Retry');
      await until(() => !button('Retry') && [...document.querySelectorAll('a, button, h3, h4, p, span')].some(e => e.textContent.trim() === TITLE && visible(e)), 30000);
      await shot('search-retried');
      await emit(stage);

      // DL-06: cut again and play the download to the end with no route.
      stage = 'offline-sync-watched-queued';
      await bridge('cut');
      go('/downloads');
      let eof = false;
      const unlisten = await listen('player://eof', () => { eof = true; });
      try {
        await click(`Play: ${TITLE}`);
        await bridge('mark-play');
        await until(() => eof, 150000, 200);
        await bridge('mark-eof');
      } finally { unlisten(); }
      await until(async () => (await getPendingWatchSync()).some(p => p.ratingKey === FIXTURE), 10000);
      await shot('offline-played');
      // Nothing reached the server while the route was cut.
      if (await serverWatched()) throw new Error('synced-while-offline');
      await emit(stage);
      await bridge('restore');

      // Does the queued watch reach the server while this session keeps running?
      stage = 'offline-sync-live';
      let live = false;
      const end = Date.now() + 45000;
      while (Date.now() < end && !(live = await serverWatched())) await sleep(1000);
      await bridge(live ? 'live-yes' : 'live-no');
      await emit(stage);

      stage = 'offline-sync-settings';
      go('/settings/playback');
      await until(qualitySelect, 30000);
      // A write that shrinks the stored value can still fit in a full quota, so
      // every failing change is to the longest option ('original').
      const before = qualitySelect().value;
      if (before === 'original' || before.length >= 'original'.length) throw new Error('quality-baseline');
      if (fillQuota() < 1) throw new Error('quota');
      choose(qualitySelect(), 'original');
      await until(() => status() === 'Not saved' && button('Retry Video Quality') && button('Revert Video Quality'), 15000);
      await shot('settings-not-saved');
      await click('Revert Video Quality');
      await until(() => qualitySelect().value === before && status() === '', 15000);
      await shot('settings-reverted');
      choose(qualitySelect(), 'original');
      await until(() => status() === 'Not saved' && button('Retry Video Quality'), 15000);
      clearQuota();
      await click('Retry Video Quality');
      await until(() => status() === 'Saved' && qualitySelect().value === 'original' &&
        Object.entries(localStorage).some(([k, v]) => k.startsWith('prexu_preferences') && JSON.parse(v)?.playback?.quality === 'original'), 15000);
      await shot('settings-retried');
      // Leave the preference as it was before this step.
      choose(qualitySelect(), before);
      await until(() => status() === 'Saved' && qualitySelect().value === before, 15000);
      await emit(stage);

      // Restore the real identifier so the next launch is an ordinary signed-in start.
      await saveServer({ ...await getServer(), clientIdentifier: localStorage.getItem('sync-real-id') });
      await fetch(`${endpoint}/restart`, { method: 'POST' });
      return;
    }
    stage = 'offline-sync-after-restart';
    await until(async () => (await getPendingWatchSync()).length === 0, 60000, 500);
    await until(serverWatched, 30000, 1000);
    go(`/item/${FIXTURE}`);
    await until(() => location.pathname === `/item/${FIXTURE}` && [...document.querySelectorAll('h1, h2')].some(h => h.textContent.trim() === TITLE), 30000);
    await shot('watched-after');
    await emit(stage);
    await emit('native-driver');
  } catch {
    clearQuota();
    await fetch(`${endpoint}/screenshot`, { method: 'POST', body: 'sync-diagnostic' }).catch(() => {});
    await emit(stage, 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}
void run();
