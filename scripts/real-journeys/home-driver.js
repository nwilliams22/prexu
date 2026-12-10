/**
 * Cinema Home and Library in the real Tauri webview against the QA server
 * (BAD-663). Window size comes from PREXU_JOURNEY_EFFECTS_SIZE (1920x1080 or
 * 1280x800). Every screen is captured in Full and Reduced:
 *
 *   - Home top (full-bleed hero, portrait Continue row, BAD-717) and Home scrolled
 *     (poster rows), with the hero, Continue card and blur facts read from
 *     the live DOM;
 *   - the More menu of a Continue card (Remove from Continue Watching);
 *   - a real mouse hover on a library card (lift in Full, none in Reduced);
 *   - the first Movies library (grid columns, card width, A-Z rail);
 *   - Collections, Playlists and Watch History.
 *
 * Read-only: nothing on the server is changed.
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
const key = async k => { await post('input', JSON.stringify({ action: 'key', key: k, x: 0, y: 0 })); await sleep(250); };
const center = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; };
const click = async el => { await post('input', JSON.stringify({ action: 'click', ...center(el) })); await sleep(400); };
const move = async (x, y) => { await post('input', JSON.stringify({ action: 'move', x, y })); await sleep(500); };
const main = () => document.querySelector('main');
const rail = () => document.querySelector('nav.rail[aria-label="Main navigation"]');
const fx = () => ['animations', 'blur', 'backdrops'].map(n => document.documentElement.getAttribute(`data-fx-${n}`) ?? 'on').join(',');
const report = { size, checks: {} };
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
async function level(l) {
  setEffectsLevel(l);
  await until(() => fx() === (l === 'full' ? 'on,on,on' : 'off,off,off'), 5000, `fx-${l}`);
  await sleep(400);
}
/** Record a fact without stopping the run (the before-build fails some). */
function note(name, ok, detail) {
  report.checks[name] = detail === undefined ? ok : { ok, detail };
}
function check(name, ok, detail) {
  report.checks[name] = detail === undefined ? ok : { ok, detail };
  if (!ok) throw new Error(`check ${name}`);
}
/** Wait for the page's artwork to finish loading (software GL is slow). */
async function settle(label = location.pathname) {
  await sleep(1500);
  const inView = el => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width > 0; };
  const end = Date.now() + 45000;
  let pending = 0;
  while (Date.now() < end) {
    const imgs = [...(main()?.querySelectorAll('img') || [])].filter(inView);
    pending = [...document.querySelectorAll('main .shimmer')].filter(inView).length + imgs.filter(i => !i.complete).length;
    if (!pending) break;
    await sleep(250);
  }
  (report.settle ||= {})[label] = { pending };
  await sleep(2000);
}
/** Elements inside the scrolling page that blur what is behind them (BAD-639). */
function blurredInPage() {
  return [...main().querySelectorAll('*')].filter(el => {
    const cs = getComputedStyle(el);
    const bf = cs.backdropFilter || cs.webkitBackdropFilter || 'none';
    return bf !== 'none';
  }).map(el => `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''}${el.getAttribute('aria-label') ? `[${el.getAttribute('aria-label')}]` : ''} "${(el.textContent || '').trim().slice(0, 20)}"`).slice(0, 8);
}
const round = r => ({ x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) });
function homeFacts() {
  const hero = document.querySelector('[aria-roledescription="carousel"]');
  const heroImg = hero?.querySelector('[data-testid="hero-backdrop"][aria-hidden="false"]') || hero?.querySelector('[data-testid="hero-backdrop"]');
  const row = document.querySelector('section[aria-label="Continue Watching"]');
  const cards = row ? [...row.querySelectorAll('.poster-card')] : [];
  const art = cards[0]?.firstElementChild;
  return {
    hero: hero && { ...round(hero.getBoundingClientRect()), railRight: Math.round(rail().getBoundingClientRect().right), transition: heroImg ? getComputedStyle(heroImg).transitionDuration : null, category: hero.querySelector('span')?.textContent, dismissInActions: Boolean(hero.querySelector('[aria-label="Dismiss recommendation"]')) },
    continue: row && {
      heading: row.querySelector('h3')?.textContent,
      cards: cards.length,
      art: art && round(art.getBoundingClientRect()),
      // Portrait poster cards (BAD-717): the image path, the text below
      // the art (title, SxxEyy · episode, time left) and the progress bar.
      image: cards[0]?.querySelector('img:not(.fx-blur-layer)')?.getAttribute('src')?.match(/url=([^&]+)/)?.[1],
      text: cards.map(c => [...c.querySelectorAll(':scope > div:last-child > span')].map(s => s.textContent).join(' | ')),
      progress: Boolean(art?.querySelector('div > div[style*="width"]')),
    },
    rows: [...main().querySelectorAll('section[aria-label] h3')].map(h => h.textContent),
    blurred: blurredInPage(),
  };
}
async function libraryFacts() {
  const cells = [...main().querySelectorAll('[data-grid-index]')];
  const firstTop = cells[0] && Math.round(cells[0].getBoundingClientRect().top);
  const firstRow = cells.filter(c => Math.round(c.getBoundingClientRect().top) === firstTop);
  const card = cells[0]?.querySelector('.poster-card');
  const bar = document.querySelector('nav[aria-label="Jump to letter"]');
  return {
    title: main().querySelector('h1, h2')?.textContent,
    columns: firstRow.length,
    card: card && round(card.getBoundingClientRect()),
    art: card && round(card.firstElementChild.getBoundingClientRect()),
    radius: card && getComputedStyle(card.firstElementChild).borderRadius,
    alphaBar: bar && { ...round(bar.getBoundingClientRect()), letters: bar.querySelectorAll('button').length },
    blurred: blurredInPage(),
  };
}
async function hoverLift() {
  const card = main().querySelector('[data-grid-index] .poster-card');
  const before = card.getBoundingClientRect().top;
  const c = center(card.firstElementChild);
  await move(c.x, c.y);
  await sleep(400);
  const after = card.getBoundingClientRect().top;
  const transform = getComputedStyle(card).transform;
  return { liftPx: Math.round((before - after) * 10) / 10, transform };
}
const libraryEntry = () => {
  const NON_LIBRARY = new Set(['Home', 'Playlists', 'Collections', 'Downloads', 'Search', 'Settings', 'Requests', 'Watch Together']);
  const all = [...rail().querySelectorAll('button[data-section-key]')].filter(el => !NON_LIBRARY.has(el.dataset.tip));
  return all.find(el => /^movies$/i.test(el.dataset.tip)) || all.find(el => /movie/i.test(el.dataset.tip)) || all[0];
};

