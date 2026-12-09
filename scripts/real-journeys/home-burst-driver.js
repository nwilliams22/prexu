/**
 * Home refetches during a burst of library notifications (BAD-708).
 *
 * Signs in, waits for Home to settle, then asks the QA server for a scan and
 * an empty-trash of every library section, several times in about a second,
 * through the app's own admin calls. Each produces activity/timeline
 * notifications on the Plex WebSocket. Counts the dashboard's own
 * "refetch triggered" log lines per row (one per HTTP request) and the
 * completion-counter bumps that caused them. Read-only for metadata: a scan of
 * unchanged files and an empty trash change no item.
 */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
import { getLibrarySections } from '/src/services/plex-library/base.ts';
import { scanLibrary, emptyLibraryTrash } from '/src/services/plex-library/admin.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const ROUNDS = 5;
const OBSERVE_MS = 45000;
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

// The logger writes debug and trace lines through console.debug in dev builds.
const events = [];
const original = console.debug.bind(console);
console.debug = (...args) => {
  const text = String(args[0] ?? '');
  const at = performance.now();
  if (text.includes('completion counter incremented')) events.push({ at, kind: 'notification' });
  for (const rowName of ['movies', 'shows', 'deck']) {
    if (text.includes(`dashboard ${rowName} refetch triggered`)) events.push({ at, kind: 'start', row: rowName });
    if (text.includes(`dashboard ${rowName} fetch complete`)) events.push({ at, kind: 'done', row: rowName });
  }
  original(...args);
};

const rowCards = () => [...document.querySelectorAll('section[role="group"]')]
  .filter(s => s.getAttribute('aria-label')?.startsWith('Recently Added in '))
  .map(s => ({ row: s.getAttribute('aria-label'), cards: s.querySelectorAll('button[aria-label="More options"]').length }));

function summarize(since) {
  const window = events.filter(e => e.at >= since);
  const out = { notifications: window.filter(e => e.kind === 'notification').length };
  for (const row of ['movies', 'shows', 'deck']) {
    const starts = window.filter(e => e.kind === 'start' && e.row === row).map(e => e.at);
    // Most requests started within any one second.
    let maxPerSecond = 0;
    for (const t of starts) maxPerSecond = Math.max(maxPerSecond, starts.filter(s => s >= t && s < t + 1000).length);
    // Most requests of this row in flight at the same time.
    let inFlight = 0, maxInFlight = 0;
    for (const e of window.filter(x => x.row === row)) {
      inFlight = Math.max(0, inFlight + (e.kind === 'start' ? 1 : -1));
      maxInFlight = Math.max(maxInFlight, inFlight);
    }
    out[row] = { requests: starts.length, maxStartsInOneSecond: maxPerSecond, maxInFlight, completed: window.filter(e => e.kind === 'done' && e.row === row).length };
  }
  return out;
}

// The launcher accepts only flat numeric metrics.
function flatten(metrics) {
  const out = {};
  const rows = rs => ({ rows: rs.length, minCards: rs.length ? Math.min(...rs.map(r => r.cards)) : 0 });
  for (const [key, value] of Object.entries(metrics)) {
    if (typeof value === 'number') out[key] = value;
    else if (Array.isArray(value)) for (const [k, v] of Object.entries(rows(value))) out[`${key}.${k}`] = v;
    else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        if (typeof v === 'number') out[`${key}.${k}`] = v;
        else for (const [k2, v2] of Object.entries(v)) out[`${key}.${k}.${k2}`] = v2;
      }
    }
  }
  return out;
}

async function run() {
  let stage = 'native-login';
  const metrics = {};
  try {
    await saveRelayUrl('ws://127.0.0.1:1/ws');
    metrics.loginStep = 1;
    await until(() => [...document.querySelectorAll('button')].some(b => b.textContent.includes('Sign in with Plex')));
    metrics.loginStep = 2;
    [...document.querySelectorAll('button')].find(b => b.textContent.includes('Sign in with Plex')).click();
    await until(async () => Boolean((await getAuth())?.authToken));
    metrics.loginStep = 3;
    await until(async () => {
      const server = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'));
      if (server) server.click();
      return (await getServer())?.name === 'Prexu QA Test Server';
    });
    await emit(stage);

    stage = 'native-home-burst';
    await until(() => rowCards().length > 0 && rowCards().every(r => r.cards > 0));
    await sleep(8000); // initial load and background revalidation settle
    metrics.beforeRows = rowCards();
    metrics.idle = summarize(performance.now() - 8000);

    const server = await getServer();
    const sections = await getLibrarySections(server.uri, server.accessToken);
    metrics.sections = sections.length;
    const burstAt = performance.now();
    let requests = 0;
    for (let round = 0; round < ROUNDS; round += 1) {
      for (const section of sections) {
        await scanLibrary(server.uri, server.accessToken, section.key).catch(() => {});
        await emptyLibraryTrash(server.uri, server.accessToken, section.key).catch(() => {});
        requests += 2;
      }
      await sleep(150);
    }
    metrics.burstAdminRequests = requests;
    metrics.burstSendMs = Math.round(performance.now() - burstAt);
    await sleep(OBSERVE_MS);
    metrics.burst = summarize(burstAt);
    metrics.afterRows = rowCards();
    document.querySelector('section[role="group"]')?.scrollIntoView({ block: 'center' });
    await sleep(1500);
    await shot('home-burst');
    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(flatten(metrics)) });
    const ok = metrics.burst.notifications > 0
      && ['movies', 'shows', 'deck'].every(r => metrics.burst[r].maxInFlight <= 1 && metrics.burst[r].completed === metrics.burst[r].requests)
      && metrics.afterRows.length > 0 && metrics.afterRows.every(r => r.cards > 0);
    await emit(stage, ok ? 'PASS' : 'FAIL');
    await emit('native-driver');
  } catch (error) {
    console.error('home-burst driver failed', error);
    metrics.buttons = document.querySelectorAll('button').length;
    await shot('home-burst').catch(() => {});
    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(flatten(metrics)) }).catch(() => {});
    await emit(stage, 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}
void run();
