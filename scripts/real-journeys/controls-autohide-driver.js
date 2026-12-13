/** Player chrome auto-hide after real speed picks, window blur and pointer exit. */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
import { listen } from '/node_modules/@tauri-apps/api/event.js';
import { invoke } from '/node_modules/@tauri-apps/api/core.js';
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
async function post(path, body) {
  const response = await fetch(`${endpoint}/${path}`, { method: 'POST', body });
  if (!response.ok) throw new Error(path);
}
const input = (action, x = 0, y = 0) => post('input', JSON.stringify({ action, x: Math.round(x), y: Math.round(y) }));
const key = name => post('input', JSON.stringify({ action: 'key', key: name, x: 0, y: 0 }));
const shot = name => post('screenshot', name);
const button = text => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === text);
const speedSelect = () => document.querySelector('select[aria-label="Playback speed"]');
/** The controls root fades with inline opacity; hidden means a faded ancestor. */
function chromeHidden() {
  for (let el = speedSelect(); el; el = el.parentElement) {
    if (Number(getComputedStyle(el).opacity) < 0.05) return true;
  }
  return false;
}
const center = el => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
async function showChrome(step) {
  // Real pointer motion over the video area wakes the chrome.
  await input('move', innerWidth / 2 + step, innerHeight / 3);
  await input('move', innerWidth / 2 + step + 40, innerHeight / 3 + 20);
  await until(() => speedSelect() && !chromeHidden(), 5000);
}
/** Hide must happen on the normal idle timer (3 s), not via a later toggle. */
async function expectHidden(name) {
  const start = performance.now();
  await until(chromeHidden, 8000);
  // Let the 300 ms fade finish and a fresh frame reach the X server.
  await sleep(1200);
  if (!chromeHidden()) throw new Error('reappeared');
  await shot(name);
  return performance.now() - start;
}

let step = 'start';
async function run() {
  let stage = 'native-login';
  try {
    await saveRelayUrl('ws://127.0.0.1:1/ws');
    if (!sessionStorage.getItem('journey-login')) {
      // Wait for the login paint first (StrictMode's effect cleanup aborts a
      // sign-in started earlier; see driver-ui.js).
      const { clickSignIn } = await import('/scripts/real-journeys/driver-ui.js');
      await clickSignIn();
      await until(async () => Boolean((await getAuth())?.authToken));
      await until(async () => {
        const server = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'));
        if (server) server.click();
        return (await getServer())?.name === 'Prexu QA Test Server';
      });
      await emit(stage);
      sessionStorage.setItem('journey-login', 'done');
      location.assign('/item/2');
      return;
    }
    stage = 'native-play-advance';
    // Match the owner's ~1900 px wide window so the seek bar is checked at that size.
    await post('resize', '');
    await until(() => [...document.querySelectorAll('h1,h2')].some(h => h.textContent === 'Prexu QA Pattern'));
    let time = 0;
    const unlisten = await listen('player://time-pos', event => { time = event.payload; });
    try {
      const start = button('Play from Beginning') || button('▶ Play');
      if (!start) throw new Error('play');
      start.click();
      await until(() => time > 1 && speedSelect());
      await emit(stage);

      // 0. Subtitles sit above the bar while it shows and drop back when it
      // hides (prexu-yox2). QA Pattern's first subtitle track is selected.
      stage = 'controls-subs-above-chrome';
      step = 'subs';
      await invoke('player_set_sub_track', { id: 1 });
      await showChrome(0);
      await sleep(1000);
      await shot('0-subs-controls-shown');
      await expectHidden('0-subs-controls-hidden');
      await emit(stage);

      // 1. Mouse: open the native popup with a real click, pick 1.25× with keys.
      stage = 'controls-hide-after-mouse-speed';
      await showChrome(0);
      await input('click', ...center(speedSelect()));
      await sleep(700);
      await shot('1-speed-popup-open');
      await key('Down');
      await key('Return');
      await until(() => speedSelect().value === '1.25', 3000);
      await shot('2-speed-1.25-picked');
      await expectHidden('3-hidden-after-mouse-pick');
      await emit(stage);

      // 2. Keyboard: focus stays on the select; Space opens it, Up + Enter picks 1×.
      stage = 'controls-hide-after-keyboard-speed';
      step = 'await showChrome(-120);';
      await showChrome(-120);
      speedSelect().focus();
      step = "await key('space');";
      await key('space');
      await sleep(700);
      step = "await key('Up');";
      await key('Up');
      await key('Return');
      step = "await until(() => speedSelect().value === '1', 3000);";
      await until(() => speedSelect().value === '1', 3000);
      await shot('4-speed-1-picked-keyboard');
      step = "if (document.activeElement !== speedSelect()) throw new Error('focus-lost');";
      if (document.activeElement !== speedSelect()) throw new Error('focus-lost');
      step = "await expectHidden('5-hidden-after-keyboard-pick');";
      await expectHidden('5-hidden-after-keyboard-pick');
      await emit(stage);

      // 3. Owner's repro: popup open, then another app takes focus and the pointer.
      stage = 'controls-hide-after-blur';
      await showChrome(60);
      await input('click', ...center(speedSelect()));
      await sleep(700);
      await input('blur');
      await sleep(300);
      await shot('6-other-app-focused');
      await expectHidden('7-hidden-after-window-blur');
      await emit(stage);
    } finally { unlisten(); }
    await emit('native-driver');
  } catch {
    // Name the failing step on screen for the failure frame.
    const note = document.createElement('div');
    note.textContent = `journey step: ${step}; speed=${speedSelect()?.value}; focused=${document.activeElement?.tagName}`;
    note.style.cssText = 'position:fixed;top:40%;left:30%;z-index:99999;background:#fff;color:#000;font:20px monospace;padding:8px';
    document.body.append(note);
    await sleep(500);
    await shot('failure').catch(() => {});
    await emit(stage, 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}
void run();
