/**
 * Up Next after a movie follows an episode across an app restart (BAD-718),
 * in the real Tauri webview against the QA server. Nothing is mocked.
 *
 * 1. Sign in and play "Prexu QA Seasons" S01E01 through the detail page's
 *    Play button. The app builds its automatic episode queue; Up Next lists
 *    the episodes with S01E01 as Now Playing.
 * 2. Quit and restart the app. The episode queue is restored from
 *    localStorage exactly as an older build left it.
 * 3. Play "Prexu QA Pattern" (a movie). The leftover queue is cleared: Up
 *    Next is empty with no count and no Now Playing row, and the Next and
 *    Previous shortcuts (Shift+N / Shift+P) and the top-bar Previous button
 *    do not leave the movie.
 */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
import { clickSignIn } from '/scripts/real-journeys/driver-ui.js';
import { listen } from '/node_modules/@tauri-apps/api/event.js';
const endpoint = __JOURNEY_ENDPOINT__;
const restarted = __JOURNEY_RESTARTED__;
const episodes = __QUEUE_FIXTURES__;
const QUEUE_KEY = 'prexu_playback_queue';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(100); }
  throw new Error('deadline');
}
async function emit(journey, status = 'PASS') {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function shot(name) {
  const response = await fetch(`${endpoint}/screenshot`, { method: 'POST', body: name });
  if (!response.ok) throw new Error('screenshot');
}
const savedQueue = () => JSON.parse(localStorage.getItem(QUEUE_KEY) || 'null');
const button = label => [...document.querySelectorAll('button')].find(b =>
  b.getAttribute('aria-label') === label || b.textContent.trim() === label);
const playButton = () => [...document.querySelectorAll('button')].find(b =>
  /^(▶\s*)?(Play|Play from Beginning)$/.test(b.textContent.trim()));
const queuePanel = () => document.querySelector('[role="dialog"][aria-label="Playback queue"]');
const queueButtonCount = () => {
  const b = button('Playback queue');
  return b ? b.textContent.replace(/\s+/g, '') : null;
};
function key(k, shift) {
  for (const type of ['keydown', 'keyup']) {
    window.dispatchEvent(new KeyboardEvent(type, { key: k, shiftKey: shift, bubbles: true }));
  }
}
/** Start playback from the detail page and wait for native time to move. */
async function play(title) {
  await until(() => [...document.querySelectorAll('h1,h2')].some(h => h.textContent.includes(title)) && playButton());
  let time = 0;
  const unlisten = await listen('player://time-pos', e => { time = e.payload; });
  try {
    playButton().click();
    await until(() => time > 1, 90000);
  } finally { unlisten(); }
}
/** Show the player chrome and open the Up Next panel. */
async function openUpNext() {
  document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 640, clientY: 400 }));
  await until(() => button('Playback queue'));
  if (!queuePanel()) button('Playback queue').click();
  await until(() => queuePanel());
  await sleep(500);
}

async function run() {
  let stage = 'native-login';
  try {
    await saveRelayUrl('ws://127.0.0.1:1/ws');
    if (!restarted && !localStorage.getItem('journey-login')) {
      await clickSignIn();
      await until(async () => Boolean((await getAuth())?.authToken));
      await until(async () => {
        const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('Prexu QA Test Server'));
        if (b) b.click();
        return (await getServer())?.name === 'Prexu QA Test Server';
      });
      await emit(stage);
      localStorage.setItem('journey-login', 'done');
      location.assign(`/item/${episodes[0].key}`);
      return;
    }
    if (!restarted) {
      stage = 'upnext-episode-queue';
      await play(episodes[0].title);
      // The automatic queue holds both season-1 episodes with S01E01 current.
      await until(() => {
        const q = savedQueue();
        return q?.source === 'auto-episodes' && q.currentIndex === 0 &&
          q.items[0]?.ratingKey === episodes[0].key && q.items.some(i => i.ratingKey === episodes[1].key);
      });
      await openUpNext();
      if (!queuePanel().textContent.includes('Now Playing')) throw new Error('episode-now-playing');
      await shot('upnext-episode');
      await emit(stage);
      // Quit the app with the episode queue saved, as the owner did.
      await fetch(`${endpoint}/restart`, { method: 'POST', body: '' });
      return;
    }

    if (location.pathname !== '/item/2') {
      stage = 'upnext-restored-after-restart';
      const restored = savedQueue();
      if (restored?.source !== 'auto-episodes' || !restored.items.some(i => i.ratingKey === episodes[1].key)) throw new Error('not-restored');
      await emit(stage);
      location.assign('/item/2');
      return;
    }

    stage = 'upnext-movie-cleared';
    await play('Prexu QA Pattern');
    await until(() => (savedQueue()?.items.length ?? 0) === 0, 15000);
    await openUpNext();
    const panel = queuePanel().textContent;
    if (panel.includes('Now Playing') || panel.includes('Part') || panel.includes('S01E') ||
        !panel.includes('No items in queue')) throw new Error('panel');
    // The queue button shows no count badge.
    if (queueButtonCount() !== '') throw new Error('count');
    await shot('upnext-movie-panel');
    await emit(stage);

    stage = 'upnext-movie-next-prev';
    queuePanel().querySelector('button[aria-label="Close"]').click();
    await until(() => !queuePanel());
    // Any new item would load through mpv and emit player://prepared.
    let loads = 0, time = 0;
    const unlisten = [
      await listen('player://prepared', () => { loads++; }),
      await listen('player://time-pos', e => { time = e.payload; }),
    ];
    try {
      const before = time || 1;
      key('N', true);
      await sleep(2000);
      key('P', true);
      await sleep(3000);
      if (loads !== 0 || time < before || (savedQueue()?.items.length ?? 0) !== 0) throw new Error('moved');
    } finally { unlisten.forEach(u => u()); }
    if (button('Previous')) throw new Error('previous-shown');
    await shot('upnext-movie');
    await emit(stage);
    await emit('native-driver');
  } catch {
    await emit(stage, 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}
run();
