/**
 * Split A · Cinema post-play screen (BAD-665) in the real Tauri webview
 * against the QA server. Window size comes from PREXU_JOURNEY_EFFECTS_SIZE
 * (1920x1080, 1280x800, 2560x1080 or 3440x1440).
 *
 * 1. Sign in, pick Dark, open "Prexu QA Seasons" (ratingKey 17) S01E01 and
 *    press its Play button, so the app builds its automatic episode queue.
 * 2. Seek to 94 % and wait for end of file and the "Playing next" dialog.
 *    Untick AUTO PLAY ON with a real click so the countdown cannot start
 *    the next episode during the captures (the setting is put back at the end).
 * 3. Wait for the side panel (season rows, related posters) and capture
 *    post-play in Full, then Reduced, then Full with data-theme="light" on
 *    <html> (what useThemeEffect does when Light is picked; Settings cannot be
 *    opened without leaving the player). Post-play must stay dark.
 *
 * Layout facts go to the effects report: .postplay grid columns, the side
 * panel's backdrop-filter (must be none, BAD-639), season rows and which one
 * is aria-current, related tiles, the pill's backdrop-filter in Full and
 * Reduced, and the post-play background colour in the light theme.
 */
import { getAuth, getServer } from '/src/services/storage/index.ts';
import { setEffectsLevel } from '/src/hooks/useVisualEffects.ts';
import { listen } from '/node_modules/@tauri-apps/api/event.js';
const endpoint = __JOURNEY_ENDPOINT__;
const size = __EFFECTS_SIZE__;
const SHOW_KEY = '17';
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
}
const shot = name => post('screenshot', `shell-${size}-${name}`);
const fx = () => ['animations', 'blur', 'backdrops'].map(n => document.documentElement.getAttribute(`data-fx-${n}`) ?? 'on').join(',');
const report = { size, checks: {} };
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
async function level(l) {
  setEffectsLevel(l);
  await until(() => fx() === (l === 'full' ? 'on,on,on' : 'off,off,off'), 5000, `fx-${l}`);
  await sleep(600);
}
function check(name, ok, detail) {
  report.checks[name] = detail === undefined ? ok : { ok, detail };
  if (!ok) throw new Error(`check ${name} ${JSON.stringify(detail ?? '')}`);
}
async function realClick(el) {
  const r = el.getBoundingClientRect();
  await post('input', JSON.stringify({ action: 'click', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }));
}
const dialog = () => document.querySelector('[role="dialog"][aria-label="Playing next"]');
const playButton = () => [...document.querySelectorAll('button')].find(b =>
  /^(▶\s*)?(Play|Play from Beginning|Resume.*)$/.test(b.textContent.trim()));

async function imagesLoaded(root, timeout = 45000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const pending = [...root.querySelectorAll('img')].filter(i => !i.complete);
    if (!pending.length) return true;
    await sleep(250);
  }
  return false;
}

function facts() {
  const pp = document.querySelector('.postplay');
  const panel = document.querySelector('.postplay-side');
  const pill = document.querySelector('.postplay-pill');
  const rows = [...document.querySelectorAll('[data-testid="postplay-season-episode"]')];
  const rect = el => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
  const ppStyle = pp && getComputedStyle(pp);
  return {
    fx: fx(),
    theme: document.documentElement.getAttribute('data-theme'),
    window: `${innerWidth}x${innerHeight}`,
    gridColumns: ppStyle ? ppStyle.gridTemplateColumns.split(' ').length : null,
    gridTemplateColumns: ppStyle?.gridTemplateColumns ?? null,
    postplayBackground: ppStyle?.backgroundColor ?? null,
    titleColor: (() => { const t = document.querySelector('.postplay-title'); return t ? getComputedStyle(t).color : null; })(),
    // The side area and each panel in it: none may blur (BAD-639). In the
    // normal layout .postplay-side is the solid panel; on ultrawide each
    // panel is.
    panelBackdropFilter: [document.querySelector('.postplay-side'), ...document.querySelectorAll('.postplay-side > .postplay-panel')]
      .filter(Boolean).map(el => getComputedStyle(el).backdropFilter).find(v => v !== 'none') ?? 'none',
    sideBackground: (() => { const s = document.querySelector('.postplay-side'); return s ? getComputedStyle(s).backgroundColor : null; })(),
    panels: [...document.querySelectorAll('.postplay-side > .postplay-panel')].map(el => {
      const r = el.getBoundingClientRect(); const st = getComputedStyle(el);
      return { cls: el.className, l: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height), bg: st.backgroundColor, bf: st.backdropFilter, display: st.display,
        related: el.querySelectorAll('[data-testid="postplay-related"]').length, season: el.querySelectorAll('[data-testid="postplay-season-episode"]').length };
    }),
    pillBackdropFilter: pill ? getComputedStyle(pill).backdropFilter : null,
    pillBackground: pill ? getComputedStyle(pill).backgroundColor : null,
    sideColumns: (() => { const s = document.querySelector('.postplay-side'); return s ? getComputedStyle(s).gridTemplateColumns.split(' ').length : null; })(),
    relatedPanelDisplay: (() => { const r = document.querySelector('.postplay-panel--related'); return r ? getComputedStyle(r).display : null; })(),
    seasonRows: rows.length,
    currentRow: rows.findIndex(r => r.getAttribute('aria-current') === 'true'),
    currentRowText: rows.find(r => r.getAttribute('aria-current') === 'true')?.querySelector('.postplay-ep-caption')?.textContent ?? null,
    watchedMarks: rows.filter(r => r.querySelector('[aria-label="Watched"]')).length,
    comingUpTiles: document.querySelectorAll('[data-testid="postplay-upnext-tile"]').length,
    relatedTiles: document.querySelectorAll('[data-testid="postplay-related"]').length,
    headings: [...document.querySelectorAll('.postplay h2, .postplay h3')].map(h => h.textContent.trim()),
    hero: rect(document.querySelector('.postplay-hero')),
    side: rect(document.querySelector('.postplay-side')),
    details: rect(document.querySelector('.postplay-details')),
    panelScroll: panel ? { client: panel.clientHeight, scroll: panel.scrollHeight } : null,
    // Content outside the window (the blurred backdrop is oversized on
    // purpose and clipped, so it is left out).
    offscreen: [...document.querySelectorAll('.postplay-hero, .postplay-side, .postplay-details, .postplay-actions, .postplay-panel')]
      .filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1); })
      .map(el => el.className),
  };
}

