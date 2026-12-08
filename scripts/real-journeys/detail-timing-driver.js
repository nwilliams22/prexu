/**
 * Cold first-visit timings for detail pages (BAD-712), in the real Tauri
 * webview against the QA server. One fresh app process per run; each page is
 * opened once, so every in-app cache for it is cold.
 *
 * Relay: by default the address is derived from the server (no override),
 * which on the QA server is an address that drops packets. Set
 * PREXU_JOURNEY_TIMING_RELAY to override it (for example a closed loopback
 * port, which refuses at once).
 *
 * Times are milliseconds from the route change. Request timings come from the
 * webview's resource timing; only times leave the page, never a URL.
 */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const relayOverride = __TIMING_RELAY__;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(10); }
  throw new Error('deadline');
}
async function emit(journey, status = 'PASS') {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function shot(name) {
  const response = await fetch(`${endpoint}/screenshot`, { method: 'POST', body: name });
  if (!response.ok) throw new Error('screenshot');
}
function go(path, state = null) {
  // react-router reads its location state from history.state.usr.
  history.pushState({ usr: state, key: String(Math.random()).slice(2, 10), idx: (history.state?.idx ?? 0) + 1 }, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
const main = () => document.querySelector('main');
const mainText = () => main()?.textContent ?? '';
const skeletons = sel => document.querySelectorAll(`[data-testid^="shelf-skeleton${sel}"]`).length;
const shimmering = () => main()?.querySelectorAll('.shimmer').length ?? 0;
const headings = () => [...(main()?.querySelectorAll('h2,h3') ?? [])].map(h => h.textContent.trim());
const round = n => Math.round(n);

/** Poll several conditions at once and record when each first held. */
async function watch(t0, conditions, timeout = 30000) {
  const out = {};
  const end = performance.now() + timeout;
  while (performance.now() < end && Object.keys(out).length < Object.keys(conditions).length) {
    for (const [k, fn] of Object.entries(conditions)) {
      if (out[k] === undefined) { try { if (fn()) out[k] = round(performance.now() - t0); } catch { /* not yet */ } }
    }
    await sleep(5);
  }
  for (const k of Object.keys(conditions)) if (out[k] === undefined) out[k] = -1;
  return out;
}

/** Resource-timing start of the first request matching `test`, relative to t0. */
function firstRequest(t0, test) {
  const hits = performance.getEntriesByType('resource')
    .filter(e => e.startTime >= t0 && test(new URL(e.name, location.href)))
    .map(e => e.startTime - t0);
  return hits.length ? round(Math.min(...hits)) : -1;
}
function lastResponse(t0, test) {
  const hits = performance.getEntriesByType('resource')
    .filter(e => e.startTime >= t0 && test(new URL(e.name, location.href)))
    .map(e => e.responseEnd - t0);
  return hits.length ? round(Math.max(...hits)) : -1;
}

async function itemPage(ratingKey, title) {
  const t0 = performance.now();
  go(`/item/${ratingKey}`);
  const t = await watch(t0, {
    firstContent: () => document.querySelector('h1')?.textContent.includes(title),
    relatedSettled: () => document.querySelector('h1')?.textContent.includes(title) && skeletons('-related') === 0,
    fullyLoaded: () => document.querySelector('h1')?.textContent.includes(title) && skeletons('') === 0 && shimmering() === 0,
  });
  await sleep(1500);
  t.relatedRowShown = headings().some(h => /^Related/.test(h));
  t.similarRequestMs = (() => {
    const e = performance.getEntriesByType('resource').filter(x => x.startTime >= t0 && /\/similar$/.test(new URL(x.name).pathname));
    return e.length ? round(e[0].responseEnd - e[0].startTime) : -1;
  })();
  t.similarHadCount = performance.getEntriesByType('resource')
    .some(x => x.startTime >= t0 && /\/similar$/.test(new URL(x.name).pathname) && new URL(x.name).searchParams.get('count') === '20');
  return t;
}

async function actorPage(name, state, settledText) {
  const t0 = performance.now();
  go(`/actor/${encodeURIComponent(name)}`, state);
  const encoded = name.toLowerCase();
  // Guard against the previous page's text before the route has rendered.
  const onPage = () => document.querySelector('h1')?.textContent.includes(name);
  const t = await watch(t0, {
    nameShown: () => document.querySelector('h1')?.textContent.includes(name),
    photo: () => {
      if (!onPage()) return false;
      const img = main()?.querySelector(`img[alt="${name}"]`);
      return img ? img.complete && img.naturalWidth > 0 : false;
    },
    serverTitles: () => onPage() && /on Server \(\d+\)/.test(mainText()),
    details: () => onPage() && settledText.some(s => mainText().includes(s)),
    fullyLoaded: () => onPage() && settledText.some(s => mainText().includes(s)) && shimmering() === 0,
  }, 20000);
  await sleep(6000); // let the follow-up title searches and any relay probe finish
  const isSearch = u => u.pathname === '/hubs/search';
  const isTitleSearch = u => isSearch(u) && (u.searchParams.get('query') ?? '').toLowerCase() !== encoded;
  t.titleSearchStart = firstRequest(t0, isTitleSearch);
  t.titleSearchEnd = lastResponse(t0, isTitleSearch);
  t.plexPersonEnd = lastResponse(t0, u => u.hostname === 'discover.provider.plex.tv');
  t.relayProbeStart = firstRequest(t0, u => u.pathname === '/tmdb/status');
  t.relayProbeEnd = lastResponse(t0, u => u.pathname === '/tmdb/status');
  t.serverRowsRequestEnd = lastResponse(t0, u => /\/library\/sections\/\d+\/all$/.test(u.pathname) && u.searchParams.has('actor'));
  return t;
}

async function run() {
  let stage = 'native-login';
  const metrics = {};
  try {
    if (relayOverride) await saveRelayUrl(relayOverride);
    await until(() => [...document.querySelectorAll('button')].some(b => b.textContent.includes('Sign in with Plex')));
    [...document.querySelectorAll('button')].find(b => b.textContent.includes('Sign in with Plex')).click();
    await until(async () => Boolean((await getAuth())?.authToken));
    await until(async () => {
      const server = [...document.querySelectorAll('button,[role="button"]')].find(b => b.textContent.includes('Prexu QA Test Server'));
      if (server) server.click();
      return (await getServer())?.name === 'Prexu QA Test Server';
    });
    await emit(stage);
    const resized = await fetch(`${endpoint}/resize`, { method: 'POST' });
    if (!resized.ok) throw new Error('resize');
    await sleep(3000); // let Home settle so it does not compete with the timed pages
    performance.setResourceTimingBufferSize?.(5000);

    // Actor pages first: nothing has probed the relay or looked anyone up yet.
    stage = 'timing-actor-on-server';
    const ada = await actorPage('Ada Fixture', { thumb: 'https://picsum.photos/id/1005/300/300' }, ['More details unavailable.', 'Filmography']);
    for (const [k, v] of Object.entries(ada)) metrics[`adaActor_${k}`] = v;
    await shot('timing-actor-on-server');
    await emit(stage, ada.serverTitles >= 0 && ada.photo >= 0 ? 'PASS' : 'FAIL');

    stage = 'timing-actor-plex-person';
    const jf = await actorPage('Jermaine Fowler', null, ['Filmography']);
    for (const [k, v] of Object.entries(jf)) metrics[`plexPersonActor_${k}`] = v;
    await shot('timing-actor-plex-person');
    await emit(stage, jf.details >= 0 ? 'PASS' : 'FAIL');

    stage = 'timing-movie';
    const movie = await itemPage('2', 'Prexu QA Pattern');
    for (const [k, v] of Object.entries(movie)) metrics[`movie_${k}`] = typeof v === 'boolean' ? Number(v) : v;
    await shot('timing-movie');
    await emit(stage, movie.firstContent >= 0 ? 'PASS' : 'FAIL');

    stage = 'timing-show';
    const show = await itemPage('17', 'Prexu QA Seasons');
    for (const [k, v] of Object.entries(show)) metrics[`show_${k}`] = typeof v === 'boolean' ? Number(v) : v;
    await shot('timing-show');
    await emit(stage, show.firstContent >= 0 && show.relatedSettled >= 0 ? 'PASS' : 'FAIL');

    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(metrics) });
    await emit('native-driver');
  } catch (error) {
    console.error('[journey:timing]', stage, error?.message);
    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(metrics) }).catch(() => {});
    try { await shot('failure'); } catch { /* best effort */ }
    await emit(stage, 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}
void run();
