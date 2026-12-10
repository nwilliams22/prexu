/** Pop-out resize drops (BAD-719), through the real player UI: QA Surround
 *  (H.264 1080p) plays, "Pop out floating player" is clicked, then the pop-out
 *  window is resized in two scripted bursts, 10 s apart (805x545 to 1878x1088
 *  and back, one X ConfigureWindow per step). Reports dropped frames inside and outside
 *  the bursts and whether the lower-quality offer appeared. Fixture watch
 *  state is put back afterwards. Software GL under Xvfb: the drop counts
 *  compare builds on this machine; they are not the owner's GPU numbers. */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
import { invoke } from '/node_modules/@tauri-apps/api/core.js';
import { listen } from '/node_modules/@tauri-apps/api/event.js';
import { PLAYER_PERF_EVENT } from '/src/types/player-perf.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const FIXTURE = __POPOUT_FIXTURE__; // default '3', Prexu QA Surround: H.264 1080p, 60 s
const BURSTS = 2;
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
  return response;
}
const prompt = () => document.querySelector('[data-testid="quality-fallback-prompt"]');
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
function sum(list) {
  let dropped = 0, expected = 0;
  for (const s of list) {
    if (!s.estimatedVfFps) continue;
    dropped += s.droppedDelta;
    expected += s.estimatedVfFps * s.intervalMs / 1000;
  }
  return { samples: list.length, dropped, expected: Math.round(expected), ratio: expected > 0 ? dropped / expected : null };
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
  const report = { bursts: [] };
  let server, before;
  let promptSeenAt = null;
  const observer = new MutationObserver(() => { if (promptSeenAt == null && prompt()) promptSeenAt = Math.round(performance.now()); });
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
    before = await itemState(server, FIXTURE);
    let time = 0;
    unlisteners.push(await listen('player://time-pos', e => { time = e.payload; }));
    unlisteners.push(await listen(PLAYER_PERF_EVENT, e => {
      const p = e.payload;
      samples.push({ at: Math.round(performance.now()), droppedDelta: p.droppedDelta, intervalMs: p.intervalMs,
        estimatedVfFps: p.estimatedVfFps, hwdecCurrent: p.hwdecCurrent });
    }));
    observer.observe(document.body, { childList: true, subtree: true });

    stage = 'popout-resize-play';
    go(`/play/${FIXTURE}?offset=0`);
    await until(() => time > 0.5, 90000);
    await sleep(6000); // past the 5 s start grace
    await emit(stage, 'PASS');

    stage = 'popout-resize-enter';
    let popButton;
    await until(() => (popButton = document.querySelector('button[aria-label="Pop out floating player"]')), 10000);
    popButton.click();
    await until(() => document.querySelector('button[aria-label="Exit pop-out"]'), 10000);
    await sleep(3000);
    await emit(stage, 'PASS');

    stage = 'popout-resize-bursts';
    const quietFrom = performance.now();
    await sleep(6000);
    const quietTo = performance.now();
    for (let i = 0; i < BURSTS; i++) {
      const start = performance.now();
      const result = await (await post('popout-resize', '')).json();
      const end = performance.now();
      report.bursts.push({ start: Math.round(start), end: Math.round(end), ...result });
      await sleep(10000);
    }
    // A sample covers the second before it; one arriving up to 1.5 s after a
    // burst ends still contains burst frames.
    const inBurst = s => report.bursts.some(b => s.at - s.intervalMs < b.end + 1500 && s.at > b.start);
    const after = samples.filter(s => s.at > quietFrom);
    report.quiet = sum(samples.filter(s => s.at - s.intervalMs >= quietFrom && s.at <= quietTo));
    report.burst = sum(after.filter(inBurst));
    report.burstPerBurst = report.bursts.map(b => sum(samples.filter(s => s.at - s.intervalMs < b.end + 1500 && s.at > b.start)));
    report.outsideBursts = sum(after.filter(s => !inBurst(s)));
    report.hwdec = samples.at(-1)?.hwdecCurrent ?? null;
    report.promptSeen = promptSeenAt != null;
    report.promptAfterMs = promptSeenAt != null ? Math.round(promptSeenAt - quietFrom) : null;
    await emit(stage, 'PASS');

    stage = 'popout-resize-exit';
    document.querySelector('button[aria-label="Exit pop-out"]')?.click();
    await sleep(2000);
    await invoke('player_unload').catch(() => {});
    await sleep(2000);
    await restore(server, FIXTURE, before);
    report.restored = await itemState(server, FIXTURE);
    report.before = before;
    await post('perf', JSON.stringify({ fixtureKey: FIXTURE, windows: report, samples: samples.slice(-150) }));
    await emit(stage, 'PASS');
    await emit('native-driver', 'PASS');
  } catch (e) {
    await emit(stage, 'FAIL');
    await invoke('player_unload').catch(() => {});
    if (server && before) await restore(server, FIXTURE, before).catch(() => {});
    await post('perf', JSON.stringify({ fixtureKey: FIXTURE, failedStage: stage, error: String(e?.message || e), windows: report, samples: samples.slice(-150) })).catch(() => {});
    await emit('native-driver', 'FAIL');
  } finally { observer.disconnect(); for (const unlisten of unlisteners) unlisten(); }
}
run();
