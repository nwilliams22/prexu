/** Native frame-drop telemetry contract (prexu-wl3b.18): `player://perf`
 *  reports rising drop counts while the 4K HEVC Main10 QA fixture plays, at
 *  most once a second, and nothing while paused or while the window is
 *  unmapped. Plays through native IPC; no player UI acceptance claim. */
import { getAuth, getServer, getPreferences, saveRelayUrl } from '/src/services/storage/index.ts';
import { prepareSource } from '/src/services/plex-playback.ts';
import { invoke } from '/node_modules/@tauri-apps/api/core.js';
import { listen } from '/node_modules/@tauri-apps/api/event.js';
import { PLAYER_PERF_EVENT } from '/src/types/player-perf.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const FIXTURE_KEY = '30'; // Prexu QA 4K Subtitled 2027: HEVC Main 10, 3840x2160
// PREXU_JOURNEY_PERF_TRANSCODE=1: play through a forced server transcode (prexu-y2mq).
const FORCE_TRANSCODE = __PERF_TRANSCODE__;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(100); }
  throw new Error('deadline');
}
async function emit(journey, status) {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function post(route, body) {
  const response = await fetch(`${endpoint}/${route}`, { method: 'POST', body });
  if (!response.ok) throw new Error(route);
}
async function wakeups() {
  const response = await fetch(`${endpoint}/wakeups`, { method: 'POST', body: '' });
  if (!response.ok) throw new Error('wakeups');
  return response.json();
}
async function run() {
  let stage = 'native-login';
  const unlisteners = [];
  const samples = [];
  const windows = {};
  try {
    await saveRelayUrl('ws://127.0.0.1:1/ws');
    if (!sessionStorage.getItem('journey-login')) {
      let button;
      await until(() => (button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Sign in with Plex')));
      button.click();
      await until(async () => Boolean((await getAuth())?.authToken));
      await until(async () => {
        const serverButton = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'));
        serverButton?.click();
        return (await getServer())?.name === 'Prexu QA Test Server';
      });
      await emit(stage, 'PASS');
      sessionStorage.setItem('journey-login', 'done');
      location.assign('/item/2');
      return;
    }
    const server = await getServer();
    if (server?.name !== 'Prexu QA Test Server') throw new Error('scope');
    let ready = false, paused = true, time = 0;
    unlisteners.push(await listen('player://ready', () => { ready = true; }));
    unlisteners.push(await listen('player://paused', e => { paused = e.payload; }));
    unlisteners.push(await listen('player://time-pos', e => { time = e.payload; }));
    unlisteners.push(await listen(PLAYER_PERF_EVENT, e => {
      samples.push({ at: Math.round(performance.now()), paused, ...e.payload });
    }));
    const count = () => samples.length;

    stage = 'native-perf-playing';
    const prepared = await prepareSource({ server, ratingKey: FIXTURE_KEY, preferences: { ...(await getPreferences()).playback, ...(FORCE_TRANSCODE ? { directPlayPreference: 'never' } : {}) },
      offsetOverride: 0, skipCodecCheck: true });
    await invoke('player_load_url', { url: prepared.url, headers: {}, startOffsetMs: 0 });
    // Autoplay: pause is already false before the load, so mpv sends no
    // paused=false edge — a moving playhead is the playing signal.
    await until(() => ready && time > 0.5, 90000);
    const playStart = count();
    await sleep(20000);
    const playing = samples.slice(playStart);
    windows.playing = { from: playStart, to: count() };
    // The ≤ 1 Hz rule is checked on the native interval: under this CPU
    // limit the starved webview delivers events in bunches, so JS arrival
    // gaps say nothing about the emit rate.
    const dropped = playing.reduce((sum, s) => sum + s.droppedDelta, 0);
    // mpv resets its counters when a decoder re-init (hwdec retry) happens
    // mid-window, so require repeated rises rather than last > first.
    const total = x => x.frameDropCount + x.decoderFrameDropCount;
    const rising = playing.slice(1).filter((x, i) => total(x) > total(playing[i])).length >= 3;
    if (playing.length < 8 || playing.length > 24 || playing.some(s => s.intervalMs < 1000) ||
        dropped <= 0 || !rising) throw new Error('playing');
    await emit(stage, 'PASS');

    stage = 'native-perf-paused';
    await invoke('player_pause');
    await until(() => paused);
    await sleep(500);
    const pauseStart = count();
    const pumpBefore = await wakeups();
    await sleep(8000);
    const pumpAfter = await wakeups();
    windows.paused = { from: pauseStart, to: count(), pumpThreads: pumpAfter.threads,
      pumpSwitches: pumpAfter.switches - pumpBefore.switches };
    if (count() !== pauseStart) throw new Error('paused');
    await emit(stage, 'PASS');

    stage = 'native-perf-resumed';
    await invoke('player_play');
    await until(() => !paused);
    await sleep(500);
    const resumeStart = count();
    // First active sample is a silent baseline; the next is emitted ~1 s later.
    await until(() => count() > resumeStart, 6000);
    windows.resumed = { from: resumeStart, to: count() };
    await emit(stage, 'PASS');

    stage = 'native-perf-hidden';
    await post('unmap', '');
    await sleep(1500);
    const hiddenStart = count();
    await sleep(6000);
    windows.hidden = { from: hiddenStart, to: count() };
    await post('map', '');
    if (count() !== hiddenStart) throw new Error('hidden');
    await emit(stage, 'PASS');

    await invoke('player_unload');
    await post('perf', JSON.stringify({ fixtureKey: FIXTURE_KEY, windows, samples }));
    await emit('native-driver', 'PASS');
  } catch {
    await emit(stage, 'FAIL');
    await invoke('player_unload').catch(() => {});
    await post('perf', JSON.stringify({ fixtureKey: FIXTURE_KEY, failedStage: stage, windows, samples })).catch(() => {});
    await emit('native-driver', 'FAIL');
  } finally { for (const unlisten of unlisteners) unlisten(); }
}
run();
