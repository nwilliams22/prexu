import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
import { invoke } from '/node_modules/@tauri-apps/api/core.js';
import { listen } from '/node_modules/@tauri-apps/api/event.js';
const endpoint = __JOURNEY_ENDPOINT__;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn) {
  for (let n = 0; n < 600; n++) { if (await fn()) return; await sleep(100); }
  throw new Error('deadline');
}
const button = label => [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === label || b.title === label || b.textContent.trim() === label);
async function emit(journey, status) { await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) }); }
async function check(stage, active) {
  await until(async () => (await (await fetch(`${endpoint}/wake-state`, { method: 'POST', body: '' })).json()).active === active);
  await emit(stage, 'PASS');
}
async function run() {
  let stage = 'native-login';
  try {
    await saveRelayUrl('ws://127.0.0.1:1/ws');
    if (!sessionStorage.getItem('wake-login')) {
      await until(() => button('Sign in with Plex'));
      button('Sign in with Plex').click();
      await until(async () => Boolean((await getAuth())?.authToken));
      await until(async () => {
        [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'))?.click();
        return (await getServer())?.name === 'Prexu QA Test Server';
      });
      await emit(stage, 'PASS');
      sessionStorage.setItem('wake-login', 'yes');
      location.assign('/item/2');
      return;
    }
    if ((await getServer())?.name !== 'Prexu QA Test Server') throw new Error('scope');
    stage = 'wake-playing';
    let time = 0;
    await listen('player://time-pos', e => { time = e.payload; });
    await until(() => button('Play from Beginning') || button('▶ Play'));
    (button('Play from Beginning') || button('▶ Play')).click();
    await until(() => time > 2);
    await check(stage, 1);
    stage = 'wake-seek-layout';
    const before = await (await fetch(`${endpoint}/wake-state`, { method: 'POST', body: '' })).json();
    await invoke('player_seek', { seconds: 20 });
    await invoke('player_set_fullscreen', { fullscreen: true });
    await sleep(500);
    await invoke('player_set_fullscreen', { fullscreen: false });
    await sleep(500);
    const after = await (await fetch(`${endpoint}/wake-state`, { method: 'POST', body: '' })).json();
    if (after.events.length !== before.events.length) throw new Error('duplicate');
    await check(stage, 1);
    stage = 'wake-paused';
    button('Pause').click();
    await check(stage, 0);
    stage = 'wake-resumed';
    button('Play').click();
    await check(stage, 1);
    stage = 'wake-stopped';
    button('Stop').click();
    await check(stage, 0);
    stage = 'wake-before-exit';
    await until(() => button('Play from Beginning') || button('▶ Play'));
    (button('Play from Beginning') || button('▶ Play')).click();
    await check(stage, 1);
    await fetch(`${endpoint}/wake-close`, { method: 'POST', body: '' });
  } catch {
    await emit(stage, 'FAIL');
    await invoke('player_unload').catch(() => {});
    await emit('native-driver', 'FAIL');
  }
}
run();
