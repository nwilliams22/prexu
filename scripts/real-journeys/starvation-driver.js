/** Dropped-frame fallback acceptance (prexu-wl3b.19), through the real player
 *  UI: the 4K HEVC Main10 fixture, starved of CPU and decoded in software,
 *  must raise the "Switch to 1080p (server transcode)" offer; accepting it must
 *  continue from the same position on a transcode whose drops stay under the
 *  5 % threshold; 1080p H.264 direct play under the same limit must not raise
 *  it. Fixture watch state is put back afterwards. */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
import { invoke } from '/node_modules/@tauri-apps/api/core.js';
import { listen } from '/node_modules/@tauri-apps/api/event.js';
import { PLAYER_PERF_EVENT } from '/src/types/player-perf.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const HEVC_4K = '30'; // Prexu QA 4K Subtitled 2027: HEVC Main 10, 3840x2160, 120 s
const H264_1080 = '3'; // Prexu QA Surround: H.264 1080p, 60 s
const THRESHOLD = 0.05;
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
const prompt = () => document.querySelector('[data-testid="quality-fallback-prompt"]');
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
function ratio(list) {
  let dropped = 0, expected = 0;
  for (const s of list) {
    if (!s.estimatedVfFps) continue;
    dropped += s.droppedDelta;
    expected += s.estimatedVfFps * s.intervalMs / 1000;
  }
  return expected > 0 ? dropped / expected : null;
}
async function itemState(server, key) {
  const r = await fetch(`${server.uri}/library/metadata/${key}`, { headers: { Accept: 'application/json', 'X-Plex-Token': server.accessToken } });
  const item = (await r.json()).MediaContainer.Metadata[0];
  return { offset: item.viewOffset || 0, viewCount: item.viewCount || 0 };
}
async function restore(server, key, before) {
  const q = `key=${key}&identifier=com.plexapp.plugins.library`;
  const h = { headers: { 'X-Plex-Token': server.accessToken } };
  if (before.viewCount === 0) await fetch(`${server.uri}/:/unscrobble?${q}`, h);
  if (before.offset > 0) await fetch(`${server.uri}/:/progress?${q}&time=${before.offset}&state=stopped`, h);
}
async function run() {
  let stage = 'native-login';
  const unlisteners = [];
  const samples = [];
  const report = {};
  let server;
  let failed = false;
  const states = {};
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
      location.assign('/');
      return;
    }
    server = await getServer();
    if (server?.name !== 'Prexu QA Test Server') throw new Error('scope');
    states[HEVC_4K] = await itemState(server, HEVC_4K);
    states[H264_1080] = await itemState(server, H264_1080);
    let time = 0, ready = 0;
    unlisteners.push(await listen('player://ready', () => { ready++; }));
    unlisteners.push(await listen('player://time-pos', e => { time = e.payload; }));
    unlisteners.push(await listen(PLAYER_PERF_EVENT, e => {
      const p = e.payload;
      samples.push({ at: Math.round(performance.now()), time: Math.round(time * 10) / 10, droppedDelta: p.droppedDelta,
        intervalMs: p.intervalMs, estimatedVfFps: p.estimatedVfFps, hwdecCurrent: p.hwdecCurrent });
    }));

    // 1. 4K HEVC10 in software under the CPU limit raises the offer.
    stage = 'starvation-offer';
    const start = performance.now();
    go(`/play/${HEVC_4K}?offset=0`);
    await until(() => time > 0.5, 90000);
    const playingFrom = samples.length;
    await until(() => Boolean(prompt()), 60000);
    const label = [...prompt().querySelectorAll('button')].map(b => b.textContent.trim());
    report.offer = { afterMs: Math.round(performance.now() - start), timePos: time, label,
      ratioBefore: ratio(samples.slice(playingFrom)), hwdec: samples.at(-1)?.hwdecCurrent };
    if (!label.includes('Switch to 1080p (server transcode)')) throw new Error('label');
    await post('screenshot', 'starvation-offer');
    await emit(stage, 'PASS');

    // 2. Accepting continues from the same position on a transcode under the threshold.
    stage = 'starvation-switch';
    const at = time;
    const readyBefore = ready;
    [...prompt().querySelectorAll('button')].find(b => b.textContent.startsWith('Switch to')).click();
    await until(() => ready > readyBefore || (time > 0 && Math.abs(time - at) > 0.01 && !prompt()), 90000);
    await until(() => time > at - 0.01 || time > 0.5, 60000);
    await sleep(2000);
    const resumedAt = time;
    await sleep(6000); // start grace + settle
    const switchedFrom = samples.length;
    await sleep(15000);
    const after = samples.slice(switchedFrom);
    report.switch = { at, resumedAt, samples: after.length, ratioAfter: ratio(after),
      hwdec: after.at(-1)?.hwdecCurrent, promptAgain: Boolean(prompt()) };
    await post('screenshot', 'starvation-switched');
    const switchOk = Math.abs(resumedAt - at) <= 6 && after.length >= 5 &&
      report.switch.ratioAfter != null && report.switch.ratioAfter <= THRESHOLD && !report.switch.promptAgain;
    report.switch.positionOk = Math.abs(resumedAt - at) <= 6;
    await emit(stage, switchOk ? 'PASS' : 'FAIL');
    failed ||= !switchOk;

    // 3. 1080p H.264 direct play under the same limit does not raise it.
    stage = 'starvation-h264-clean';
    if (prompt()) [...prompt().querySelectorAll('button')].find(b => b.textContent.startsWith('Keep'))?.click();
    go(`/play/${H264_1080}?offset=0`);
    await until(() => time > 0.5 && time < 5, 90000);
    const h264From = samples.length;
    await sleep(30000);
    const h264 = samples.slice(h264From);
    report.h264 = { samples: h264.length, ratio: ratio(h264), hwdec: h264.at(-1)?.hwdecCurrent, prompt: Boolean(prompt()) };
    await post('screenshot', 'starvation-h264');
    const h264Ok = !prompt() && h264.length >= 10;
    await emit(stage, h264Ok ? 'PASS' : 'FAIL');
    failed ||= !h264Ok;

    await invoke('player_unload').catch(() => {});
    stage = 'starvation-restore';
    await sleep(2000);
    for (const key of [HEVC_4K, H264_1080]) await restore(server, key, states[key]);
    report.restored = { [HEVC_4K]: await itemState(server, HEVC_4K), [H264_1080]: await itemState(server, H264_1080), before: states };
    await post('perf', JSON.stringify({ fixtureKey: HEVC_4K, windows: report, samples: samples.slice(-150) }));
    await emit(stage, 'PASS');
    await emit('native-driver', failed ? 'FAIL' : 'PASS');
  } catch (e) {
    await emit(stage, 'FAIL');
    await invoke('player_unload').catch(() => {});
    if (server) for (const key of Object.keys(states)) await restore(server, key, states[key]).catch(() => {});
    await post('perf', JSON.stringify({ fixtureKey: HEVC_4K, failedStage: stage, error: String(e?.message || e), windows: report, samples: samples.slice(-150) })).catch(() => {});
    await emit('native-driver', 'FAIL');
  } finally { for (const unlisten of unlisteners) unlisten(); }
}
run();
