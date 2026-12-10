/**
 * A · Cinema player controls (BAD-665) in the real Tauri webview against the
 * QA server. Window size comes from PREXU_JOURNEY_EFFECTS_SIZE (1920x1080 or
 * 1280x800). Real X input drives the pointer; nothing is mocked.
 *
 * 1. Sign in, pick Dark, play movie 13 (Prexu QA Lossless Surround, the
 *    fixture with chapter stills), show the controls with a real pointer move
 *    and pause with a real click on Pause, so the controls stay up.
 * 2. Capture Full; hover the seek bar at 60 % with the real pointer and
 *    capture the scrub preview once its still has loaded; capture Reduced;
 *    capture Full with data-theme="light" on <html> (what useThemeEffect does
 *    when Light is picked; Settings cannot open without leaving the player).
 *    Open More and capture its menu.
 * 3. Frame telemetry with the controls shown and hidden (software GL under
 *    Xvfb): play again, collect player://perf for 20 s while small real pointer
 *    moves over the video keep the controls up, then stop moving, wait for the
 *    controls to fade, and collect 20 s more.
 * 4. Play "Prexu QA Seasons" S01E02, pause, capture the episode bar (Previous
 *    and Next episode) and its More menu.
 *
 * Facts in the effects report: chapter ticks against the server's chapter
 * count, the chapter label, the preview box against the label row, both
 * pills' backdrop-filter in Full and Reduced, every element on the player
 * page with a backdrop-filter, and every control label in the bar and More.
 */
import { getAuth, getServer } from '/src/services/storage/index.ts';
import { setEffectsLevel } from '/src/hooks/useVisualEffects.ts';
import { listen } from '/node_modules/@tauri-apps/api/event.js';
const endpoint = __JOURNEY_ENDPOINT__;
const size = __EFFECTS_SIZE__;
const MOVIE_KEY = '13';
const SHOW_KEY = '17';
const PERF_WINDOW_MS = 20000;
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
const input = (action, x, y) => post('input', JSON.stringify({ action, x: Math.round(x), y: Math.round(y) }));
const key = name => post('input', JSON.stringify({ action: 'key', key: name, x: 0, y: 0 }));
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
const center = el => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
const rect = el => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) }; };
const overlap = (a, b) => Boolean(a && b && a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b);
const seek = () => document.querySelector('[role="slider"][aria-label="Seek"]');
const byLabel = l => [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === l);
const playButton = () => [...document.querySelectorAll('button')].find(b =>
  /^(▶\s*)?(Play|Play from Beginning|Resume.*)$/.test(b.textContent.trim()));
