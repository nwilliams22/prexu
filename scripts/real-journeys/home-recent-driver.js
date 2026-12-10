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
/** One entry per card in the row: its title (PosterCard's first text span). */
function cardTitles(section) {
  if (!section) return [];
  return [...section.querySelectorAll('button[aria-label="More options"]')].map(button => {
    let card = button.parentElement;
    while (card && card !== section) {
      const text = card.lastElementChild;
      if (text && !text.contains(button) && text.querySelector(':scope > span')) {
        return text.querySelector(':scope > span').textContent.trim();
      }
      card = card.parentElement;
    }
    return '';
  });
}
const scroller = section => [...(section?.querySelectorAll('div') ?? [])].find(el => el.scrollWidth > el.clientWidth + 1);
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
    row(TV_ROW).scrollIntoView({ block: 'center' });
    await sleep(2500);
    await shot('home-recent-tv');
    // The row scrolls horizontally; show its end too.
    const strip = scroller(row(TV_ROW));
    if (strip) { strip.scrollLeft = strip.scrollWidth; await sleep(2500); }
    await shot('home-recent-tv-end');

    // First card: expand its episode list, then open the show from it.
    if (strip) { strip.scrollLeft = 0; await sleep(500); }
    metrics.step = 1;
    row(TV_ROW).querySelector('button[aria-label="Expand details"]').click();
    await until(() => document.querySelector('button[aria-label="Close episode list"]'), 20000);
    metrics.step = 2;
    // The expander panel: the closest ancestor of its close button that
    // lists episodes, stopping before it would take in the TV row itself.
    const EP = /S\d{2}E\d{2}/g;
    const expander = () => {
      let el = document.querySelector('button[aria-label="Close episode list"]');
      while (el && !el.contains(row(TV_ROW))) {
        if ((el.textContent.match(EP) ?? []).length) return el;
        el = el.parentElement;
      }
      return null;
    };
    await until(expander, 20000);
    const panel = expander();
    metrics.step = 3;
    metrics.expanderEpisodes = panel.textContent.match(EP).length;
    panel.scrollIntoView({ block: 'end' });
    for (let el = panel.parentElement; el; el = el.parentElement) if (el.scrollHeight > el.clientHeight + 1) el.scrollTop = el.scrollHeight;
    await sleep(2500);
    await shot('home-recent-tv-expanded');
    [...panel.querySelectorAll('button')].find(b => b.textContent.includes('View Show')).click();
    await until(() => location.pathname.startsWith('/item/'), 20000);
    metrics.step = 4;
    metrics.viewShowRatingKey = Number(location.pathname.split('/').pop());
    await sleep(4000);
    await shot('home-recent-tv-show-detail');
    // Loaded once a heading is up and the page names the first card's show
    // (a one-season show opens straight on its season page, under the show name).
    await until(() => document.querySelector('main h1')
      && document.querySelector('main').textContent.toLowerCase().includes(titles[0].toLowerCase()), 30000);
    metrics.step = 5;
    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(metrics) });
    await emit(stage, metrics.tvCards > 0 && metrics.tvDistinct === metrics.tvCards && metrics.tvBlankTitles === 0 && metrics.expanderEpisodes > 0 && metrics.step === 5 ? 'PASS' : 'FAIL');
    await emit('native-driver');
  } catch {
    await fetch(`${endpoint}/metrics`, { method: 'POST', body: JSON.stringify(metrics) }).catch(() => {});
    await emit(stage, 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}
void run();
