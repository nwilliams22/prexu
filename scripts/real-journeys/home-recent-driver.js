/** Home "Recently Added in TV Shows" row: distinct shows, load time, memory (BAD-705). */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const TV_ROW = 'Recently Added in TV Shows';
const MOVIE_ROW_PREFIX = 'Recently Added in ';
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
async function rss() {
  const response = await fetch(`${endpoint}/rss`, { method: 'POST', body: '' });
  if (!response.ok) throw new Error('rss');
  return response.json();
}
const row = title => document.querySelector(`section[role="group"][aria-label="${title}"]`);
/** One entry per card in the row: its title text (the card's first text line). */
function cardTitles(section) {
  if (!section) return [];
  return [...section.querySelectorAll('button[aria-label="More options"]')].map(button => {
    const card = button.closest('div[style*="cursor: pointer"]') ?? button.parentElement;
    return (card?.innerText ?? '').split('\n').map(s => s.trim()).filter(Boolean)[0] ?? '';
  });
}
async function run() {
  let stage = 'native-login';
  const metrics = {};
  try {
    await saveRelayUrl('ws://127.0.0.1:1/ws');
    await until(() => [...document.querySelectorAll('button')].some(b => b.textContent.includes('Sign in with Plex')));
    [...document.querySelectorAll('button')].find(b => b.textContent.includes('Sign in with Plex')).click();
    await until(async () => Boolean((await getAuth())?.authToken));
    let selectedAt = 0;
    await until(async () => {
      const server = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'));
      if (server && !selectedAt) { selectedAt = performance.now(); server.click(); }
      return (await getServer())?.name === 'Prexu QA Test Server';
    });
    await emit(stage);

    stage = 'native-home-recent-tv';
    // Time from choosing the server (cold cache: fresh profile) to the
    // first TV card, and to every Recently Added row having cards.
    await until(() => cardTitles(row(TV_ROW)).length > 0);
    metrics.tvRowMs = Math.round(performance.now() - selectedAt);
    await until(() => {
      const rows = [...document.querySelectorAll('section[role="group"]')].filter(s => s.getAttribute('aria-label')?.startsWith(MOVIE_ROW_PREFIX));
      return rows.length > 0 && rows.every(s => cardTitles(s).length > 0);
    });
    metrics.allRecentRowsMs = Math.round(performance.now() - selectedAt);
    // Let posters load and the background revalidation settle.
    await sleep(10000);
    const titles = cardTitles(row(TV_ROW));
    metrics.tvCards = titles.length;
    metrics.tvDistinct = new Set(titles).size;
    metrics.tvBlankTitles = titles.filter(t => !t).length;
    metrics.domNodes = document.getElementsByTagName('*').length;
    const r = await rss();
    metrics.homeWebRssMB = r.webRssMB;
    metrics.homeWebPeakMB = r.webPeakMB;
    metrics.homeTreeRssMB = r.treeRssMB;
    // The row scrolls horizontally; show its end too.
    await shot('home-recent-tv');
    const scroller = row(TV_ROW)?.querySelector('[style*="overflow"]');
    if (scroller) { scroller.scrollLeft = scroller.scrollWidth; await sleep(1500); }
    await shot('home-recent-tv-end');
    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(metrics) });
    await emit(stage, metrics.tvCards > 0 && metrics.tvDistinct === metrics.tvCards && metrics.tvBlankTitles === 0 ? 'PASS' : 'FAIL');
    await emit('native-driver');
  } catch {
    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(metrics) }).catch(() => {});
    await emit(stage, 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}
void run();