const speedSelect = () => document.querySelector('select[aria-label="Playback speed"]');
function chromeHidden() {
  for (let el = speedSelect() || byLabel('Stop'); el; el = el.parentElement) {
    if (Number(getComputedStyle(el).opacity) < 0.05) return true;
  }
  return false;
}
/** The bottom bar: the nearest ancestor of the seek bar that also holds Stop. */
function bar() {
  for (let el = seek(); el; el = el.parentElement) if (el.contains(byLabel('Stop'))) return el;
  return null;
}
const controlName = el => el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent.trim().slice(0, 40);
function controls() {
  const root = bar();
  if (!root) return [];
  return [...root.querySelectorAll('button, select, [role="slider"]')]
    .filter(el => el.getBoundingClientRect().width > 0)
    .map(el => controlName(el));
}
/** Every element on the page with a backdrop-filter (class, box, filter). */
function blurred() {
  return [...document.querySelectorAll('body *')].filter(el => {
    const f = getComputedStyle(el).backdropFilter;
    return f && f !== 'none' && el.getBoundingClientRect().width > 0;
  }).map(el => ({ el: `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ').join('.') : ''}`, box: rect(el), filter: getComputedStyle(el).backdropFilter }));
}
/** The two bottom pills: the blurred (or, in Reduced, the panel) wrappers of Play/Pause and of Fullscreen. */
function pills() {
  const pick = btn => {
    for (let el = btn?.parentElement; el && el !== bar(); el = el.parentElement) {
      const st = getComputedStyle(el);
      if (st.backdropFilter !== 'none' || (st.backgroundColor !== 'rgba(0, 0, 0, 0)' && parseFloat(st.borderRadius) > 8)) {
        return { box: rect(el), backdropFilter: st.backdropFilter, background: st.backgroundColor, radius: st.borderRadius };
      }
    }
    return null;
  };
  const play = byLabel('Play') || byLabel('Pause');
  const full = byLabel('Fullscreen') || byLabel('Exit fullscreen');
  return { left: pick(play), right: pick(full) };
}
async function showControls() {
  const [x, y] = [innerWidth / 2, innerHeight / 3];
  await input('move', x, y);
  await sleep(150);
  await input('move', x + 20, y + 10);
  await until(() => byLabel('Stop') && !chromeHidden(), 5000, 'controls-shown');
}
async function realClick(el) {
  const [x, y] = center(el);
  await input('click', x, y);
}
async function pause() {
  await showControls();
  await realClick(byLabel('Pause'));
  await until(() => byLabel('Play'), 5000, 'paused');
  await sleep(800);
}
async function more(name) {
  const btn = byLabel('More controls');
  if (!btn) return null;
  await realClick(btn);
  await sleep(500);
  const items = [...document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button, [role="menu"] select')]
    .filter(el => el.getBoundingClientRect().width > 0).map(controlName);
  await shot(name);
  await key('Escape');
  await sleep(400);
  await showControls();
  return items;
}
async function startPlayback(path) {
  // The previous page (for example the movie detail after Stop) also has a
  // Play button, so only accept one rendered after the navigation.
  const stale = new Set(document.querySelectorAll('button'));
  go(path);
  let button;
  await until(() => (button = playButton()) && !stale.has(button), 60000, 'play-button');
  await sleep(500);
  let time = 0;
  const unlisten = await listen('player://time-pos', e => { time = e.payload; });
  try {
    (playButton() || button).click();
    await until(() => time > 1, 90000, 'playback');
  } finally { unlisten(); }
  await sleep(1500);
}
async function settleImages(root, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (![...root.querySelectorAll('img')].some(i => !i.complete || i.naturalWidth === 0)) return true;
    await sleep(200);
  }
  return false;
}
async function serverJson(path) {
  const server = await getServer();
  const url = `${server.uri}${path}${path.includes('?') ? '&' : '?'}X-Plex-Token=${encodeURIComponent(server.accessToken)}`;
  return (await fetch(url, { headers: { Accept: 'application/json' } })).json();
}
function perfSummary(samples) {
  const n = samples.length;
  const ms = samples.reduce((s, x) => s + x.intervalMs, 0);
  const dropped = samples.reduce((s, x) => s + x.droppedDelta, 0);
  const delayed = samples.reduce((s, x) => s + x.delayedDelta, 0);
  const fps = samples.map(x => x.estimatedVfFps).filter(v => typeof v === 'number');
  return {
    samples: n, coveredMs: ms, droppedDelta: dropped, delayedDelta: delayed,
    droppedPerSecond: ms ? +(dropped / (ms / 1000)).toFixed(2) : null,
    estimatedVfFps: fps.length ? +(fps.reduce((a, b) => a + b, 0) / fps.length).toFixed(2) : null,
    estimatedVfFpsMin: fps.length ? +Math.min(...fps).toFixed(2) : null,
    hwdec: [...new Set(samples.map(x => x.hwdecCurrent))],
  };
}

/**
 * The QA movie with the most chapter stills (at least 50 s long so both perf
 * windows fit); movie 13 (one generated still) when no movie has more.
 */
async function pickChapterMovie() {
  const sections = (await serverJson('/library/sections')).MediaContainer.Directory || [];
  const keys = [];
  for (const sec of sections.filter(d => d.type === 'movie')) {
    const items = (await serverJson(`/library/sections/${sec.key}/all`)).MediaContainer.Metadata || [];
    keys.push(...items.filter(i => (i.duration ?? 0) >= 50000).map(i => i.ratingKey));
  }
  const pool = [...new Set([MOVIE_KEY, ...keys])].slice(0, 120);
  let best = null;
  for (let i = 0; i < pool.length; i += 8) {
    const metas = await Promise.all(pool.slice(i, i + 8).map(k =>
      serverJson(`/library/metadata/${k}?includeChapters=1`).then(j => j.MediaContainer.Metadata?.[0]).catch(() => null)));
    for (const m of metas.filter(Boolean)) {
      const score = (m.Chapter || []).filter(c => c.thumb).length * 100 + (m.Chapter || []).length;
      if (!best || score > best.score) best = { score, meta: m };
    }
  }
  return { meta: best.meta, scanned: pool.length };
}