async function pickTheme(theme) {
  go('/settings/appearance');
  await until(() => document.querySelector(`input[type="radio"][value="${theme}"]`), 30000, `${theme}-radio`);
  await click(document.querySelector(`input[type="radio"][value="${theme}"]`));
  await until(() => document.documentElement.getAttribute('data-theme') === theme, 5000, theme);
}
/** Hero label and title: glyph boxes (not the stretched block) and colours. */
function heroText() {
  const hero = document.querySelector('[aria-roledescription="carousel"]');
  const box = el => { const r = document.createRange(); r.selectNodeContents(el); return round(r.getBoundingClientRect()); };
  return [['label', hero?.querySelector('span')], ['title', hero?.querySelector('h2')]].filter(([, el]) => el).map(([role, el]) => {
    const cs = getComputedStyle(el);
    return { role, el, text: el.textContent, color: cs.color, fontSize: cs.fontSize, fontWeight: cs.fontWeight, box: box(el) };
  });
}
/**
 * Every hero slide in dark and light (prexu-dy1a). Each capture is paired
 * with a "-bare" one with the label and title made transparent, so
 * measure-hero-contrast.mjs can read the art and scrim behind the glyphs
 * from real pixels.
 */
async function heroTextCaptures() {
  report.dpr = devicePixelRatio;
  report.heroText = [];
  for (const theme of ['dark', 'light']) {
    if (theme !== 'dark') {
      await pickTheme(theme);
      go('/');
      await until(() => document.querySelector('[data-testid="hero-backdrop"]'), 30000, 'hero');
      await settle();
    }
    const slides = Math.min(12, Math.max(1, document.querySelectorAll('button[aria-label^="Go to slide"]').length));
    for (let i = 1; i <= slides; i++) {
      document.querySelector(`button[aria-label="Go to slide ${i}"]`)?.click();
      await sleep(800);
      await until(() => [...document.querySelectorAll('[data-testid="hero-backdrop"][aria-hidden="false"]')].every(img => img.complete), 20000, 'hero-art');
      const name = `home-hero-${theme}-${i}`;
      await shot(name);
      const text = heroText();
      const saved = text.map(t => [t.el, t.el.style.getPropertyValue('color')]);
      for (const t of text) t.el.style.setProperty('color', 'transparent');
      const arrows = [...document.querySelectorAll('[aria-roledescription="carousel"] button[aria-label$=" slide"]')];
      for (const a of arrows) a.style.visibility = 'hidden';
      await sleep(300);
      await shot(`${name}-bare`);
      for (const [el, color] of saved) el.style.setProperty('color', color);
      for (const a of arrows) a.style.visibility = '';
      // The hover from the capture nudge pauses autoplay; record that the
      // slide did not change between the pair.
      const after = heroText().find(t => t.role === 'title')?.text;
      report.heroText.push({ theme, slide: i, shot: name, stable: after === text.find(t => t.role === 'title')?.text,
        text: text.map(({ el, ...rest }) => rest) });
    }
  }
  await pickTheme('dark');
  go('/');
  await until(() => document.querySelector('[data-testid="hero-backdrop"]'), 30000, 'hero');
}

