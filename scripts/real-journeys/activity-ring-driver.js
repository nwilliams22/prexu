/**
 * Rail activity ring keeps turning while a server task runs (BAD-722), in the
 * real Tauri webview against the QA server.
 *
 * Keeps a real server task running (the DeepMediaAnalysis butler task), then samples the ring with the
 * panel closed, opened by a real click, closed by a second real click,
 * opened again and closed with a real Escape, after the window is unmapped
 * and mapped again, and with animations off. Minimise/restore needs a window
 * manager, so it is checked on the GPU desktop session instead. Each sample is four crops of the
 * ring taken 230 ms apart straight from the X screen (no paint nudge), plus
 * the computed rotation and the Web Animation's play state and time.
 * Pixels are the verdict: a ring the compositor stopped painting still has a
 * moving computed rotation.
 */
import { getAuth, getServer } from '/src/services/storage/index.ts';
import { setEffectsLevel } from '/src/hooks/useVisualEffects.ts';
import { getServerHeaders, timedFetch } from '/src/services/plex-api.ts';
import { getActivities } from '/src/services/plex-activity.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const size = __EFFECTS_SIZE__;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 60000, label = '') {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(50); }
  throw new Error(`deadline ${label} path=${location.pathname}`);
}
async function emit(journey, status = 'PASS') {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function post(path, body) {
  const response = await fetch(`${endpoint}/${path}`, { method: 'POST', body });
  if (!response.ok) throw new Error(path);
  return response.text();
}
const shot = name => post('screenshot', `shell-${size}-${name}`);
const key = async k => { await post('input', JSON.stringify({ action: 'key', key: k, x: 0, y: 0 })); await sleep(250); };
const click = async el => {
  const r = el.getBoundingClientRect();
  await post('input', JSON.stringify({ action: 'click', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }));
  await sleep(400);
};
const rail = () => document.querySelector('nav.rail[aria-label="Main navigation"]');
const ring = () => document.querySelector('[data-testid="activity-spinner"]');
const button = () => ring()?.closest('button') || rail()?.querySelector('.rail-footer [aria-label*="activity" i], .rail-footer [aria-label*="stream" i]');
const panel = () => document.querySelector('[role="dialog"][aria-label="Server activity"]');
const fx = () => ['animations', 'blur', 'backdrops'].map(n => document.documentElement.getAttribute(`data-fx-${n}`) ?? 'on').join(',');
const report = { size, samples: {}, checks: {}, scans: 0 };
async function level(l) {
  setEffectsLevel(l);
  await until(() => fx() === (l === 'full' ? 'on,on,on' : 'off,off,off'), 5000, `fx-${l}`);
  await sleep(400);
}

/** Keep one long server task running for the whole run: the
 *  DeepMediaAnalysis butler task ("Butler tasks" activity), restarted if it
 *  ends, stopped with DELETE /butler at the end. Scans finish in seconds and
 *  would remount the ring between them. */
let keepBusy = true;
async function butler(server, method, path = '/butler/DeepMediaAnalysis') {
  const headers = await getServerHeaders(server.accessToken);
  return timedFetch(`${server.uri}${path}`, { method, headers }).catch(() => {});
}
async function busyLoop(server) {
  // A butler task left over from an interrupted run reports 100% forever.
  await butler(server, 'DELETE', '/butler');
  await sleep(3000);
  while (keepBusy) {
    const running = await getActivities(server.uri, server.accessToken).catch(() => []);
    if (!running.some(a => a.progress < 100)) { await butler(server, 'POST'); report.scans++; }
    await sleep(1000);
  }
  await butler(server, 'DELETE', '/butler');
}

/** Ring angle from computed style: the `rotate` property the spin animates
 *  (BAD-727), or a transform matrix for an older build. */
function angle(cs) {
  const r = /^(-?[\d.]+)deg$/.exec(cs.rotate || '');
  if (r) return Math.round(((Number(r[1]) % 360) + 360) % 360);
  const m = /matrix\(([^)]+)\)/.exec(cs.transform || '');
  if (!m) return null;
  const [a, b] = m[1].split(',').map(Number);
  return Math.round(((Math.atan2(b, a) * 180) / Math.PI + 360) % 360);
}