const key = name => post('input', JSON.stringify({ action: 'key', key: name, x: 0, y: 0 }));
async function stopPlayer() {
  document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 640, clientY: 400 }));
  await sleep(300);
  const stop = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Stop');
  if (stop) { await realClick(stop); await until(() => !document.querySelector('[role="slider"][aria-label="Seek"]'), 10000, 'stopped').catch(() => {}); }
}
/** Play the episode from its detail page and seek to 94 % until post-play opens. */
async function reachPostplay(ratingKey) {
  go('/');
  await sleep(800);
  const stale = new Set(document.querySelectorAll('button'));
  go(`/item/${ratingKey}`);
  let button;
  await until(() => (button = playButton()) && !stale.has(button), 60000, 'play-button-again');
  let time = 0, eof = false;
  const unlistenTime = await listen('player://time-pos', e => { time = e.payload; });
  const unlistenEof = await listen('player://eof', () => { eof = true; });
  try {
    button.click();
    await until(() => time > 1, 90000, 'playback-again');
    await sleep(1000);
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 640, clientY: 400 }));
    await until(() => document.querySelector('[role="slider"][aria-label="Seek"]'), 10000, 'seek-slider-again');
    const slider = document.querySelector('[role="slider"][aria-label="Seek"]');
    const r = slider.getBoundingClientRect();
    const x = r.left + r.width * .94, y = r.top + r.height / 2;
    slider.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: x, clientY: y, button: 0 }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x, clientY: y, button: 0 }));
    await until(() => eof && dialog(), 90000, 'postplay-again');
    await sleep(800);
  } finally { unlistenTime(); unlistenEof(); }
}

