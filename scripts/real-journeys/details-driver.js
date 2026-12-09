/**
 * A · Cinema details pages in the real Tauri webview against the QA server
 * (BAD-664). Window size comes from PREXU_JOURNEY_EFFECTS_SIZE (1920x1080,
 * 1280x800 or 2560x1080). Each page is captured in Full and Reduced at the
 * top, then scrolled to the end, with layout facts:
 *
 *   - the floating back/forward and search pills cover no title, poster,
 *     image or control at the top of the page (owner, 2026-12-08);
 *   - no horizontal overflow; no blur inside the scrolling page (BAD-639);
 *   - which controls are on the page (feature inventory DT/AC rows).
 *
 * Fixtures: movie 2752 (Prexu QA Detail 0001), movie 13 (chapter still), show 17 (Prexu QA Seasons,
 * several seasons), season 26, show 4 (Prexu QA Show, one season), episode
 * 27 and the actor "Ada Fixture" (scripts/qa/seed-cast-fixture.py).
 * Read-only on the server.
 */
import { getAuth, getServer } from '/src/services/storage/index.ts';
import { setEffectsLevel } from '/src/hooks/useVisualEffects.ts';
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
}
const shot = name => post('screenshot', `shell-${size}-${name}`);
const main = () => document.querySelector('main');
const fx = () => ['animations', 'blur', 'backdrops'].map(n => document.documentElement.getAttribute(`data-fx-${n}`) ?? 'on').join(',');
const report = { size, pages: {}, checks: {} };
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
async function level(l) {
  setEffectsLevel(l);
  await until(() => fx() === (l === 'full' ? 'on,on,on' : 'off,off,off'), 5000, `fx-${l}`);
  await sleep(400);
}
function check(name, ok, detail) {
  report.checks[name] = detail === undefined ? ok : { ok, detail };
  if (!ok) throw new Error(`check ${name} ${JSON.stringify(detail ?? '')}`);
}
async function settle() {
  await sleep(1500);
  const inView = el => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width > 0; };
  const end = Date.now() + 45000;
  while (Date.now() < end) {
    const imgs = [...(main()?.querySelectorAll('img') || [])].filter(inView);
    const pending = [...document.querySelectorAll('main .shimmer')].filter(inView).length + imgs.filter(i => !i.complete).length;
    if (!pending) break;
    await sleep(250);
  }
  await sleep(1500);
}
const rect = el => { const r = el.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) }; };
const hit = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
const label = el => `${el.tagName.toLowerCase()}${el.getAttribute('aria-label') ? `[${el.getAttribute('aria-label')}]` : ''} "${(el.textContent || el.getAttribute('alt') || '').trim().slice(0, 30)}"`;
/** Page content under a floating pill at the top of the page. */
function pillOverlaps() {
  const pills = [...document.querySelectorAll('.shell-float > *')].filter(el => el.getBoundingClientRect().width > 0).map(rect);
  const content = [...main().querySelectorAll('h1, img, [role="img"], button, a, [role="button"]')]
    .filter(el => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(el).visibility !== 'hidden'; })
    .filter(el => !el.matches('[data-testid="hero-backdrop"], [data-testid="actor-backdrop"]'));
  return content.filter(el => pills.some(p => hit(p, rect(el)))).map(label).slice(0, 8);
}
function blurredInPage() {
  return [...main().querySelectorAll('*')].filter(el => {
    const cs = getComputedStyle(el);
    return (cs.backdropFilter || cs.webkitBackdropFilter || 'none') !== 'none' || /blur\(/.test(cs.filter);
  }).map(label).slice(0, 8);
}
/** Buttons in the first screen whose label breaks onto a second line. */
function wrappedLabels() {
  return [...main().querySelectorAll('button')].filter(b => {
    const r = b.getBoundingClientRect();
    if (r.width < 2 || r.top > innerHeight || !b.textContent.trim()) return false;
    const tops = new Set();
    for (const n of b.childNodes) {
      if (n.nodeType !== 3 || !n.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const line of range.getClientRects()) if (line.width > 1) tops.add(Math.round(line.top));
    }
    return tops.size > 1;
  }).map(label).slice(0, 8);
}
const buttons = () => [...main().querySelectorAll('button, [role="button"]')].map(b => (b.getAttribute('aria-label') || b.textContent || '').trim().replace(/\s+/g, ' ')).filter(Boolean);
function facts() {
  const h1 = main().querySelector('h1');
  return {
    path: location.pathname,
    title: h1?.textContent?.trim(),
    titleRect: h1 ? rect(h1) : null,
    pillOverlaps: pillOverlaps(),
    hOverflow: main().scrollWidth - main().clientWidth,
    scrollHeight: main().scrollHeight,
    blurred: blurredInPage(),
    wrappedLabels: wrappedLabels(),
    chapters: [...main().querySelectorAll('[data-testid="chapter-card"]')].map(c => ({ text: c.textContent.trim(), still: Boolean(c.querySelector('img')?.naturalWidth) })),
    backdrop: Boolean(main().querySelector('[data-testid="hero-backdrop"], [data-testid="actor-backdrop"]')),
    posterFallback: Boolean(main().querySelector('[data-testid="hero-poster-fallback"]')),
    factsOverlaps: (() => {
      const panel = main().querySelector('[aria-label="Media facts"]');
      if (!panel) return [];
      const pr = rect(panel);
      return [...main().querySelectorAll('h1, button, [role="button"], a')].filter(el => !panel.contains(el) && hit(pr, rect(el))).map(label).slice(0, 8);
    })(),
    factsPanel: main().querySelector('[aria-label="Media facts"], [aria-label="Facts"]')?.textContent?.trim().slice(0, 200) ?? null,
    sections: [...main().querySelectorAll('section[aria-label], h2, h3')].map(e => e.getAttribute('aria-label') || e.textContent.trim()).filter(Boolean).slice(0, 30),
    buttons: [...new Set(buttons())].slice(0, 40),
  };
}
async function page(name, path, ready) {
  const before = main()?.querySelector('h1')?.textContent ?? null;
  go(path);
  // A single-season show may open straight on its season page (skip setting),
  // so wait for a new heading rather than an exact path.
  await until(() => location.pathname.startsWith(path.slice(0, 6)) && main()?.querySelector('h1') && main().querySelector('h1').textContent !== before && (!ready || ready()), 60000, name);
  main().scrollTop = 0;
  await level('full');
  await settle();
  const full = facts();
  await shot(`${name}-full`);
  await level('reduced');
  await sleep(600);
  const reduced = facts();
  await shot(`${name}-reduced`);
  await level('full');
  // Rows below the hero load as they come into view, so keep scrolling to
  // the end until the page height stops changing.
  for (let i = 0, last = -1; i < 20 && main().scrollHeight !== last; i++) {
    last = main().scrollHeight;
    main().scrollTop = last;
    await sleep(1200);
  }
  await shot(`${name}-scrolled`);
  const end = { atEnd: Math.abs(main().scrollTop + main().clientHeight - main().scrollHeight) < 4, scrollTop: main().scrollTop };
  main().scrollTop = 0;
  report.pages[name] = { full, reduced, end };
  check(`${name}-pills-clear`, full.pillOverlaps.length === 0 && reduced.pillOverlaps.length === 0, full.pillOverlaps.concat(reduced.pillOverlaps));
  check(`${name}-facts-clear`, full.factsOverlaps.length === 0, full.factsOverlaps);
  check(`${name}-no-h-overflow`, full.hOverflow <= 1, full.hOverflow);
  check(`${name}-labels-one-line`, full.wrappedLabels.length === 0, full.wrappedLabels);
  check(`${name}-no-blur-in-page`, full.blurred.length === 0, full.blurred);
  check(`${name}-same-layout-reduced`, JSON.stringify(full.titleRect) === JSON.stringify(reduced.titleRect) && full.buttons.join('|') === reduced.buttons.join('|'), { full: full.titleRect, reduced: reduced.titleRect });
  check(`${name}-reaches-end`, end.atEnd, end);
  if (name === 'movie-chapters') check('movie-chapters-stills', full.chapters.length > 0 && full.chapters.every(c => c.still), full.chapters);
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
    const dark = document.querySelector('input[type="radio"][value="dark"]');
    const r = dark.getBoundingClientRect();
    await post('input', JSON.stringify({ action: 'click', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }));
    await until(() => document.documentElement.getAttribute('data-theme') === 'dark', 5000, 'dark');

    const hasButton = re => () => buttons().some(b => re.test(b));
    for (const [name, path, ready] of [
      ['movie', '/item/2752', hasButton(/Play/)],
      // Movie 13 (Prexu QA Lossless Surround) is the fixture with a generated
      // chapter still (DT-06).
      ['movie-chapters', '/item/13', () => [...(main().querySelectorAll('[data-testid="chapter-card"] img'))].some(i => i.complete && i.naturalWidth > 0)],
      ['show-multi', '/item/17', () => main().querySelector('h1')],
      ['season', '/item/26', hasButton(/Download Season/i)],
      ['show-single', '/item/4', () => main().querySelector('section[aria-label="Cast & Crew"]')],
      ['episode', '/item/27', hasButton(/Play/)],
      ['actor', '/actor/Ada%20Fixture', () => /on Server/i.test(main().textContent)],
    ]) {
      stage = `details-${name}`;
      await page(name, path, ready);
      await emit(stage);
    }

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
