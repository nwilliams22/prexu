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
 *
 * Then the dialogs and states on the same pages (feature inventory CD-10,
 * DT-04, DT-05, DT-12, AC-03): the Fix Match dialog with a real match search
 * (never applied), the subtitle panel's two tabs (nothing downloaded), the
 * first QA item that carries ratings (if any), the error state and Retry, the
 * Discover page with the relay down and, when PREXU_JOURNEY_ACTOR_RELAY_URL
 * points at a relay with a TMDb key, the full Discover page. Last, the
 * restricted-item toast: parental controls are set to G for the active user,
 * the app reloads, and the controls are put back before the run ends.
 * Read-only on the server, except that the owner-approved "Prexu QA Rated"
 * movie is matched once through Fix Match if it is still unmatched (DT-05).
 * DT-12's cold-load skeleton is held on screen by delaying one item request.
 */
import { getAuth, getServer, getActiveUser, saveRelayUrl, saveParentalControls } from '/src/services/storage/index.ts';
import { setEffectsLevel } from '/src/hooks/useVisualEffects.ts';
import { resetTmdbRelayCache } from '/src/services/tmdb.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const size = __EFFECTS_SIZE__;
const relayUp = __ACTOR_RELAY__;
const RESTRICT_KEY = 'prexu-details-journey-restricted';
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
const saved = sessionStorage.getItem(RESTRICT_KEY);
const report = saved ? JSON.parse(saved) : { size, pages: {}, checks: {} };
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
  if (name === 'movie-chapters') {
    // Record what the server says about each still, so a missing one names
    // the server rather than the page.
    const server = await getServer();
    const auth = `X-Plex-Token=${encodeURIComponent(server.accessToken)}`;
    const meta = await (await fetch(`${server.uri}/library/metadata/13?includeChapters=1&${auth}`, { headers: { Accept: 'application/json' } })).json();
    const chapters = meta.MediaContainer?.Metadata?.[0]?.Chapter ?? [];
    report.pages[name].serverStills = await Promise.all(chapters.map(async c => ({ id: c.id, hasThumb: Boolean(c.thumb), status: c.thumb ? (await fetch(`${server.uri}${c.thumb}${c.thumb.includes('?') ? '&' : '?'}${auth}`)).status : null })));
    // A still on the page exactly where the server serves one; the numbered
    // tile where it does not (the QA server can lose generated stills).
    const stills = report.pages[name].serverStills;
    check('movie-chapters-stills', full.chapters.length > 0 && full.chapters.length === stills.length && full.chapters.every((c, i) => c.still === (stills[i].status === 200)), { page: full.chapters, server: stills });
  }
}

const dialog = label => document.querySelector(`[role="dialog"][aria-label="${label}"]`);
const clickText = (re, root = main()) => {
  const el = [...root.querySelectorAll('button, [role="button"], [role="tab"]')].find(b => re.test((b.textContent || '').trim()));
  if (!el) throw new Error(`no button ${re}`);
  el.click();
  return el;
};
const inViewport = el => { const r = rect(el); return r.l >= 0 && r.t >= 0 && r.r <= innerWidth && r.b <= innerHeight; };
const backdropBlur = el => { const cs = getComputedStyle(el); return cs.backdropFilter || cs.webkitBackdropFilter || 'none'; };

/** CD-10: Fix Match from the movie hero, a real title search, never applied. */
async function fixMatch() {
  go('/item/2752');
  await until(() => buttons().some(b => /Fix Match/.test(b)), 60000, 'fixmatch-button');
  main().scrollTop = 0;
  await level('full');
  clickText(/^Fix Match$/);
  await until(() => dialog('Fix match'), 10000, 'fixmatch-dialog');
  const panel = dialog('Fix match');
  const backdrop = panel.parentElement;
  await sleep(600);
  const full = { blur: backdropBlur(backdrop), inViewport: inViewport(panel), panel: rect(panel), title: panel.querySelector('h2')?.textContent, subtitle: panel.querySelector('p')?.textContent?.trim() };
  await shot('fixmatch-full');
  await level('reduced');
  const reduced = { blur: backdropBlur(dialog('Fix match').parentElement), panel: rect(dialog('Fix match')) };
  await shot('fixmatch-reduced');
  await level('full');
  [...dialog('Fix match').querySelectorAll('button')].find(b => b.textContent.trim() === 'Search').click();
  await until(() => !/Searching/.test(dialog('Fix match').textContent), 30000, 'fixmatch-search');
  await sleep(800);
  const results = [...dialog('Fix match').querySelectorAll('button')].filter(b => b.textContent.trim() === 'Apply').length;
  const message = [...dialog('Fix match').querySelectorAll('p')].map(p => p.textContent.trim()).filter(Boolean).slice(-1)[0] ?? null;
  await shot('fixmatch-results');
  [...dialog('Fix match').querySelectorAll('button')].find(b => b.textContent.trim() === 'Cancel').click();
  await until(() => !dialog('Fix match'), 5000, 'fixmatch-closed');
  report.pages.fixmatch = { full, reduced, results, message };
  check('fixmatch-in-viewport', full.inViewport, full.panel);
  check('fixmatch-glass-full-solid-reduced', full.blur !== 'none' && reduced.blur === 'none', { full: full.blur, reduced: reduced.blur });
  check('fixmatch-same-layout-reduced', JSON.stringify(full.panel) === JSON.stringify(reduced.panel), { full: full.panel, reduced: reduced.panel });
  check('fixmatch-search-answered', results > 0 || Boolean(message), { results, message });
}