async function run() {
  let stage = 'native-login';
  let autoplayUnticked = false;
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
    await level('full');

    // S01E01 of Prexu QA Seasons, from the server's own episode list.
    stage = 'postplay-start';
    const server = await getServer();
    const auth = `X-Plex-Token=${encodeURIComponent(server.accessToken)}`;
    const leaves = await (await fetch(`${server.uri}/library/metadata/${SHOW_KEY}/allLeaves?${auth}`, { headers: { Accept: 'application/json' } })).json();
    const eps = leaves.MediaContainer.Metadata || [];
    const first = eps.find(e => e.parentIndex === 1 && e.index === 1) || eps[0];
    if (!first) throw new Error('no episodes');
    report.fixture = { show: SHOW_KEY, episode: first.ratingKey, title: first.title, episodes: eps.length };
    go(`/item/${first.ratingKey}`);
    await until(() => playButton(), 60000, 'play-button');
    let time = 0, eof = false;
    const unlistenTime = await listen('player://time-pos', e => { time = e.payload; });
    const unlistenEof = await listen('player://eof', () => { eof = true; });
    try {
      playButton().click();
      await until(() => time > 1, 90000, 'playback');
      await sleep(1500);
      await emit(stage);

      stage = 'postplay-shown';
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 640, clientY: 400 }));
      await until(() => document.querySelector('[role="slider"][aria-label="Seek"]'), 10000, 'seek-slider');
      const slider = document.querySelector('[role="slider"][aria-label="Seek"]');
      const r = slider.getBoundingClientRect();
      const x = r.left + r.width * .94, y = r.top + r.height / 2;
      slider.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: x, clientY: y, button: 0 }));
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x, clientY: y, button: 0 }));
      await until(() => eof && dialog(), 90000, 'postplay');
    } finally { unlistenTime(); unlistenEof(); }
    report.countdownBeforeUntick = dialog().textContent.match(/Auto-playing in \d+\s*s/)?.[0] ?? null;
    const box = dialog().querySelector('input[type="checkbox"]');
    if (box?.checked) {
      await realClick(box);
      await until(() => !dialog().querySelector('input[type="checkbox"]').checked, 3000, 'autoplay-off');
      autoplayUnticked = true;
    }
    report.autoplayUnticked = autoplayUnticked;
    report.countdownVisible = /Auto-playing in/.test(dialog().textContent);
    await emit(stage);

    stage = 'postplay-full';
    await until(() => document.querySelectorAll('[data-testid="postplay-season-episode"]').length > 0, 30000, 'season-rows');
    await until(() => document.querySelectorAll('[data-testid="postplay-related"]').length > 0, 20000, 'related').catch(() => {});
    report.imagesLoaded = await imagesLoaded(dialog());
    await sleep(1500);
    report.full = facts();
    check('panel-no-blur', report.full.panelBackdropFilter === 'none', report.full.panelBackdropFilter);
    check('season-rows', report.full.seasonRows > 0, report.full.seasonRows);
    check('next-highlighted', report.full.currentRow >= 0, report.full.currentRow);
    check('content-in-window', report.full.offscreen.length === 0, report.full.offscreen);
    await shot('postplay-full');
    await emit(stage);

    stage = 'postplay-reduced';
    await level('reduced');
    report.reduced = facts();
    check('reduced-pill-solid', report.reduced.pillBackdropFilter === 'none', report.reduced.pillBackdropFilter);
    check('reduced-same-layout', report.reduced.gridColumns === report.full.gridColumns && report.reduced.seasonRows === report.full.seasonRows);
    await shot('postplay-reduced');
    await emit(stage);

    stage = 'postplay-light';
    await level('full');
    document.documentElement.setAttribute('data-theme', 'light');
    await sleep(800);
    report.light = facts();
    check('light-stays-dark', report.light.postplayBackground === report.full.postplayBackground, { light: report.light.postplayBackground, dark: report.full.postplayBackground });
    await shot('postplay-light');
    document.documentElement.setAttribute('data-theme', 'dark');
    await emit(stage);

    if (autoplayUnticked) {
      await realClick(dialog().querySelector('input[type="checkbox"]'));
      await until(() => dialog()?.querySelector('input[type="checkbox"]').checked === true, 3000, 'autoplay-restored');
      report.autoplayRestored = true;
    }
    // PP-03: the restored countdown runs, and a real Escape stops (leaves the
    // player). Then post-play is reached twice more: a real Enter and a real
    // Play Now click must each start S01E02.
    stage = 'postplay-keys';
    {
      const keys = {};
      keys.countdownAfterRetick = await until(() => /Auto-playing in \d+/.test(dialog()?.textContent || ''), 5000, 'countdown').then(() => dialog().textContent.match(/Auto-playing in \d+\s*s/)?.[0], () => null);
      await key('Escape');
      keys.escapeLeftPlayer = await until(() => !dialog() && !document.querySelector('[role="slider"][aria-label="Seek"]'), 8000, 'esc-stop').then(() => true, () => false);
      const second = eps.find(e => e.parentIndex === 1 && e.index === 2);
      for (const how of ['enter', 'play-now']) {
        await reachPostplay(first.ratingKey);
        if (how === 'enter') await key('Return');
        else await realClick([...dialog().querySelectorAll('button')].find(b => b.textContent.trim().startsWith('Play Now')));
        let started = false;
        const unlisten = await listen('player://time-pos', e => { if (e.payload > 0.5 && e.payload < 20) started = true; });
        try { await until(() => !dialog() && started, 30000, `${how}-next`); } catch { /* recorded below */ } finally { unlisten(); }
        keys[how] = { startedNext: started && !dialog(), title: second ? document.body.innerText.includes(second.title) : null };
        await stopPlayer();
      }
      report.keys = keys;
      check('pp03-keys', Boolean(keys.countdownAfterRetick && keys.escapeLeftPlayer && keys.enter.startedNext && keys['play-now'].startedNext), keys);
      await emit(stage);
    }
    await post('effects', JSON.stringify(report));
    await emit('native-driver');
  } catch (error) {
    report.failure = { stage, message: String(error?.message || error) };
    try { report.atFailure = facts(); } catch { /* no post-play */ }
    await post('effects', JSON.stringify(report)).catch(() => {});
    await emit(stage, 'FAIL').catch(() => {});
    await emit('native-driver', 'FAIL');
  }
}
void run();