async function run() {
  let stage = 'native-login';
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

    // ── Movie with chapter stills ──
    stage = 'playerchrome-full';
    const { meta, scanned } = await pickChapterMovie();
    const chapters = meta.Chapter || [];
    report.fixture = { movie: meta.ratingKey, title: meta.title, durationMs: meta.duration, chapters: chapters.length, chaptersWithThumb: chapters.filter(c => c.thumb).length, scanned };
    await startPlayback(`/item/${meta.ratingKey}`);
    await pause();
    report.full = {
      fx: fx(),
      ticks: document.querySelectorAll('[data-testid="seek-chapter-tick"]').length,
      chapterLabel: document.querySelector('[data-testid="seek-chapter"]')?.textContent.trim() ?? null,
      pills: pills(),
      blurred: blurred(),
      controls: controls(),
    };
    report.full.blurredCount = report.full.blurred.length;
    report.checks['chapter-ticks'] = { ok: chapters.length < 2 ? report.full.ticks <= 1 : report.full.ticks >= chapters.length - 1, ticks: report.full.ticks, serverChapters: chapters.length, chapterLabel: report.full.chapterLabel };
    check('pills-blur-full', report.full.pills.left?.backdropFilter !== 'none' && report.full.pills.right?.backdropFilter !== 'none', report.full.pills);
    await shot('playerchrome-full');
    await emit(stage);

    stage = 'playerchrome-scrub';
    const track = document.querySelector('[data-testid="seek-track"]') || seek();
    const t = track.getBoundingClientRect();
    const sx = t.left + t.width * 0.6, sy = t.top + t.height / 2;
    await input('move', sx - 6, sy);
    await sleep(100);
    await input('move', sx, sy);
    await until(() => document.querySelector('[data-testid="seek-preview"]'), 5000, 'preview');
    const preview = document.querySelector('[data-testid="seek-preview"]');
    const stillLoaded = await settleImages(preview);
    await sleep(400);
    const labels = document.querySelector('.pc-seek-labels');
    report.scrub = {
      pointer: { x: Math.round(sx), y: Math.round(sy) },
      preview: rect(preview),
      labelRow: rect(labels),
      stillLoaded,
      still: preview.querySelector('img') ? { w: preview.querySelector('img').naturalWidth, h: preview.querySelector('img').naturalHeight } : null,
      previewText: preview.textContent.trim().slice(0, 80),
    };
    report.scrub.overlapsLabelRow = overlap(report.scrub.preview, report.scrub.labelRow);
    const hoveredMs = meta.duration * 0.6;
    const hovered = chapters.filter(c => c.startTimeOffset <= hoveredMs).pop();
    report.scrub.hoveredChapterHasStill = Boolean(hovered?.thumb);
    // Recorded, not asserted: the player only shows chapter UI when it was
    // handed chapters (playerChapterNav says whether it was).
    report.scrub.playerChapterNav = controls().some(c => /chapter/i.test(c));
    report.scrub.stillShown = Boolean(report.scrub.still?.w);
    report.checks['preview-still'] = { ok: !hovered?.thumb || report.scrub.stillShown, hoveredChapterHasStill: Boolean(hovered?.thumb), stillShown: report.scrub.stillShown, playerChapterNav: report.scrub.playerChapterNav };
    check('preview-clear-of-labels', !report.scrub.overlapsLabelRow, { preview: report.scrub.preview, labels: report.scrub.labelRow });
    await shot('playerchrome-scrub');
    await emit(stage);

    stage = 'playerchrome-reduced';
    await input('move', innerWidth / 2, innerHeight / 3);
    await level('reduced');
    await showControls();
    report.reduced = { fx: fx(), pills: pills(), blurredCount: blurred().length, controls: controls() };
    check('pills-solid-reduced', report.reduced.pills.left?.backdropFilter === 'none' && report.reduced.pills.right?.backdropFilter === 'none', report.reduced.pills);
    await shot('playerchrome-reduced');
    await emit(stage);

    stage = 'playerchrome-light';
    await level('full');
    document.documentElement.setAttribute('data-theme', 'light');
    await showControls();
    await sleep(500);
    const stop = byLabel('Stop');
    report.light = {
      pills: pills(),
      iconColor: stop ? getComputedStyle(stop).color : null,
      timeColor: (() => { const el = document.querySelector('.pc-seek-time'); return el ? getComputedStyle(el).color : null; })(),
    };
    await shot('playerchrome-light');
    document.documentElement.setAttribute('data-theme', 'dark');
    await sleep(300);
    report.full.more = await more('playerchrome-more');
    await emit(stage);

    // ── Frame telemetry, controls shown vs hidden (playing) ──
    stage = 'playerchrome-perf';
    {
      const samples = [];
      let phase = 'none';
      const unlisten = await listen('player://perf', e => { if (phase !== 'none') samples.push({ phase, at: Math.round(performance.now()), ...e.payload }); });
      try {
        // Back to 5 % so both windows fit in the movie.
        const s = seek().getBoundingClientRect();
        const x0 = s.left + s.width * 0.05, y0 = s.top + s.height / 2;
        seek().dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: x0, clientY: y0, button: 0 }));
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x0, clientY: y0, button: 0 }));
        await sleep(500);
        await showControls();
        await realClick(byLabel('Play'));
        await until(() => byLabel('Pause'), 5000, 'playing');
        await sleep(2500);
        // Shown: a 12 px real pointer move over the video every 700 ms.
        phase = 'shown';
        let hiddenDuringShown = 0;
        const shownEnd = Date.now() + PERF_WINDOW_MS;
        let i = 0;
        while (Date.now() < shownEnd) {
          await input('move', innerWidth / 2 + (i++ % 2 ? 12 : -12), innerHeight / 3);
          await sleep(700);
          if (chromeHidden()) hiddenDuringShown++;
        }
        phase = 'gap';
        // Hidden: park the pointer and wait for the idle fade.
        await until(chromeHidden, 10000, 'controls-hidden');
        await sleep(1500);
        phase = 'hidden';
        let shownDuringHidden = 0;
        const hiddenEnd = Date.now() + PERF_WINDOW_MS;
        while (Date.now() < hiddenEnd) { await sleep(500); if (!chromeHidden()) shownDuringHidden++; }
        phase = 'none';
        report.perf = {
          method: 'shown: real xdotool pointer move of ±12 px over the video every 700 ms while playing; hidden: pointer parked, controls faded on the idle timer',
          hiddenDuringShown, shownDuringHidden,
          shown: perfSummary(samples.filter(x => x.phase === 'shown')),
          hidden: perfSummary(samples.filter(x => x.phase === 'hidden')),
          samples: samples.filter(x => x.phase !== 'gap').map(x => ({ phase: x.phase, intervalMs: x.intervalMs, droppedDelta: x.droppedDelta, delayedDelta: x.delayedDelta, estimatedVfFps: x.estimatedVfFps, hwdecCurrent: x.hwdecCurrent })),
        };
      } finally { unlisten(); }
      check('perf-samples', report.perf.shown.samples > 0 && report.perf.hidden.samples > 0, { shown: report.perf.shown.samples, hidden: report.perf.hidden.samples });
      check('controls-held', report.perf.hiddenDuringShown === 0 && report.perf.shownDuringHidden === 0, { hiddenDuringShown: report.perf.hiddenDuringShown, shownDuringHidden: report.perf.shownDuringHidden });
    }
    await emit(stage);

    // ── Episode bar ──
    stage = 'playerchrome-episode';
    await showControls();
    await realClick(byLabel('Stop'));
    await until(() => !seek(), 15000, 'left-player');
    const leaves = (await serverJson(`/library/metadata/${SHOW_KEY}/allLeaves`)).MediaContainer.Metadata || [];
    const ep = leaves.find(e => e.parentIndex === 1 && e.index === 2);
    if (!ep) throw new Error('no S01E02');
    report.episode = { ratingKey: ep.ratingKey };
    await startPlayback(`/item/${ep.ratingKey}`);
    await pause();
    report.episode.controls = controls();
    report.episode.more = null;
    await shot('playerchrome-episode');
    report.episode.more = await more('playerchrome-episode-more');
    // The volume slider opens on a real hover over Mute.
    await showControls();
    const mute = byLabel('Mute') || byLabel('Unmute');
    let volume = null;
    if (mute) {
      const [mx, my] = center(mute);
      await input('move', mx, my);
      await sleep(400);
      volume = document.querySelector('input[type="range"][aria-label="Volume"]');
      report.episode.volumeOnHover = Boolean(volume && volume.getBoundingClientRect().width > 0);
    }
    const all = [...report.episode.controls, ...(report.episode.more || []), ...(report.episode.volumeOnHover ? ['Volume'] : [])].join(' | ');
    report.episode.inventory = Object.fromEntries([
      ['Stop', /Stop/], ['Previous episode', /Previous episode/], ['Next episode', /Next episode/],
      ['Previous chapter or −30 s', /Previous chapter|Rewind 30/], ['Next chapter or +30 s', /Next chapter|Forward 30/],
      ['−10 s', /Rewind 10/], ['+10 s', /Forward 10/], ['Play/Pause', /\bPlay\b|Pause/], ['Mute', /Mute|Unmute/],
      ['Volume', /Volume/], ['Subtitles', /Subtitles/], ['Audio', /\bAudio\b(?! enh)/], ['Audio enhancements', /Audio enhancements/],
      ['Queue', /queue/i], ['Minimize', /Minimi/i], ['PiP / pop-out', /Pop|Picture|PiP/i], ['Speed', /speed/i],
      ['More', /More controls/], ['Fullscreen', /Fullscreen/],
    ].map(([name, re]) => [name, re.test(all)]));
    await showControls();
    await realClick(byLabel('Stop'));
    await emit(stage);

    await post('effects', JSON.stringify(report));
    await emit('native-driver');
  } catch (error) {
    report.failure = { stage, message: String(error?.message || error) };
    await post('effects', JSON.stringify(report)).catch(() => {});
    await emit(stage, 'FAIL').catch(() => {});
    await emit('native-driver', 'FAIL');
  }
}
void run();
