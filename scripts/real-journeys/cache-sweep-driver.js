/**
 * prexu_cache:* localStorage bound in the real app (prexu-wl3b.12).
 *
 * Pass 1 signs in, opens Home and every library (scrolling each grid), and
 * records the real prexu_cache:* footprint. It then seeds 400 expired entries
 * (as left by servers and sections browsed long ago) and 300 live but old
 * entries large enough to push the total past the 2 MB budget, and reloads
 * the page. Pass 2 runs after main.tsx's startup sweep: no expired key may
 * remain, the total must be at most 2 MB, and the app's own fresh entries
 * must survive the oldest-first eviction.
 */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const PREFIX = 'prexu_cache:';
const MAX_BYTES = 2 * 1024 * 1024;
const PHASE = 'prexu-journey-cache-sweep';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(50); }
  throw new Error('deadline');
}
async function emit(journey, status = 'PASS') {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function shot(name) {
  const response = await fetch(`${endpoint}/screenshot`, { method: 'POST', body: name });
  if (!response.ok) throw new Error('screenshot');
}
/** Count, UTF-16 bytes and expired count of prexu_cache:* keys (sweep's own measure). */
function measure() {
  let keys = 0, bytes = 0, expired = 0, seeded = 0, app = 0;
  const now = Date.now();
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    const raw = localStorage.getItem(key) ?? '';
    keys++;
    bytes += (key.length + raw.length) * 2;
    if (key.includes('.invalid')) seeded++; else app++;
    try {
      const e = JSON.parse(raw);
      if (now - e.timestamp > e.ttlMs) expired++;
    } catch { expired++; }
  }
  return { keys, bytes, expired, seeded, app };
}
function record(metrics, label) {
  for (const [k, v] of Object.entries(measure())) metrics[`${label}_${k}`] = v;
}
const main = () => document.querySelector('main');
const nav = () => document.querySelector('nav[aria-label="Main navigation"]');
const NON_LIBRARY = new Set(['Home', 'Playlists', 'Downloads', 'Requests', 'Toggle sidebar']);

async function browse(metrics) {
  await until(() => nav() && nav().querySelectorAll('button[data-section-key]').length > 0);
  await sleep(8000);
  record(metrics, 'home');
  const tips = [...nav().querySelectorAll('button[data-section-key]')].map(el => el.dataset.tip).filter(t => t && !NON_LIBRARY.has(t));
  metrics.librariesBrowsed = 0;
  for (const tip of tips) {
    const button = [...nav().querySelectorAll('button[data-section-key]')].find(el => el.dataset.tip === tip);
    if (!button) continue;
    const before = location.pathname;
    button.click();
    await until(() => location.pathname !== before && location.pathname.startsWith('/library/'), 20000).catch(() => {});
    await until(() => document.querySelector('[data-grid-index]'), 30000).catch(() => {});
    // Scroll the whole grid once so every page of the section is fetched.
    const t0 = performance.now();
    while (main() && performance.now() - t0 < 15000) {
      const el = main();
      if (el.scrollTop >= el.scrollHeight - el.clientHeight - 2) break;
      el.scrollTop += 600;
      await sleep(30);
    }
    metrics.librariesBrowsed++;
    await sleep(1500);
  }
}

function seed() {
  const now = Date.now();
  const stalePayload = 'x'.repeat(2000);
  for (let i = 0; i < 400; i++) {
    localStorage.setItem(`${PREFIX}library-sections:http://stale-${i}.invalid:32400`,
      JSON.stringify({ data: stalePayload, timestamp: now - 3 * 3600_000, ttlMs: 30 * 60_000 }));
  }
  // Live (24 h TTL) but written 2-3 h ago: older than anything the app just cached.
  const livePayload = 'y'.repeat(3000);
  for (let i = 0; i < 300; i++) {
    localStorage.setItem(`${PREFIX}dashboard:http://old-${i}.invalid:32400:deck`,
      JSON.stringify({ data: livePayload, timestamp: now - 3 * 3600_000 + i * 1000, ttlMs: 24 * 3600_000 }));
  }
}

async function firstPass() {
  const metrics = {};
  let stage = 'native-login';
  try {
    await saveRelayUrl('ws://127.0.0.1:1/ws');
    await until(() => [...document.querySelectorAll('button')].some(b => b.textContent.includes('Sign in with Plex')));
    // Signed-out screen settles before the click, as in grid-memory-driver.js.
    await sleep(3000);
    record(metrics, 'boot');
    metrics.loginStep = 1;
    [...document.querySelectorAll('button')].find(b => b.textContent.includes('Sign in with Plex')).click();
    await until(async () => Boolean((await getAuth())?.authToken));
    metrics.loginStep = 2;
    await until(async () => {
      const server = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'));
      if (server) server.click();
      return (await getServer())?.name === 'Prexu QA Test Server';
    });
    metrics.loginStep = 3;
    await emit(stage);
    stage = 'native-cache-sweep';
    await browse(metrics);
    record(metrics, 'browsed');
    await shot('cache-sweep-browsed');
    seed();
    record(metrics, 'seeded');
    sessionStorage.setItem(PHASE, JSON.stringify(metrics));
    location.reload();
  } catch {
    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(metrics) }).catch(() => {});
    await emit(stage, 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}

async function secondPass(saved) {
  const metrics = JSON.parse(saved);
  sessionStorage.removeItem(PHASE);
  // The startup sweep ran in main.tsx before this module executed.
  record(metrics, 'startup');
  try {
    await until(() => nav() && nav().querySelectorAll('button[data-section-key]').length > 0);
    await sleep(8000);
    record(metrics, 'restarted');
    await shot('cache-sweep-restarted');
    const ok = metrics.seeded_expired >= 400 && metrics.startup_expired === 0 &&
      metrics.startup_bytes <= MAX_BYTES && metrics.restarted_bytes <= MAX_BYTES &&
      metrics.startup_app >= 1 && metrics.startup_seeded < metrics.seeded_seeded;
    metrics.pass = ok ? 1 : 0;
    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(metrics) });
    await emit('native-cache-sweep', ok ? 'PASS' : 'FAIL');
    await emit('native-driver', ok ? 'PASS' : 'FAIL');
  } catch {
    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(metrics) }).catch(() => {});
    await emit('native-cache-sweep', 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}

const saved = sessionStorage.getItem(PHASE);
void (saved ? secondPass(saved) : firstPass());
