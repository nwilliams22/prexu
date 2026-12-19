import { getAuth, getServer, saveRelayUrl, getActiveUser, getUserPreferences, saveUserPreferences } from '/src/services/storage/index.ts';
import { invoke } from '/node_modules/@tauri-apps/api/core.js';
import { listen } from '/node_modules/@tauri-apps/api/event.js';
const endpoint = __JOURNEY_ENDPOINT__;
const html5 = __WAKE_HTML5__;
const transport = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) { if (await fn()) return; await sleep(100); }
  throw new Error('deadline');
}
const button = label => [...document.querySelectorAll('button')].filter(b => !b.closest('[inert]') && getComputedStyle(b).visibility !== 'hidden').find(b => b.getAttribute('aria-label') === label || b.title === label || b.textContent.trim() === label);
async function emit(journey, status) { await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) }); }
async function check(stage, active) {
  await until(async () => (await (await fetch(`${endpoint}/wake-state`, { method: 'POST', body: '' })).json()).active === active);
  await emit(stage, 'PASS');
  if (['wake-playing', 'wake-paused'].includes(stage)) await fetch(`${endpoint}/wake-capture`, { method: 'POST', body: stage });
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
      if (html5) {
        const user = await getActiveUser();
        const prefs = await getUserPreferences(user.id);
        await saveUserPreferences(user.id, { ...prefs, playback: { ...prefs.playback, playerEngine: 'html5' } });
      }
      sessionStorage.setItem('wake-login', 'yes');
      location.assign('/item/2');
      return;
    }
    if ((await getServer())?.name !== 'Prexu QA Test Server') throw new Error('scope');
    stage = 'wake-playing';
    let time = 0;
    await listen('player://time-pos', e => { time = e.payload; });
    await until(() => !button('Stop') && (button('Play from Beginning') || button('▶ Play')));
    (button('Play from Beginning') || button('▶ Play')).click();
    await until(() => html5 ? document.querySelector('video')?.currentTime > 2 : time > 2);
    await check(stage, 1);
    if (html5) for (const event of ['play','playing','pause','seeking','seeked','waiting','ended','error']) {
      document.querySelector('video').addEventListener(event, () => { if (transport.length < 30) transport.push(event); });
    }
    stage = html5 ? 'wake-html5-stable' : 'wake-seek-layout';
    const before = await (await fetch(`${endpoint}/wake-state`, { method: 'POST', body: '' })).json();
    if (html5) await sleep(1000);
    else {
    await invoke('player_seek', { seconds: 20 });
    await invoke('player_set_fullscreen', { fullscreen: true });
    await sleep(500);
    await invoke('player_set_fullscreen', { fullscreen: false });
    await sleep(500);
    await invoke('player_enter_minimize', { width: 400, height: 225 });
    await invoke('player_exit_minimize');
    await invoke('player_enter_popout', { width: 400, height: 225 });
    await sleep(500);
    await invoke('player_exit_popout');
    }
    const after = await (await fetch(`${endpoint}/wake-state`, { method: 'POST', body: '' })).json();
    if (after.events.length !== before.events.length) throw new Error('duplicate');
    await check(stage, 1);
    stage = 'wake-paused';
    await until(() => button('Pause'));
    button('Pause').click();
    await check(stage, 0);
    stage = 'wake-resumed';
    await until(() => button('Play'));
    button('Play').click();
    await check(stage, 1);
    stage = 'wake-stopped';
    await until(() => button('Stop'));
    button('Stop').click();
    await check(stage, 0);
    if (!html5) {
      stage = 'wake-ended';
      await until(() => !button('Stop') && (button('Play from Beginning') || button('▶ Play')));
      (button('Play from Beginning') || button('▶ Play')).click();
      await check('wake-replay', 1);
      await invoke('player_seek', { seconds: 118 });
      await check(stage, 0);
      if (button('Stop')) button('Stop').click();
    }
    stage = 'wake-before-exit';
    await until(() => !button('Stop') && (button('Play from Beginning') || button('▶ Play')));
    (button('Play from Beginning') || button('▶ Play')).click();
    await check(stage, 1);
    await fetch(`${endpoint}/wake-close`, { method: 'POST', body: '' });
  } catch {
    const video = document.querySelector('video');
    await fetch(`${endpoint}/wake-diagnostic`, { method: 'POST', body: JSON.stringify({
      events: transport, paused: video?.paused ?? true, ended: video?.ended ?? false,
      seeking: video?.seeking ?? false, ready: video?.readyState ?? 0,
      time: Number.isFinite(video?.currentTime) ? video.currentTime : 0,
      error: video?.error?.code ?? 0,
    }) });
    await emit(stage, 'FAIL');
    await invoke('player_unload').catch(() => {});
    await emit('native-driver', 'FAIL');
  }
}
run();