/** Four ring crops 230 ms apart, with style and animation state. */
async function sample(name, { pulse = false } = {}) {
  await until(() => ring(), 60000, `ring-${name}`);
  const frames = [];
  for (let i = 0; i < 4; i++) {
    const el = ring();
    if (!el) { frames.push({ present: false }); await sleep(230); continue; }
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const anim = el.getAnimations()[0];
    const crop = await post('ring', JSON.stringify({ name: `${name}-${i}`, x: Math.round(r.left) - 2, y: Math.round(r.top) - 2, w: Math.round(r.width) + 4, h: Math.round(r.height) + 4 }));
    frames.push({
      present: true,
      angle: angle(cs),
      opacity: Number(cs.opacity).toFixed(2),
      animationName: cs.animationName,
      playState: anim?.playState ?? 'none',
      currentTime: anim ? Math.round(Number(anim.currentTime)) : null,
      crop,
    });
    await sleep(230);
  }
  const crops = new Set(frames.map(f => f.crop).filter(Boolean));
  const result = { frames, distinctCrops: crops.size, fx: fx(), panelOpen: Boolean(panel()), visibility: document.visibilityState };
  result.turning = frames.every(f => f.present) && crops.size >= 3 && (pulse || new Set(frames.map(f => f.angle)).size >= 3);
  report.samples[name] = result;
  return result;
}
/**
 * 40 readings 50 ms apart: element and animation identity, clock and angle.
 * Steady means one ring element and one animation the whole time (no
 * remount restarting the spin), a rising clock, and the angle following it.
 */
const ids = new WeakMap(); let nextId = 1;
const idOf = o => o ? (ids.get(o) || (ids.set(o, nextId++), ids.get(o))) : 0;
async function probe(name, { pulse = false } = {}) {
  const rows = [];
  for (let i = 0; i < 40; i++) {
    const el = ring(); const anim = el?.getAnimations()[0];
    rows.push({ t: Math.round(performance.now()), el: idOf(el), anim: idOf(anim), time: anim ? Math.round(Number(anim.currentTime)) : null, angle: el ? angle(getComputedStyle(el)) : null, opacity: el ? Number(getComputedStyle(el).opacity).toFixed(2) : null, name: el ? getComputedStyle(el).animationName : null });
    await sleep(50);
  }
  const off = r => { const d = Math.abs(r.angle - ((r.time % 1000) * 0.36)) % 360; return Math.min(d, 360 - d); };
  const steady = rows.every(r => r.el && r.el === rows[0].el && r.anim === rows[0].anim)
    && rows.every((r, i) => i === 0 || r.time > rows[i - 1].time)
    // Animations off: the gentle pulse, no rotation.
    && (pulse
      ? rows.every(r => r.name === 'fx-pulse' && (r.angle === null || r.angle === 0)) && new Set(rows.map(r => r.opacity)).size >= 3
      : rows.every(r => r.name === 'spin' && r.angle !== null && off(r) <= 15));
  (report.probes ||= {})[name] = { steady, mounts: new Set(rows.map(r => r.el)).size, rows: rows.map(r => `${r.t} el${r.el} a${r.anim} ${r.time}ms ${r.angle}deg ${r.opacity} ${r.name}`) };
  report.ringStyle ||= ring()?.getAttribute('style');
  report.ringClass ||= ring()?.getAttribute('class');
  return steady;
}
async function scenario(journey, name, opts) {
  // The QA library is small, so the server task really ends and restarts
  // every ~10 s, which legitimately remounts the ring. Up to four 2 s
  // windows; the old fault (a remount every ~150 ms) fails all of them.
  let steady = false;
  for (let i = 0; i < 4 && !steady; i++) {
    await until(() => ring(), 30000, `ring-${name}`);
    steady = await probe(i ? `${name}-retry${i}` : name, opts);
  }
  let s = await sample(name, opts);
  // Same for the crops: retry a window the task restart cut through.
  for (let i = 1; i < 4 && !s.frames.every(f => f.present); i++) {
    await until(() => ring(), 30000, `ring-${name}`);
    s = await sample(`${name}-retry${i}`, opts);
  }
  report.checks[journey] = { steady, turning: s.turning };
  await emit(journey, steady && s.turning ? 'PASS' : 'FAIL');
}

