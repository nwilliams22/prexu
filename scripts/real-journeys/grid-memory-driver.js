/** Library poster-grid memory under load and sustained scroll (BAD-634). */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const SCROLL_MS = Number(__GRID_SCROLL_MS__);
// PREXU_JOURNEY_GRID_EXPERIMENT (BAD-686): comma list of on/off switches.
// `noanim` stops CSS animations/transitions; `nolayers` drops will-change,
// filters and backdrop filters.
const EXPERIMENT = new Set(String(__GRID_EXPERIMENT__).split(',').filter(Boolean));
if (EXPERIMENT.size) {
  const rules = [];
  if (EXPERIMENT.has('noanim')) rules.push('*,*::before,*::after{animation:none!important;transition:none!important}');
  // `hideimg`: posters still load but are never laid out, decoded or painted.
  if (EXPERIMENT.has('hideimg')) rules.push('main img{display:none!important}');
  if (EXPERIMENT.has('nolayers')) rules.push('*,*::before,*::after{will-change:auto!important;filter:none!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}');
  const style = document.createElement('style');
  style.textContent = rules.join('\n');
  document.head.append(style);
}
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
/** WebKitWebProcess and whole-tree RSS of this app, read from /proc by the harness. */
async function rss() {
  const response = await fetch(`${endpoint}/rss`, { method: 'POST', body: '' });
  if (!response.ok) throw new Error('rss');
  return response.json();
}
const main = () => document.querySelector('main');
const nav = () => document.querySelector('nav[aria-label="Main navigation"]');
/** DOM proxy for composited-layer candidates inside <main>: WebKit exposes no
 *  layer count to script, so count the styles that make it promote a layer. */
function layerProxy() {
  if (!main()) return { nodes: document.getElementsByTagName('*').length };
  let promoted = 0, filtered = 0, translucent = 0;
  for (const el of main().querySelectorAll('*')) {
    const cs = getComputedStyle(el);
    const backdrop = cs.backdropFilter ?? cs.webkitBackdropFilter ?? 'none';
    if (cs.willChange !== 'auto' || cs.transform !== 'none') promoted++;
    if (cs.filter !== 'none' || (backdrop && backdrop !== 'none')) filtered++;
    if (Number(cs.opacity) < 1) translucent++;
  }
  let decoded = 0, images = 0;
  for (const img of main().querySelectorAll('img')) {
    images++;
    if (img.complete) decoded += img.naturalWidth * img.naturalHeight * 4;
  }
  return { promoted, filtered, translucent, animations: document.getAnimations().length,
    images, mountedDecodedMB: Math.round(decoded / 1048576), cards: document.querySelectorAll('[data-grid-index]').length,
    nodes: document.getElementsByTagName('*').length };
}
async function sample(metrics, label) {
  const r = await rss();
  const l = layerProxy();
  metrics[`${label}WebRssMB`] = r.webRssMB;
  metrics[`${label}WebPeakMB`] = r.webPeakMB;
  metrics[`${label}TreeRssMB`] = r.treeRssMB;
  for (const [key, value] of Object.entries(l)) metrics[`${label}_${key}`] = value;
  if (l.promoted === undefined) return;
  metrics.maxPromoted = Math.max(metrics.maxPromoted ?? 0, l.promoted);
  metrics.maxFiltered = Math.max(metrics.maxFiltered ?? 0, l.filtered);
  metrics.maxTranslucent = Math.max(metrics.maxTranslucent ?? 0, l.translucent);
  metrics.maxAnimations = Math.max(metrics.maxAnimations ?? 0, l.animations);
  metrics.maxWebRssMB = Math.max(metrics.maxWebRssMB ?? 0, r.webRssMB);
  metrics.webPeakMB = r.webPeakMB;
}
const NON_LIBRARY = new Set(['Home', 'Playlists', 'Downloads', 'Requests', 'Toggle sidebar']);
async function run() {
  let stage = 'native-login';
  const metrics = { scrollMs: SCROLL_MS };
  performance.setResourceTimingBufferSize?.(1000000);
  try {
    metrics.loginStep = 0;
    await saveRelayUrl('ws://127.0.0.1:1/ws');
    metrics.loginStep = 1;
    await until(() => [...document.querySelectorAll('button')].some(b => b.textContent.includes('Sign in with Plex')));
    // Signed-out screen: the web process floor before any library content.
    await sleep(3000);
    await sample(metrics, 'boot');
    [...document.querySelectorAll('button')].find(b => b.textContent.includes('Sign in with Plex')).click();
    metrics.loginStep = 2;
    await until(async () => Boolean((await getAuth())?.authToken));
    metrics.loginStep = 3;
    await until(async () => {
      const server = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'));
      if (server) server.click();
      return (await getServer())?.name === 'Prexu QA Test Server';
    });
    await emit(stage);

    stage = 'native-grid-memory';
    await until(() => nav() && [...nav().querySelectorAll('button[data-section-key]')].some(el => /Prexu QA Grid/i.test(el.dataset.tip)));
    await sleep(5000);
    await sample(metrics, 'home');
    [...nav().querySelectorAll('button[data-section-key]')].find(el => /Prexu QA Grid/i.test(el.dataset.tip)).click();
    await until(() => location.pathname.startsWith('/library/'));
    await until(() => document.querySelector('[data-grid-index] img'));
    await sample(metrics, 'open');
    await sleep(15000);
    await sample(metrics, 'load15s');
    metrics.maxScroll = main().scrollHeight - main().clientHeight;
    await shot('grid-loaded');

    // Sustained fast scroll: steady wheel-speed steps, wrapping to the top at
    // the end so every row is mounted, unmounted and remounted repeatedly.
    const t0 = performance.now();
    let next = 30000, passes = 0, steps = 0;
    while (performance.now() - t0 < SCROLL_MS) {
      const el = main();
      if (el.scrollTop >= el.scrollHeight - el.clientHeight - 2) { el.scrollTop = 0; passes++; }
      else el.scrollTop += 240;
      steps++;
      await sleep(16);
      if (performance.now() - t0 >= next) {
        await sample(metrics, `scroll${next / 1000}s`);
        if (next === Math.round(SCROLL_MS / 2 / 30000) * 30000) await shot('grid-mid');
        next += 30000;
      }
    }
    metrics.passes = passes;
    metrics.steps = steps;
    await sample(metrics, 'scrollEnd');
    await sleep(20000);
    await sample(metrics, 'idle20s');
    await shot('grid-end');
    const photos = performance.getEntriesByType('resource').filter(e => e.name.includes('/photo/'));
    metrics.posterRequests = photos.length;
    metrics.posterDistinct = new Set(photos.map(e => e.name)).size;
    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(metrics) });
    await emit(stage, metrics.maxScroll > 0 && passes > 0 ? 'PASS' : 'FAIL');
    await emit('native-driver');
  } catch {
    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(metrics) }).catch(() => {});
    await emit(stage, 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}
void run();
