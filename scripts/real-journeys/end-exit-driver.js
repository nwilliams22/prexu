/** Normal end of playback raises no player error (prexu-wl3b.14), through the
 *  real player UI on the QA 4K HEVC Main10 fixture. Each try puts a resume
 *  point 25 s before the end on the server, clicks "Resume from" on the
 *  detail page and lets the clip play to EOF (the player then exits on its
 *  own). The pop-out path also clicks "Pop out floating player" first. A try
 *  fails if any `player://error` event arrives, or player error text is on
 *  screen, in the 6 s after EOF. Watch state is put back afterwards. */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
import { invoke } from '/node_modules/@tauri-apps/api/core.js';
import { listen } from '/node_modules/@tauri-apps/api/event.js';
const endpoint = __JOURNEY_ENDPOINT__;
const FIXTURE = '30'; // Prexu QA 4K Subtitled 2027: HEVC Main 10, 3840x2160
const TRIES = 3;
const TAIL_MS = 25000;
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
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
async function itemState(server, key) {
  const r = await fetch(`${server.uri}/library/metadata/${key}`, { headers: { Accept: 'application/json', 'X-Plex-Token': server.accessToken } });
  const item = (await r.json()).MediaContainer.Metadata[0];
  return { offset: item.viewOffset || 0, viewCount: item.viewCount || 0, duration: item.duration || 0 };
}
async function setProgress(server, key, time) {
  const q = `key=${key}&identifier=com.plexapp.plugins.library`;
  await fetch(`${server.uri}/:/progress?${q}&time=${time}&state=stopped`, { headers: { 'X-Plex-Token': server.accessToken } });
}
async function restore(server, key, before) {
  const q = `key=${key}&identifier=com.plexapp.plugins.library`;
  const h = { headers: { 'X-Plex-Token': server.accessToken } };
  if (before.viewCount === 0) await fetch(`${server.uri}/:/unscrobble?${q}`, h);
  else await fetch(`${server.uri}/:/scrobble?${q}`, h);
  if (before.offset > 0) await setProgress(server, key, before.offset);
}
const errorText = () => /Player error|Raw\(-?\d+\)/.test(document.body.innerText);
async function run() {
  let stage = 'native-login';
  const unlisteners = [];
  const tries = [];
  let server, before;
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
    if (!before.duration) throw new Error('duration');
    let time = 0, eofs = 0;
    const errors = [];
    unlisteners.push(await listen('player://time-pos', e => { time = e.payload; }));
    unlisteners.push(await listen('player://eof', () => { eofs += 1; }));
    unlisteners.push(await listen('player://error', e => { errors.push(String(e.payload).slice(0, 80)); }));

    for (const path of ['resumed', 'popout']) {
      stage = `end-exit-${path}`;
      let pathOk = true;
      for (let i = 1; i <= TRIES; i++) {
        const resumeAt = before.duration - TAIL_MS;
        await setProgress(server, FIXTURE, resumeAt);
        go('/');
        await sleep(1500);
        go(`/item/${FIXTURE}`);
        let resume;
        await until(() => (resume = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Resume from'))), 30000);
        time = 0;
        const errorsBefore = errors.length, eofsBefore = eofs;
        resume.click();
        await until(() => time > 0.5, 90000);
        const startedAt = time;
        let popped = null;
        if (path === 'popout') {
          let popButton;
          await until(() => (popButton = document.querySelector('button[aria-label="Pop out floating player"]')), 10000);
          popButton.click();
          await until(() => document.querySelector('button[aria-label="Exit pop-out"]'), 10000);
          popped = true;
        }
        await until(() => eofs > eofsBefore, 120000);
        await sleep(6000);
        const tryErrors = errors.slice(errorsBefore);
        const shown = errorText();
        const ok = tryErrors.length === 0 && !shown;
        tries.push({ path, try: i, resumeAtMs: resumeAt, startedAtS: Math.round(startedAt), popped,
          errorEvents: tryErrors, errorTextShown: shown, routeAfter: location.pathname, ok });
        await post('screenshot', `end-exit-${path}-${i}`);
        if (!ok) pathOk = false;
      }
      await emit(stage, pathOk ? 'PASS' : 'FAIL');
    }

    stage = 'end-exit-restore';
    await invoke('player_unload').catch(() => {});
    await restore(server, FIXTURE, before);
    const after = await itemState(server, FIXTURE);
    await post('perf', JSON.stringify({ fixtureKey: FIXTURE, tries, before, restored: after, samples: [] }));
    await emit(stage, after.viewCount > 0 === before.viewCount > 0 ? 'PASS' : 'FAIL');
    await emit('native-driver', 'PASS');
  } catch (e) {
    await emit(stage, 'FAIL');
    await invoke('player_unload').catch(() => {});
    if (server && before) await restore(server, FIXTURE, before).catch(() => {});
    await post('perf', JSON.stringify({ fixtureKey: FIXTURE, failedStage: stage, error: String(e?.message || e), tries, samples: [] })).catch(() => {});
    await emit('native-driver', 'FAIL');
  } finally { for (const unlisten of unlisteners) unlisten(); }
}
run();
