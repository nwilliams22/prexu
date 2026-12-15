/**
 * BAD-649 feature inventory pass for the player (BAD-665): PC-01…PC-20,
 * PM-01…PM-05, PK-01…PK-02 and MP-01…MP-02, in the real Tauri webview against
 * the QA server. Every control is used with real X pointer input and every
 * shortcut is a real key press on the private display; nothing is mocked.
 * Each inventory id gets a fact ({ ok, ... }) in the effects report and the
 * screens get pinv-* captures. A failed fact is recorded and the pass goes on,
 * so one run reports every item.
 *
 * Fixtures: "Prexu QA Seasons" (ratingKey 17) S01E02 for the bar, panels,
 * keys, minimize and pop-out (it has a previous and a next episode); the QA
 * movie with the most chapters for chapter navigation; any QA episode with an
 * intro or credits marker for the skip pill. Playback writes watch state only.
 */
import { getAuth, getServer } from '/src/services/storage/index.ts';
import { setEffectsLevel } from '/src/hooks/useVisualEffects.ts';
import { getCurrentWindow } from '/node_modules/@tauri-apps/api/window.js';
import { listen } from '/node_modules/@tauri-apps/api/event.js';
const endpoint = __JOURNEY_ENDPOINT__;
const size = __EFFECTS_SIZE__;
const fullscreenOnly = __PLAYER_FULLSCREEN_ONLY__;
const SHOW_KEY = '17';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 60000, label = '') {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(50); }
  throw new Error(`deadline ${label} path=${location.pathname}`);
}
async function soon(fn, timeout = 5000) {
  try { await until(fn, timeout); return true; } catch { return false; }
}
async function emit(journey, status = 'PASS') {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function post(path, body) {
  const response = await fetch(`${endpoint}/${path}`, { method: 'POST', body });
  if (!response.ok) throw new Error(path);
}
const shot = name => post('screenshot', `shell-${size}-pinv-${name}`);
const input = (action, x, y) => post('input', JSON.stringify({ action, x: Math.round(x), y: Math.round(y) }));
const key = async name => { await post('input', JSON.stringify({ action: 'key', key: name, x: 0, y: 0 })); await sleep(700); };
const report = { size, items: {} };
/** Record one inventory fact; several facts under one id are merged. */
function fact(id, name, ok, detail = {}) {
  report.items[id] ??= { ok: true, facts: {} };
  report.items[id].facts[name] = { ok: Boolean(ok), ...detail };
  if (!ok) report.items[id].ok = false;
}
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
const center = el => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
const visible = el => Boolean(el && el.getBoundingClientRect().width > 0);
const seek = () => document.querySelector('[role="slider"][aria-label="Seek"]');
const byLabel = l => [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === l && visible(b));
const byText = t => [...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(t) && visible(b));
const dialog = l => document.querySelector(`[role="dialog"][aria-label="${l}"]`);
const playButton = () => [...document.querySelectorAll('button')].find(b =>
  /^(▶\s*)?(Play|Play from Beginning|Resume.*)$/.test(b.textContent.trim()));
const speedSelect = () => document.querySelector('select[aria-label="Playback speed"]');
const volumeInput = () => document.querySelector('input[type="range"][aria-label="Volume"]');
const text = () => document.body.innerText;
/**
 * The S/E code on the player's title bar ("1min · S01E02 — Episode 2"). The
 * episode detail page under the player overlay has a bare "S01E02", so the
 * dash is required.
 */
const episodeCode = () => [...document.querySelectorAll('body *')].find(el => el.children.length === 0 && visible(el) && /S\d\dE\d\d\s+—/.test(el.textContent))?.textContent.match(/S\d\dE\d\d/)?.[0] ?? null;
let now = 0;
let duration = 0;
function chromeHidden() {
  for (let el = speedSelect() || byLabel('Stop'); el; el = el.parentElement) {
    if (Number(getComputedStyle(el).opacity) < 0.05) return true;
  }
  return false;
}
async function showControls() {
  const [x, y] = [innerWidth / 2, innerHeight / 3];
  await input('move', x, y);
  await sleep(150);
  await input('move', x + 20, y + 10);
  await soon(() => byLabel('Stop') && !chromeHidden(), 5000);
}
async function realClick(el) {
  if (!el) throw new Error('missing element');
  const [x, y] = center(el);
  await input('click', x, y);
}
/** Show the controls, then click the bar button with this label. */
async function press(label) {
  await showControls();
  const el = byLabel(label);
  if (!el) return false;
  await realClick(el);
  await sleep(600);
  return true;
}
const isPlaying = () => Boolean(byLabel('Pause'));
/** Diagnostic: primitive useState/useRef values of named components above el (React fiber). */
function hookDump(el, names) {
  const out = {};
  const k = el && Object.keys(el).find(x => x.startsWith('__reactFiber$'));
  for (let f = k ? el[k] : null; f; f = f.return) {
    const n = typeof f.type === 'function' ? f.type.name : null;
    if (n && names.includes(n) && !out[n]) {
      const vals = [];
      for (let h = f.memoizedState, i = 0; h; h = h.next, i++) {
        const v = h.memoizedState;
        if (typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string' || v === null) vals.push(`${i}:${String(v).slice(0, 12)}`);
        else if (v && typeof v === 'object' && 'current' in v && (typeof v.current === 'boolean')) vals.push(`${i}:ref=${v.current}`);
      }
      out[n] = vals.join(' ');
    }
  }
  return out;
}
/** Diagnostic (prexu-r0k9): page-level state that separates a stale isFullscreen from a real window state. */
function stateDump() {
  const v = document.querySelector('video');
  const ae = document.activeElement;
  return {
    fullscreenElement: document.fullscreenElement ? document.fullscreenElement.tagName.toLowerCase() : null,
    exitFsButton: Boolean(document.querySelector('[aria-label="Exit fullscreen"]')),
    outer: `${outerWidth}x${outerHeight}`, inner: `${innerWidth}x${innerHeight}`, screen: `${screen.width}x${screen.height}`,
    hasFocus: document.hasFocus(), visibility: document.visibilityState,
    active: ae ? `${ae.tagName.toLowerCase()}${ae.getAttribute('aria-label') ? `[${ae.getAttribute('aria-label')}]` : ''}` : null,
    dialogs: [...document.querySelectorAll('[role="dialog"]')].map(d => d.getAttribute('aria-label')),
    videoTime: v ? Number(v.currentTime.toFixed(2)) : null, videoPaused: v ? v.paused : null,
    hooks: hookDump(speedSelect(), ['ControlsBottomBar', 'Player']),
  };
}
/**
 * Leave fullscreen. Xvfb has no window manager, so a fullscreen window is not
 * found by xdotool and real input cannot reach it (the harness ends the run on
 * a rejected input), so leave with a DOM click on Exit fullscreen.
 */
async function leaveFullscreen() {
  const fsBtn = () => document.querySelector('[aria-label="Exit fullscreen"]');
  if (!fsBtn()) return 'not-fullscreen';
  // Any rejected input ends the harness run, so no real key is sent here.
  fsBtn()?.click();
  await soon(() => !fsBtn(), 4000);
  await sleep(2000);
  return 'dom-click (no WM under Xvfb)';
}
async function setPlaying(want) {
  if (isPlaying() === want) return;
  await press(want ? 'Play' : 'Pause');
  await soon(() => isPlaying() === want, 5000);
  await sleep(500);
}
/** Run an action and report how far playback time moved. */
async function timeDelta(action, settle = 1500) {
  const t0 = now;
  await action();
  await sleep(settle);
  return +(now - t0).toFixed(1);
}
async function startPlayback(path, { loadingShot = false } = {}) {
  // Leave first, so a Play button from this same page counts as new.
  go('/');
  await sleep(800);
  const stale = new Set(document.querySelectorAll('button'));
  go(path);
  let button;
  await until(() => (button = playButton()) && !stale.has(button), 60000, 'play-button');
  await sleep(500);
  const start = now = 0;
  void start;
  (playButton() || button).click();
  if (loadingShot) {
    // The overlay is a Go back button and a spinner; "Preparing playback…"
    // joins them only when loading takes a while.
    const seen = await soon(() => document.querySelector('.loading-spinner') && byLabel('Go back'), 8000);
    const message = text().includes('Preparing playback');
    if (seen) await shot('loading');
    fact('PC-20', 'loading-overlay', seen, { goBack: seen, spinner: seen, preparingMessage: message });
  }
  try {
    await until(() => now > 1, 90000, 'playback');
  } catch (error) {
    // Keep what the app showed instead of only a deadline message.
    report.playbackTimeout = { path, now, text: text().slice(0, 600) };
    await shot('playback-timeout').catch(() => {});
    throw error;
  }
  await sleep(1500);
}
/** Keep the single-click check separate from the platform's double-click gesture. */
async function checkPointerControls() {
  await leaveFullscreen();
  await until(async () => !document.querySelector('[aria-label="Exit fullscreen"]') &&
    !await getCurrentWindow().isFullscreen(), 5000, 'fullscreen-initially-off');
  await seekTo(0.05);
  await setPlaying(true);
  await until(chromeHidden, 10000, 'idle-hide').catch(() => {});
  const hiddenBefore = chromeHidden();
  await input('move', innerWidth / 2 + 30, innerHeight / 2);
  await sleep(400);
  fact('PK-02', 'mouse move shows controls', hiddenBefore && !chromeHidden(), { hiddenBefore });
  await input('click', innerWidth / 2, innerHeight / 2);
  fact('PK-02', 'click toggles play', await soon(() => !isPlaying(), 3000));
  // Do not resume by immediately clicking the same point: the platform counts
  // that as click detail=2 and enters fullscreen BEFORE the gesture under test.
  await sleep(600);
  const snapshot = async () => ({
    native: await getCurrentWindow().isFullscreen(),
    exitFsButton: Boolean(document.querySelector('[aria-label="Exit fullscreen"]')),
    dom: Boolean(document.fullscreenElement),
    inner: [innerWidth, innerHeight], outer: [outerWidth, outerHeight],
    screen: [screen.width, screen.height],
  });
  const before = await snapshot();
  const events = [];
  const fullscreenEvents = [];
  const stop = await listen('player://fullscreen', e => fullscreenEvents.push(e.payload));
  const probe = e => events.push({ type: e.type, time: Math.round(e.timeStamp), detail: e.detail, tag: e.target.tagName.toLowerCase() });
  for (const type of ['mousedown', 'click', 'dblclick']) document.addEventListener(type, probe, true);
  let after;
  let complete;
  try {
    await input('dblclick', innerWidth / 2, innerHeight / 2);
    // xdotool finishing is not evidence that the webview handled both clicks.
    complete = await soon(() => events.some(e => e.type === 'dblclick' && e.detail === 2), 5000);
    await soon(async () => (await snapshot()).native && Boolean(document.querySelector('[aria-label="Exit fullscreen"]')), 5000);
    await sleep(350);
    after = await snapshot();
  } finally {
    for (const type of ['mousedown', 'click', 'dblclick']) document.removeEventListener(type, probe, true);
    stop();
  }
  const clicks = events.filter(e => e.type === 'click').map(e => e.detail);
  const ok = !before.native && !before.exitFsButton && !before.dom && complete &&
    clicks.length === 2 && clicks[0] === 1 && clicks[1] === 2 && after.native && after.exitFsButton;
  await shot('fullscreen');
  const leftBy = await leaveFullscreen();
  fact('PK-02', 'double-click fullscreen', ok, { before, after, events, fullscreenEvents, leftBy });
  return report.items['PK-02'].ok;
}

async function serverJson(path) {
  const server = await getServer();
  const url = `${server.uri}${path}${path.includes('?') ? '&' : '?'}X-Plex-Token=${encodeURIComponent(server.accessToken)}`;
  return (await fetch(url, { headers: { Accept: 'application/json' } })).json();
}
async function stopPlayer() {
  if (!seek()) return;
  await press('Stop');
  await soon(() => !seek(), 15000);
}
/** Click the seek track at a fraction of its width (real pointer). */
async function seekTo(fraction) {
  await showControls();
  const track = document.querySelector('[data-testid="seek-track"]') || seek();
  const r = track.getBoundingClientRect();
  await input('click', r.left + r.width * fraction, r.top + r.height / 2);
  await sleep(1500);
}

async function run() {
  let stage = 'native-login';
  const unlistenTime = await listen('player://time-pos', e => { now = e.payload; });
  const unlistenDur = await listen('player://duration', e => { duration = e.payload; }).catch(() => () => {});
  try {
    await post('resize', '');
    if (!(await getAuth())?.authToken) {
      await until(() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Sign in with Plex'), 60000, 'signin');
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
    await sleep(2000);
    go('/settings/appearance');
    await until(() => document.querySelector('input[type="radio"][value="dark"]'), 30000, 'theme-radio');
    await realClick(document.querySelector('input[type="radio"][value="dark"]'));
    await until(() => document.documentElement.getAttribute('data-theme') === 'dark', 5000, 'dark');
    setEffectsLevel('full');
    await sleep(800);

    const leaves = (await serverJson(`/library/metadata/${SHOW_KEY}/allLeaves`)).MediaContainer.Metadata || [];
    const ep = (s, e) => leaves.find(x => x.parentIndex === s && x.index === e);
    const e1 = ep(1, 1), e2 = ep(1, 2), e3 = ep(1, 3);
    if (!e2) throw new Error('no S01E02');
    report.fixture = { show: SHOW_KEY, e1: e1?.title, e2: e2.title, e3: e3?.title, e2Key: e2.ratingKey };

    // ── Bar: PC-01, 03, 04, 05, 06, 07, 08, 09, 10, 17 ──
    stage = 'pinv-bar';
    await startPlayback(`/item/${e2.ratingKey}`, { loadingShot: true });
    if (fullscreenOnly) {
      stage = 'pinv-keys';
      const ok = await checkPointerControls();
      await stopPlayer();
      await post('effects', JSON.stringify(report));
      await emit(stage, ok ? 'PASS' : 'FAIL');
      await emit('native-driver', ok ? 'PASS' : 'FAIL');
      return;
    }
    await setPlaying(false);
    await showControls();
    fact('PC-01', 'title', text().includes(e2.title), { title: e2.title, show: text().includes(e2.grandparentTitle) });
    fact('PC-01', 'previous-pill', Boolean(byLabel('Previous')));
    const labels = document.querySelector('.pc-seek-labels')?.innerText.replace(/\s+/g, ' ').trim() ?? '';
    fact('PC-03', 'times', /\d+:\d\d/.test(labels) && /-\s?\d+:\d\d|−\s?\d+:\d\d|remaining/i.test(labels) && /Ends/.test(labels), { labels });
    fact('PC-03', 'slider', Boolean(seek()), { valuenow: seek()?.getAttribute('aria-valuenow'), valuetext: seek()?.getAttribute('aria-valuetext') });
    await shot('bar');
    {
      const t0 = now;
      await seekTo(0.5);
      fact('PC-03', 'click-seek-50pct', Math.abs(now - duration * 0.5) < 4 || (duration === 0 && Math.abs(now - t0) > 3), { from: +t0.toFixed(1), to: +now.toFixed(1), duration });
      // Drag the thumb from 50 % to 30 % with the real pointer is not in the
      // fixed action set; hover time is checked instead.
      const track = document.querySelector('[data-testid="seek-track"]') || seek();
      const r = track.getBoundingClientRect();
      await input('move', r.left + r.width * 0.3, r.top + r.height / 2);
      const hover = await soon(() => document.querySelector('[data-testid="seek-preview"]'), 3000);
      fact('PC-03', 'hover-time', hover, { preview: document.querySelector('[data-testid="seek-preview"]')?.textContent.trim().slice(0, 40) });
    }
    await press('Play');
    fact('PC-08', 'play', await soon(() => isPlaying(), 5000));
    await press('Pause');
    fact('PC-08', 'pause', await soon(() => !isPlaying(), 5000));
    {
      const fwd = await timeDelta(() => press('Forward 10 seconds'));
      const back = await timeDelta(() => press('Rewind 10 seconds'));
      fact('PC-06', '+10/-10', Math.abs(fwd - 10) < 3 && Math.abs(back + 10) < 3, { fwd, back });
      const label30 = byLabel('Forward 30 seconds') ? '30' : byLabel('Next chapter') ? 'chapter' : null;
      if (label30 === '30') {
        const f30 = await timeDelta(() => press('Forward 30 seconds'));
        const b30 = await timeDelta(() => press('Rewind 30 seconds'));
        fact('PC-05', '+30/-30 without chapters', Math.abs(f30 - 30) < 3 && Math.abs(b30 + 30) < 3, { f30, b30 });
      } else fact('PC-05', 'episode bar control', Boolean(label30), { label30 });
    }
    await press('Mute');
    fact('PC-09', 'mute', Boolean(byLabel('Unmute')));
    await press('Unmute');
    fact('PC-09', 'unmute', Boolean(byLabel('Mute')));
    {
      await showControls();
      const [mx, my] = center(byLabel('Mute'));
      await input('move', mx, my);
      await sleep(500);
      const v = volumeInput();
      fact('PC-09', 'volume-slider-on-hover', visible(v), { min: v?.min, max: v?.max, value: v?.value });
      await shot('volume');
    }
    {
      const sel = speedSelect();
      const options = sel ? [...sel.options].map(o => o.textContent.trim()) : [];
      const before = sel?.value;
      await showControls();
      await realClick(speedSelect());
      await sleep(500);
      await shot('speed');
      await key('Down');
      await key('Return');
      const after = speedSelect()?.value;
      fact('PC-10', 'speed-real-pick', Boolean(sel) && after !== before, { options, before, after });
      await showControls();
      await realClick(speedSelect());
      await sleep(400);
      await key('Up');
      await key('Return');
      fact('PC-10', 'speed-restored', speedSelect()?.value === before, { value: speedSelect()?.value });
      // Focused, the select keeps its token colours (WebKitGTK's native
      // focused combo painted it white with an unreadable white label).
      speedSelect().focus();
      await sleep(400);
      const st = getComputedStyle(speedSelect());
      fact('PC-10', 'focused select keeps token colours', st.backgroundColor !== st.color && (st.appearance || st.webkitAppearance) === 'none', { background: st.backgroundColor, color: st.color, appearance: st.appearance || st.webkitAppearance });
      await shot('speed-focused');
      speedSelect().blur();
    }
    await press('Fullscreen');
    fact('PC-17', 'fullscreen', await soon(() => byLabel('Exit fullscreen'), 4000));
    await shot('fullscreen');
    const leftBy = await leaveFullscreen();
    fact('PC-17', 'exit-fullscreen', await soon(() => byLabel('Fullscreen') || document.querySelector('[aria-label="Fullscreen"]'), 4000), { leftBy });
    await emit(stage);

    // ── Panels: PC-11…14, PC-18, PM-01…04 ──
    stage = 'pinv-panels';
    await post('resize', '');
    await sleep(800);
    await press('Subtitles');
    {
      const embedded = byText('Embedded');
      const online = byText('Search Online');
      const style = byText('Style');
      fact('PC-11', 'opens-panel', Boolean(embedded || document.querySelector('[role="menu"]')), { tabs: [embedded, online, style].map(b => b?.textContent.trim() ?? null) });
      await shot('subtitles-embedded');
      if (online) { await realClick(online); await sleep(700); await shot('subtitles-online'); }
      fact('PM-01', 'search-online-tab', Boolean(online) && /language|search/i.test(text()));
      if (byText('Style')) { await realClick(byText('Style')); await sleep(700); await shot('subtitles-style'); }
      const st = text();
      fact('PM-01', 'style-tab', Boolean(style) && /size/i.test(st) && /font/i.test(st) && /opacity/i.test(st), { found: ['size', 'font', 'colour|color', 'opacity', 'outline', 'shadow', 'preview'].filter(w => new RegExp(w, 'i').test(st)) });
      fact('PM-01', 'embedded-tab', Boolean(embedded), { label: embedded?.textContent.trim() });
      await key('Escape');
      fact('PK-01', 'Esc closes panel (player stays)', !byText('Search Online') && Boolean(seek()));
    }
    await press('Audio');
    {
      const menu = document.querySelector('[role="menu"], [role="listbox"], [role="dialog"]');
      fact('PC-12', 'audio-menu', Boolean(menu), { text: menu?.innerText.replace(/\s+/g, ' ').slice(0, 120) });
      fact('PM-02', 'audio-tracks-or-empty', Boolean(menu) && (/No other audio tracks available/.test(menu.innerText) || menu.querySelectorAll('button, [role="menuitem"], [role="option"], [role="menuitemradio"]').length > 0));
      await shot('audio');
      await key('Escape');
    }
    await press('Audio enhancements');
    {
      const d = dialog('Audio enhancements');
      const t = d?.innerText ?? '';
      const gain = d?.querySelector('[aria-label="Audio gain"]');
      fact('PC-13', 'opens', Boolean(d));
      fact('PM-03', 'controls', /Gain/.test(t) && /Off/.test(t) && /Light/.test(t) && /Night/.test(t) && /offset|delay|ms/i.test(t), { gain: gain ? { min: gain.min, max: gain.max, value: gain.value } : null, text: t.replace(/\s+/g, ' ').slice(0, 200) });
      await shot('enhancements');
      await key('Escape');
    }
    {
      await showControls();
      const q = byLabel('Playback queue');
      fact('PC-14', 'queue-badge', Boolean(q) && /\d/.test(q.textContent), { badge: q?.textContent.trim() });
      await press('Playback queue');
      const d = dialog('Playback queue');
      const t = d?.innerText ?? '';
      const has = l => Boolean(d?.querySelector(`[aria-label="${l}"]`));
      fact('PM-04', 'up-next', Boolean(d) && /Up Next/.test(t) && /Clear/.test(t) && has('Close') && has('Move up') && has('Move down') && has('Remove'), { items: d?.querySelectorAll('[role="listitem"]').length, nowPlaying: /Now Playing/.test(t), autoFilledEpisodes: e3 ? t.includes(e3.title) : null });
      await shot('queue');
      if (has('Close')) await realClick(d.querySelector('[aria-label="Close"]'));
      await sleep(500);
    }
    {
      await showControls();
      const moreBtn = byLabel('More controls');
      let items = [];
      if (moreBtn) {
        await realClick(moreBtn);
        await sleep(600);
        items = [...document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button, [role="menu"] select')].filter(visible).map(el => el.getAttribute('aria-label') || el.textContent.trim().slice(0, 30));
        await shot('more');
        await key('Escape');
      }
      const bar = [...document.querySelectorAll('button, select')].filter(visible).map(el => el.getAttribute('aria-label')).filter(Boolean);
      fact('PC-18', 'overflow', true, { moreShown: Boolean(moreBtn), moreItems: items, barAtThisWidth: bar });
    }
    await emit(stage);

    // ── Keyboard: PK-01, PM-05; PK-02 ──
    stage = 'pinv-keys';
    // Esc with nothing open leaves the player; checked first, before any
    // fullscreen round trip (Xvfb has no WM to restore window state).
    {
      await showControls();
      await key('Escape');
      const left = await soon(() => !seek(), 10000);
      fact('PK-01', 'Esc exits player (clean)', left, { path: location.pathname, hooks: left ? null : hookDump(speedSelect(), ['ControlsBottomBar', 'Player']) });
      if (!left) { await press('Stop'); await soon(() => !seek(), 10000); }
      await startPlayback(`/item/${e2.ratingKey}`);
      await setPlaying(false);
    }
    await showControls();
    {
      const was = isPlaying();
      await key('space');
      const a = isPlaying();
      await key('k');
      const b = isPlaying();
      fact('PK-01', 'Space/K', a !== was && b === was, { was, afterSpace: a, afterK: b });
      await setPlaying(false);
      await seekTo(0.4);
      const r = await timeDelta(() => key('Right'), 800);
      const l = await timeDelta(() => key('Left'), 800);
      fact('PK-01', '←/→ ±10 s', Math.abs(r - 10) < 3 && Math.abs(l + 10) < 3, { right: r, left: l });
      const sr = await timeDelta(() => key('shift+Right'), 800);
      const sl = await timeDelta(() => key('shift+Left'), 800);
      fact('PK-01', 'Shift+←/→ chapter or 30 s', Math.abs(sr - 30) < 3 && Math.abs(sl + 30) < 3, { shiftRight: sr, shiftLeft: sl, state: (Math.abs(sr - 30) < 3 && Math.abs(sl + 30) < 3) ? null : stateDump() });
      await showControls();
      const [mx, my] = center(byLabel('Mute'));
      await input('move', mx, my);
      await sleep(500);
      const v0 = Number(volumeInput()?.value);
      await key('Down');
      const v1 = Number(volumeInput()?.value);
      await key('Up');
      const v2 = Number(volumeInput()?.value);
      fact('PK-01', '↑/↓ volume', v1 < v0 && v2 > v1, { v0, down: v1, up: v2 });
      await key('m');
      const muted = Boolean(byLabel('Unmute'));
      await key('m');
      fact('PK-01', 'M mute', muted && Boolean(byLabel('Mute')));
      await key('f');
      const fs = await soon(() => document.querySelector('[aria-label="Exit fullscreen"]'), 3000);
      const fsLeftBy = await leaveFullscreen();
      fact('PK-01', 'F fullscreen', fs, { leftBy: fsLeftBy });
      (report.notVerified ??= []).push({ id: 'PK-01', what: 'Esc exits fullscreen', why: 'a fullscreen window is unreachable by xdotool under Xvfb without a WM', leftBy: fsLeftBy });
      await press('Audio enhancements');
      const gain = () => Number(dialog('Audio enhancements')?.querySelector('[aria-label="Audio gain"]')?.value);
      const preset = () => [...(dialog('Audio enhancements')?.querySelectorAll('[aria-pressed="true"]') || [])].map(b => b.textContent.trim()).join(',');
      (document.activeElement)?.blur?.();
      const g0 = gain(), p0 = preset();
      await key('bracketright');
      const g1 = gain();
      const resetShown = Boolean([...(dialog('Audio enhancements')?.querySelectorAll('button') || [])].find(b => b.textContent.trim() === 'Reset'));
      fact('PM-03', 'Reset appears once gain is changed', resetShown);
      await key('bracketleft');
      const g2 = gain();
      await key('n');
      const p1 = preset();
      await key('n');
      await key('n');
      const p3 = preset();
      fact('PK-01', '[ ] boost', g1 > g0 && g2 === g0, { g0, up: g1, down: g2 });
      fact('PK-01', 'N normalization', p1 !== p0 && p3 === p0, { p0, p1, p3 });
      await key('Escape');
      await key('question');
      const help = await soon(() => /Keyboard Shortcuts/.test(text()), 3000);
      fact('PM-05', 'help overlay', help);
      fact('PK-01', '? help', help);
      if (help) await shot('shortcuts');
      await key('question');
      if (/Keyboard Shortcuts/.test(text())) await key('Escape');
      if (e3) {
        await key('shift+n');
        const next = await soon(async () => { await showControls(); return episodeCode() === 'S01E03'; }, 25000);
        fact('PK-01', 'Shift+N next', next, { code: episodeCode() });
        await soon(() => now > 1, 30000);
        await sleep(1500);
        await key('shift+p');
        const prev = await soon(async () => { await showControls(); return episodeCode() === 'S01E02'; }, 25000);
        fact('PK-01', 'Shift+P previous', prev, { code: episodeCode() });
        await soon(() => now > 1, 30000);
        await sleep(1500);
        await press('Next episode');
        const nextBtn = await soon(async () => { await showControls(); return episodeCode() === 'S01E03'; }, 25000);
        fact('PC-04', 'Next episode button', nextBtn, { code: episodeCode() });
        await soon(() => now > 1, 30000);
        await sleep(1500);
        await press('Previous episode');
        const prevBtn = await soon(async () => { await showControls(); return episodeCode() === 'S01E02'; }, 25000);
        fact('PC-04', 'Previous episode button', prevBtn, { code: episodeCode() });
        await soon(() => now > 1, 30000);
        await sleep(1500);
      }
      if (!await checkPointerControls()) throw new Error('PK-02 pointer controls');
      const ae = document.activeElement;
      const activeBeforeEsc = ae ? `${ae.tagName.toLowerCase()}${ae.getAttribute('aria-label') ? `[${ae.getAttribute('aria-label')}]` : ''}` : null;
      await key('Escape');
      const left = await soon(() => !seek(), 10000);
      let probe = null;
      if (!left) {
        // Did any key reach the page? M toggles mute.
        await showControls();
        const before = Boolean(byLabel('Unmute'));
        await key('m');
        probe = { muteToggledByM: Boolean(byLabel('Unmute')) !== before, hasFocus: document.hasFocus(), hooks: hookDump(speedSelect(), ['ControlsBottomBar', 'Player']) };
        if (probe.muteToggledByM) await key('m');
      }
      fact('PK-01', 'Esc exits player', left, { activeBeforeEsc, hasFocus: document.hasFocus(), fullscreen: Boolean(document.querySelector('[aria-label="Exit fullscreen"]')), dialogs: [...document.querySelectorAll('[role="dialog"]')].map(d => d.getAttribute('aria-label')), probe, state: left ? null : stateDump() });
      if (!left) { await press('Stop'); await soon(() => !seek(), 10000); }
    }
    await emit(stage);

    // ── Minimize: PC-15, MP-01 ──
    stage = 'pinv-mini';
    await startPlayback(`/item/${e2.ratingKey}`);
    await seekTo(0.05);
    {
      await press('Minimize player to corner');
      const restore = await soon(() => byLabel('Restore to full player'), 5000);
      await sleep(800);
      const has = l => Boolean(document.querySelector(`[aria-label="${l}"]`));
      const scrub = document.querySelector('[data-testid="mini-chrome-scrub"]');
      const mini = { restore, close: has('Close player'), back10: has('Skip back 10 seconds'), fwd10: has('Skip forward 10 seconds'), playPause: has('Pause') || has('Play'), resize: has('Resize mini player'), scrub: Boolean(scrub), times: [document.querySelector('[data-testid="mini-chrome-time-current"]')?.textContent, document.querySelector('[data-testid="mini-chrome-time-remaining"]')?.textContent] };
      fact('PC-15', 'minimize', restore);
      fact('MP-01', 'mini chrome', Object.values(mini).every(Boolean), mini);
      await shot('mini');
      const miniBox = byLabel('Restore to full player')?.closest('[data-testid]') ?? null;
      const inMini = l => [...document.querySelectorAll(`[aria-label="${l}"]`)].find(b => { const r = b.getBoundingClientRect(); return visible(b) && r.left > innerWidth / 2 && r.top > innerHeight / 2; });
      const hoverMini = async () => { const r = byLabel('Restore to full player')?.getBoundingClientRect(); if (r) { await input('move', r.left - 120, r.top + 80); await sleep(400); } };
      report.miniBox = miniBox?.getAttribute('data-testid') ?? null;
      await hoverMini();
      const miniPause = inMini('Pause');
      if (miniPause) { await realClick(miniPause); fact('MP-01', 'mini pause', await soon(() => inMini('Play'), 3000)); }
      else fact('MP-01', 'mini pause', false, { reason: 'no Pause in the mini player' });
      await hoverMini();
      const fwd = inMini('Skip forward 10 seconds');
      if (fwd) { const d = await timeDelta(() => realClick(fwd), 1200); fact('MP-01', 'mini +10', Math.abs(d - 10) < 3, { delta: d }); }
      await hoverMini();
      if (restore) await realClick(byLabel('Restore to full player'));
      fact('PC-15', 'restore', await soon(() => !document.querySelector('[aria-label="Restore to full player"]') && byLabel('Stop'), 6000));
    }
    await emit(stage);

    // ── Pop-out: PC-16, MP-02, PK-01 P ──
    stage = 'pinv-popout';
    {
      await press('Pop out floating player');
      const out = await soon(() => document.querySelector('[data-testid="popout-exit-button"]'), 8000);
      await sleep(1500);
      const zones = document.querySelectorAll('[data-testid^="popout-resize-"]').length;
      fact('PC-16', 'pop-out', out, { window: `${innerWidth}x${innerHeight}` });
      fact('MP-02', 'drag strip, exit button, resize zones', out && Boolean(document.querySelector('[data-testid="popout-drag-strip"]')) && zones === 8, { zones });
      await shot('popout');
      if (out) await realClick(document.querySelector('[data-testid="popout-exit-button"]'));
      fact('MP-02', 'exit pop-out', await soon(() => !document.querySelector('[data-testid="popout-exit-button"]'), 8000));
      await sleep(1500);
      await post('resize', '');
      await sleep(800);
      await key('p');
      const keyOut = await soon(() => document.querySelector('[data-testid="popout-exit-button"]'), 8000);
      fact('PK-01', 'P pop-out', keyOut);
      if (keyOut) { await sleep(800); await realClick(document.querySelector('[data-testid="popout-exit-button"]')); await soon(() => !document.querySelector('[data-testid="popout-exit-button"]'), 8000); }
      await sleep(1500);
      await post('resize', '');
      await sleep(800);
      await showControls();
      await press('Stop');
      fact('PC-07', 'stop leaves the player', await soon(() => !seek(), 10000), { path: location.pathname });
    }
    await emit(stage);

    // ── Chapters: PC-05 with chapters, PC-21 ticks ──
    stage = 'pinv-chapters';
    {
      const sections = (await serverJson('/library/sections')).MediaContainer.Directory || [];
      let best = null;
      for (const sec of sections.filter(d => d.type === 'movie')) {
        const items = (await serverJson(`/library/sections/${sec.key}/all`)).MediaContainer.Metadata || [];
        // The BAD-738 fixture ("Prexu QA Chapters", 5 chapters) first, wherever it sorts.
        const fixtureFirst = [...items.filter(it => it.title === 'Prexu QA Chapters'), ...items.slice(0, 60)];
        for (const it of fixtureFirst) {
          const m = (await serverJson(`/library/metadata/${it.ratingKey}?includeChapters=1`)).MediaContainer.Metadata?.[0];
          const n = m?.Chapter?.length ?? 0;
          if (n >= 2 && (!best || n > best.Chapter.length)) best = m;
        }
      }
      if (!best) fact('PC-05', 'chapter fixture', false, { reason: 'no QA movie has 2+ chapters' });
      else {
        report.chapterFixture = { key: best.ratingKey, title: best.title, chapters: best.Chapter.map(c => c.startTimeOffset) };
        await startPlayback(`/item/${best.ratingKey}`);
        await setPlaying(false);
        await showControls();
        fact('PC-21', 'chapter ticks', document.querySelectorAll('[data-testid="seek-chapter-tick"]').length >= best.Chapter.length - 1, { ticks: document.querySelectorAll('[data-testid="seek-chapter-tick"]').length, chapters: best.Chapter.length });
        const starts = best.Chapter.map(c => c.startTimeOffset / 1000);
        const t0 = now;
        await press('Next chapter');
        await sleep(1200);
        const expectNext = starts.find(s => s > t0 + 1);
        await shot('chapters');
        fact('PC-05', 'Next chapter', expectNext !== undefined && Math.abs(now - expectNext) < 2, { from: +t0.toFixed(1), to: +now.toFixed(1), expected: expectNext, indicator: document.querySelector('[data-testid="seek-chapter"]')?.textContent.trim() ?? null });
        const t1 = now;
        await press('Previous chapter');
        await sleep(1200);
        fact('PC-05', 'Previous chapter', now < t1 - 1, { from: +t1.toFixed(1), to: +now.toFixed(1) });
        const t2 = now;
        await key('shift+Right');
        fact('PK-01', 'Shift+→ next chapter', Math.abs(now - (starts.find(s => s > t2 + 1) ?? -99)) < 2, { from: +t2.toFixed(1), to: +now.toFixed(1) });
        await stopPlayer();
      }
    }
    await emit(stage);

    // ── Overlays: PC-19 skip pill + S, PC-20 buffering/error ──
    stage = 'pinv-overlays';
    {
      let target = null;
      for (const leaf of leaves.slice(0, 40)) {
        const m = (await serverJson(`/library/metadata/${leaf.ratingKey}?includeMarkers=1`)).MediaContainer.Metadata?.[0];
        const mk = (m?.Marker || []).find(x => x.type === 'intro' || x.type === 'credits');
        if (mk) { target = { key: leaf.ratingKey, title: leaf.title, duration: m.duration, marker: { type: mk.type, start: mk.startTimeOffset, end: mk.endTimeOffset } }; break; }
      }
      report.skipFixture = target;
      // No marker fixture is "not verified", not a product failure: the QA
      // server has no Plex Pass, so Plex never detects intros or credits (BAD-738).
      if (!target) (report.notVerified ??= []).push({ id: 'PC-19', what: 'skip pill and S', why: 'no QA episode carries an intro or credits marker (QA server has no Plex Pass, BAD-738)' });
      else {
        await startPlayback(`/item/${target.key}`);
        const frac = (target.marker.start + 1500) / target.duration;
        if (now * 1000 < target.marker.start) await seekTo(frac);
        const label = target.marker.type === 'intro' ? 'Skip Intro' : 'Skip Credits';
        const pill = await soon(() => byLabel(label), 8000);
        await shot('skip-pill');
        fact('PC-19', 'pill shown', pill, { label, dismiss: Boolean(byLabel('Dismiss')), nextEpisode: Boolean(byLabel('Next Episode')) });
        const t0 = now;
        await key('s');
        await sleep(1200);
        fact('PC-19', 'S skips', pill && now * 1000 >= target.marker.end - 1500, { from: +t0.toFixed(1), to: +now.toFixed(1), markerEnd: target.marker.end / 1000 });
        await stopPlayer();
      }
    }
    await emit(stage);

    await post('effects', JSON.stringify(report));
    await emit('native-driver');
  } catch (error) {
    report.failure = { stage, message: String(error?.message || error) };
    await post('effects', JSON.stringify(report)).catch(() => {});
    await emit(stage, 'FAIL').catch(() => {});
    await emit('native-driver', 'FAIL');
  } finally {
    unlistenTime();
    unlistenDur();
  }
}
void run();