async function both(name, facts) {
  await level('full');
  await settle();
  if (facts) report[`${name}-full`] = await facts();
  await shot(`${name}-full`);
  await level('reduced');
  await sleep(600);
  if (facts) report[`${name}-reduced`] = await facts();
  await shot(`${name}-reduced`);
  await level('full');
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

    // The A sheet is the dark theme; pick it in Settings like a user would.
    go('/settings/appearance');
    await until(() => document.querySelector('input[type="radio"][value="dark"]'), 30000, 'theme-radio');
    await click(document.querySelector('input[type="radio"][value="dark"]'));
    await until(() => document.documentElement.getAttribute('data-theme') === 'dark', 5000, 'dark');

    stage = 'home-top';
    go('/');
    await until(() => rail() && rail().querySelector('[data-section-key]'), 60000, 'rail-sections');
    await until(() => document.querySelector('[data-testid="hero-backdrop"]') && main()?.textContent.includes('Continue Watching'), 30000, 'home').catch(() => {});
    await both('home', homeFacts);
    report.heroReducedTransition = report['home-reduced']?.hero?.transition;
    note('home-no-blur', report['home-full'].blurred.length === 0, report['home-full'].blurred);
    await heroTextCaptures();
    await emit(stage);

    stage = 'home-continue-menu';
    {
      const card = document.querySelector('section[aria-label="Continue Watching"] .poster-card');
      if (card) {
        const c = center(card.firstElementChild);
        await move(c.x, c.y);
        await sleep(500);
        await shot('home-continue-hover');
        const more = card.querySelector('button[aria-label="More options"]');
        if (more) {
          await click(more);
          await until(() => document.querySelector('[role="menu"]'), 5000, 'menu');
          report.continueMenu = [...document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button')].map(b => b.textContent.trim()).filter(Boolean);
          await shot('home-continue-menu');
          await key('Escape');
        }
      }
    }
    await emit(stage);

    stage = 'home-rows';
    main().scrollTop = Math.round(innerHeight * 0.75);
    await both('home-rows', () => ({ rows: [...main().querySelectorAll('section[aria-label] h3')].map(h => h.textContent), blurred: blurredInPage() }));
    main().scrollTop = 0;
    await emit(stage);

    stage = 'home-library';
    const lib = libraryEntry();
    report.librarySection = lib?.dataset.tip;
    go('/library/' + lib.dataset.sectionKey);
    await until(() => main().querySelector('[data-grid-index] .poster-card'), 30000, 'grid');
    await both('library', libraryFacts);
    note('library-no-blur', report['library-full'].blurred.length === 0, report['library-full'].blurred);
    await level('full');
    report.liftFull = await hoverLift();
    await shot('library-hover-full');
    await move(5, innerHeight - 5);
    await level('reduced');
    report.liftReduced = await hoverLift();
    await shot('library-hover-reduced');
    await move(5, innerHeight - 5);
    await level('full');
    await emit(stage);

    // ST-23: Settings > Poster Size still changes the grid (Small fits more
    // columns, Large fewer). Medium is put back at the end.
    report.posterSize = {};
    for (const size of ['small', 'large', 'medium']) {
      go('/settings/appearance');
      await until(() => document.querySelector(`input[type="radio"][value="${size}"]`), 30000, `poster-${size}`);
      await click(document.querySelector(`input[type="radio"][value="${size}"]`));
      await sleep(600);
      go('/library/' + lib.dataset.sectionKey);
      await until(() => main().querySelector('[data-grid-index] .poster-card'), 30000, 'grid');
      await settle();
      const facts = await libraryFacts();
      report.posterSize[size] = { columns: facts.columns, cardWidth: facts.card?.w };
      if (size !== 'medium') await shot(`library-${size}`);
    }
    note('poster-size-changes-grid', report.posterSize.small.columns > report.posterSize.medium.columns && report.posterSize.medium.columns > report.posterSize.large.columns, report.posterSize);
    await emit('home-poster-size');

    for (const [name, path] of [['collections', '/collections'], ['playlists', '/playlists'], ['history', '/history']]) {
      stage = `home-${name}`;
      go(path);
      await sleep(1000);
      await both(name, () => ({ title: main().querySelector('h1, h2')?.textContent, cards: main().querySelectorAll('.poster-card').length, blurred: blurredInPage() }));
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