async function run() {
  let stage = 'native-login';
  try {
    await post('resize', '');
    if (!(await getAuth())?.authToken) {
      const { clickSignIn } = await import('/scripts/real-journeys/driver-ui.js');
      await clickSignIn();
    }
    await until(async () => Boolean((await getAuth())?.authToken));
    await until(async () => {
      const server = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'));
      if (server) server.click();
      return (await getServer())?.name === 'Prexu QA Test Server';
    });
    await emit(stage);
    await post('resize', '');
    await level('full');
    await until(() => rail() && rail().querySelector('[data-section-key]'), 60000, 'rail-sections');
    await sleep(4000);

    stage = 'activity-ring-closed';
    const server = await getServer();
    const busy = busyLoop(server);
    await until(() => ring(), 60000, 'ring-appears');
    await sleep(1500);
    await scenario(stage, 'closed');
    await shot('activity-ring-closed');

    // Pointer resting on the Activity button, panel closed: the hover
    // transition repaints the rail item (BAD-727 owner report).
    stage = 'activity-ring-hover';
    { const r = button().getBoundingClientRect(); await post('input', JSON.stringify({ action: 'move', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) })); }
    await sleep(600);
    await scenario(stage, 'hover');

    stage = 'activity-ring-open';
    await click(button());
    await until(() => panel(), 5000, 'panel-open');
    report.panelText = panel().textContent.slice(0, 200);
    await sleep(600);
    await scenario(stage, 'open');
    await shot('activity-ring-open');

    stage = 'activity-ring-reclosed';
    await click(button());
    await until(() => !panel(), 5000, 'panel-closed');
    await sleep(600);
    await scenario(stage, 'reclosed');

    stage = 'activity-ring-escape';
    await click(button());
    await until(() => panel(), 5000, 'panel-open-2');
    await sleep(600);
    await sample('open-again');
    await key('Escape');
    await until(() => !panel(), 5000, 'panel-escape');
    await sleep(600);
    await scenario(stage, 'after-escape');

    // The window unmapped and mapped again, as the pop-out tile-break does
    // (an X unmap/map on the private display; no window manager here).
    stage = 'activity-ring-hide-show';
    await click(button());
    await until(() => panel(), 5000, 'panel-open-3');
    await post('unmap', '');
    await sleep(2000);
    await post('map', '');
    await sleep(1500);
    await post('resize', '');
    await sleep(800);
    await sample('hide-show-open');
    await click(button());
    await until(() => !panel(), 5000, 'panel-closed-3');
    await sleep(600);
    await scenario(stage, 'hide-show-closed');

    stage = 'activity-ring-reduced';
    await level('reduced');
    await click(button());
    await until(() => panel(), 5000, 'panel-open-4');
    await sleep(600);
    await scenario(stage, 'reduced-open', { pulse: true });
    await key('Escape');
    await level('full');

    stage = 'activity-ring-ends';
    keepBusy = false;
    await busy;
    await until(() => !ring(), 180000, 'ring-gone');
    report.endedClean = true;
    await emit(stage);

    await post('effects', JSON.stringify(report));
    await emit('native-driver');
  } catch (error) {
    keepBusy = false;
    report.failure = { stage, message: String(error?.message || error) };
    await post('effects', JSON.stringify(report)).catch(() => {});
    await emit(stage, 'FAIL').catch(() => {});
    await emit('native-driver', 'FAIL');
  }
}
void run();