/** DT-04: the subtitle panel on the movie page, both tabs; nothing downloaded. */
async function subtitles() {
  go('/item/13');
  await until(() => buttons().some(b => /Search & Download Subtitles/.test(b)), 60000, 'subtitle-button');
  main().scrollTop = 0;
  await level('full');
  clickText(/Search & Download Subtitles/);
  await until(() => [...document.querySelectorAll('button')].some(b => /^Embedded/.test(b.textContent.trim())), 10000, 'subtitle-panel');
  await sleep(600);
  const tabs = [...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(t => /^Embedded|^Search Online/.test(t));
  await shot('subtitles-embedded');
  await level('reduced');
  await shot('subtitles-reduced');
  await level('full');
  clickText(/^Search Online/, document);
  await sleep(1200);
  await shot('subtitles-online');
  const online = document.body.textContent.includes('Search Online');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await until(() => ![...document.querySelectorAll('button')].some(b => /^Embedded/.test(b.textContent.trim())), 5000, 'subtitle-closed');
  report.pages.subtitles = { tabs, online };
  check('subtitles-two-tabs', tabs.length === 2, tabs);
}

/** Set a React-controlled input the way typing does. */
function type(input, value) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

// The owner approved one spare QA movie for DT-05 (BAD-664, 2026-12-09): a
// copy of a codec fixture titled "Prexu QA Rated (2026)", matched once to a
// public-domain film so Plex fetches real IMDb / Rotten Tomatoes / TMDB
// ratings. The match goes through the app's own Fix Match dialog (CD-10
// apply path); later runs find it already matched and only read.
const RATED_FIXTURE = /^Prexu QA Rated/;
const RATED_MATCH = { title: 'Night of the Living Dead', year: '1968' };
// Found by file, not title: once matched, the item takes the film's title.
const isRatedFixture = i => RATED_FIXTURE.test(i.title ?? '') || (i.Media ?? []).some(m => (m.Part ?? []).some(pt => /\/Prexu QA Rated \(2026\)\//.test(pt.file ?? '')));
const hasRatings = i => i && (i.rating > 0 || i.audienceRating > 0 || (i.Rating ?? []).length > 0);

async function plexGet(path) {
  const server = await getServer();
  const url = `${server.uri}${path}${path.includes('?') ? '&' : '?'}X-Plex-Token=${encodeURIComponent(server.accessToken)}`;
  return (await (await fetch(url, { headers: { Accept: 'application/json' } })).json()).MediaContainer;
}

/** Match the rated fixture through the real Fix Match dialog. */
async function matchRatedFixture(key) {
  go(`/item/${key}`);
  await until(() => buttons().some(b => /Fix Match/.test(b)), 60000, 'rated-fixmatch-button');
  main().scrollTop = 0;
  clickText(/^Fix Match$/);
  await until(() => dialog('Fix match'), 10000, 'rated-fixmatch-dialog');
  type(dialog('Fix match').querySelector('input[aria-label="Title"]'), RATED_MATCH.title);
  type(dialog('Fix match').querySelector('input[aria-label="Year"]'), RATED_MATCH.year);
  await sleep(200);
  [...dialog('Fix match').querySelectorAll('button')].find(b => b.textContent.trim() === 'Search').click();
  // "Searching..." only appears once the request starts, so wait for Apply rows instead.
  await until(() => [...dialog('Fix match').querySelectorAll('button')].some(b => b.textContent.trim() === 'Apply'), 60000, 'rated-fixmatch-search');
  await sleep(500);
  const rows = [...dialog('Fix match').querySelectorAll('button')].filter(b => b.textContent.trim() === 'Apply')
    .map(b => ({ b, text: b.parentElement.textContent }));
  const pick = rows.find(r => r.text.includes(RATED_MATCH.title) && r.text.includes(RATED_MATCH.year));
  report.pages.ratedMatch = { results: rows.map(r => r.text.slice(0, 80)), picked: pick?.text.slice(0, 80) ?? null };
  if (!pick) throw new Error(`no "${RATED_MATCH.title} (${RATED_MATCH.year})" in Fix Match results`);
  await shot('rated-fixmatch-results');
  pick.b.click();
  // The match PUT returns only after Plex has fetched the new metadata.
  await until(() => dialog('Match applied'), 120000, 'rated-match-applied');
  await shot('rated-match-applied');
  // Plex fetches the new metadata and ratings in the background.
  await until(async () => hasRatings((await plexGet(`/library/metadata/${key}`)).Metadata?.[0]), 120000, 'rated-ratings-arrived');
}

/** DT-05: the owner-approved rated QA movie (matched once), else any rated QA item. */
async function rated() {
  const sections = (await plexGet('/library/sections')).Directory ?? [];
  let key = null;
  for (const section of sections.filter(d => d.type === 'movie')) {
    const fixture = ((await plexGet(`/library/sections/${section.key}/all`)).Metadata ?? []).find(isRatedFixture);
    if (fixture) { key = fixture.ratingKey; break; }
  }
  if (key) {
    const meta = (await plexGet(`/library/metadata/${key}`)).Metadata?.[0];
    report.checks['rated-fixture-was-matched'] = hasRatings(meta);
    if (!hasRatings(meta)) await matchRatedFixture(key);
  } else {
    for (const section of sections.filter(d => d.type === 'movie' || d.type === 'show')) {
      const hit = ((await plexGet(`/library/sections/${section.key}/all`)).Metadata ?? []).find(hasRatings);
      if (hit) { key = hit.ratingKey; break; }
    }
  }
  report.checks['rated-item'] = key ?? 'no item on the QA server carries ratings';
  if (!key) return false;
  const meta = (await plexGet(`/library/metadata/${key}`)).Metadata?.[0];
  report.pages.ratedSource = { title: meta?.title, year: meta?.year, rating: meta?.rating, audienceRating: meta?.audienceRating, Rating: meta?.Rating ?? null, ratingImage: meta?.ratingImage, audienceRatingImage: meta?.audienceRatingImage };
  await page('rated', `/item/${key}`, () => main().querySelector('h1') && /Ratings/.test(main().textContent));
  check('rated-section', report.pages.rated.full.sections.includes('Ratings'), report.pages.rated.full.sections);
  return true;
}

/** DT-12: the cold-load skeleton. The item request for one not-yet-visited
 *  QA movie is held until the skeleton has been captured in Full and
 *  Reduced (at most 30 s); then the page must finish loading normally. */
async function skeleton() {
  const seen = new Set(['2752', '13']);
  const movies = (await plexGet('/library/sections')).Directory?.filter(d => d.type === 'movie') ?? [];
  let key = null;
  for (const section of movies) {
    const item = ((await plexGet(`/library/sections/${section.key}/all`)).Metadata ?? []).find(i => !seen.has(String(i.ratingKey)) && !isRatedFixture(i));
    if (item) { key = String(item.ratingKey); break; }
  }
  if (!key) return false;
  const hold = new RegExp(`/library/metadata/${key}(\\?|$)`);
  const realFetch = window.fetch;
  // Held until both captures are taken (at most 30 s), not for a fixed time.
  let release;
  const held = new Promise(r => { release = r; setTimeout(r, 30000); });
  window.fetch = async (input, init) => {
    if (hold.test(String(input?.url ?? input))) await held;
    return realFetch(input, init);
  };
  try {
    await level('full');
    go(`/item/${key}`);
    const busy = () => main().querySelector('[aria-busy="true"][aria-label="Loading item details"]');
    await until(busy, 3000, 'skeleton-shown');
    await sleep(300);
    const pills = [...document.querySelectorAll('.shell-float > *')].filter(el => el.getBoundingClientRect().width > 0).map(rect);
    const shimmerUnderPills = () => [...busy().querySelectorAll('.shimmer')].filter(el => pills.some(p => hit(p, rect(el)))).length;
    const full = { shown: Boolean(busy()), shimmer: busy().querySelectorAll('.shimmer').length, hOverflow: main().scrollWidth - main().clientWidth, underPills: shimmerUnderPills() };
    await shot('skeleton-full');
    setEffectsLevel('reduced');
    await sleep(300);
    const reduced = { shown: Boolean(busy()), shimmer: busy()?.querySelectorAll('.shimmer').length ?? 0 };
    await shot('skeleton-reduced');
    release();
    await level('full');
    await until(() => !busy() && main().querySelector('h1'), 60000, 'skeleton-loaded');
    report.pages.skeleton = { key, full, reduced, loadedTitle: main().querySelector('h1').textContent };
    check('skeleton-shown-full-and-reduced', full.shown && reduced.shown && full.shimmer > 0, report.pages.skeleton);
    check('skeleton-no-h-overflow', full.hOverflow <= 1, full.hOverflow);
    check('skeleton-pills-clear', full.underPills === 0, full.underPills);
  } finally {
    release();
    window.fetch = realFetch;
  }
  return true;
}

/** DT-12: a ratingKey that does not exist → error state with Retry. */
async function errorState() {
  go('/item/999999999');
  await until(() => buttons().some(b => /retry/i.test(b)), 60000, 'error-retry');
  await level('full');
  await sleep(800);
  const text = main().textContent.trim().slice(0, 200);
  await shot('error-full');
  await level('reduced');
  await shot('error-reduced');
  await level('full');
  clickText(/retry/i);
  await until(() => buttons().some(b => /retry/i.test(b)), 30000, 'error-retry-again');
  report.pages.error = { text, pillOverlaps: pillOverlaps() };
  check('error-pills-clear', report.pages.error.pillOverlaps.length === 0, report.pages.error.pillOverlaps);
}

/** AC-03: Discover with the relay down (what a user with no relay sees). */
async function discoverNoRelay() {
  await saveRelayUrl('ws://127.0.0.1:1/ws');
  resetTmdbRelayCache();
  go('/discover/movie/603');
  await until(() => buttons().some(b => /retry/i.test(b)), 60000, 'discover-norelay');
  await sleep(800);
  const text = main().textContent.trim().slice(0, 200);
  await shot('discover-norelay');
  report.pages['discover-norelay'] = { text };
  check('discover-norelay-no-url', !/https?:\/\/|wss?:\/\/|127\.0\.0\.1/.test(text), text);
}

/** AC-03: Discover with a relay that has a TMDb key. */
async function discoverRelay() {
  await saveRelayUrl(relayUp);
  resetTmdbRelayCache();
  await page('discover', '/discover/movie/550', () => buttons().some(b => /Request This Content/.test(b)));
  const f = report.pages.discover.full;
  check('discover-request-button', f.buttons.some(b => /Request This Content/.test(b)), f.buttons);
  check('discover-backdrop', Boolean(main().querySelector('[data-testid="discover-backdrop"]')));
}

/** DT-12: restricted item → toast and back. Runs across one reload. */
async function restrictedBegin() {
  const user = await getActiveUser();
  if (!user?.id) { report.checks['restricted'] = 'no active Plex user id; parental controls cannot apply'; return false; }
  await saveParentalControls(user.id, { enabled: true, maxContentRating: 'G' });
  sessionStorage.setItem(RESTRICT_KEY, JSON.stringify(report));
  location.reload();
  await sleep(60000);
  return true;
}
async function restrictedEnd() {
  sessionStorage.removeItem(RESTRICT_KEY);
  const user = await getActiveUser();
  try {
    go('/');
    await sleep(3000);
    go('/item/2752');
    let toastText = null;
    await until(() => {
      const t = [...document.querySelectorAll('[role="status"], [role="alert"], .toast, [class*="toast"]')].map(e => e.textContent).find(x => /restricted/i.test(x || ''));
      if (t) toastText = t.trim();
      return toastText;
    }, 30000, 'restricted-toast');
    await shot('restricted-toast');
    await until(() => location.pathname !== '/item/2752', 10000, 'restricted-back');
    report.pages.restricted = { toastText, path: location.pathname };
  } finally {
    await saveParentalControls(user.id, { enabled: false, maxContentRating: 'none' });
  }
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
    if (saved) {
      // Second load (after the parental-controls reload): native-login was
      // already reported by the first load.
      await post('resize', '');
      stage = 'details-restricted';
      await restrictedEnd();
      await emit(stage);
      await post('effects', JSON.stringify(report));
      await emit('native-driver');
      return;
    }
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
      // Wait for the cards only; settle() waits for their images and the
      // movie-chapters-stills check then reports what each card showed.
      ['movie-chapters', '/item/13', () => main().querySelector('[data-testid="chapter-card"]')],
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

    for (const [name, fn] of [['fixmatch', fixMatch], ['subtitles', subtitles], ['rated', rated], ['skeleton', skeleton], ['error', errorState], ['discover-norelay', discoverNoRelay], ...(relayUp ? [['discover', discoverRelay]] : [])]) {
      stage = `details-${name}`;
      if ((await fn()) !== false) await emit(stage);
    }
    stage = 'details-restricted';
    if (await restrictedBegin()) throw new Error('reload did not happen');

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
