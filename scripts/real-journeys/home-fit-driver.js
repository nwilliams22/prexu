/**
 * Home hero and poster-row sizing in the real Tauri webview against the QA
 * server (BAD-839). Window size comes from PREXU_JOURNEY_EFFECTS_SIZE
 * (3840x2160, 3440x1440, 1920x1080 or 1280x800); GDK_SCALE=2 gives the 200%
 * display-scaling case. Captures Home at the top and scrolled to the end, and
 * records the hero's share of the window, the hero text sizes, every poster
 * row's position and poster size, which rows are fully in view and whether
 * the page scrolls.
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
const main = () => document.querySelector('main');
const rail = () => document.querySelector('nav.rail[aria-label="Main navigation"]');
const report = { size, checks: {} };
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
/** Wait for the artwork in view to finish loading (software GL is slow). */
async function settle(label) {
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
const round = r => ({ x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) });
const px = v => Math.round(parseFloat(v) * 10) / 10;
function fit() {
  const m = main();
  const vh = m.clientHeight;
  const hero = document.querySelector('[aria-roledescription="carousel"]');
  const hr = hero?.getBoundingClientRect();
  const title = hero?.querySelector('h2');
  const summary = hero?.querySelector('h2 ~ p:last-child') || hero?.querySelectorAll('p')[1] || hero?.querySelector('p');
  const play = hero && [...hero.querySelectorAll('button')].find(b => /^(Play|Continue)$/.test(b.textContent.trim()));
  const rows = [...m.querySelectorAll('section[aria-label]')].filter(s => s.querySelector('h3')).map(s => {
    const r = s.getBoundingClientRect();
    const cards = [...s.querySelectorAll('.poster-card')];
    const art = cards[0]?.firstElementChild?.getBoundingClientRect();
    const visibleCards = cards.filter(c => { const b = c.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth; }).length;
    return {
      heading: s.querySelector('h3').textContent,
      top: Math.round(r.top), bottom: Math.round(r.bottom),
      poster: art && { w: Math.round(art.width), h: Math.round(art.height) },
      cardBottom: cards[0] && Math.round(cards[0].getBoundingClientRect().bottom),
      cards: cards.length, visibleCards,
      fullyInView: r.top >= 0 && (cards[0] ? cards[0].getBoundingClientRect().bottom : r.bottom) <= vh,
    };
  });
  return {
    window: `${innerWidth}x${innerHeight}`, dpr: devicePixelRatio, mainHeight: vh,
    hero: hr && { ...round(hr), share: Math.round((hr.height / vh) * 1000) / 10,
      titlePx: title && px(getComputedStyle(title).fontSize),
      summaryPx: summary && px(getComputedStyle(summary).fontSize),
      playButton: play && round(play.getBoundingClientRect()), playPx: play && px(getComputedStyle(play).fontSize) },
    rows,
    rowsFullyInView: rows.filter(r => r.fullyInView).length,
    scrolls: m.scrollHeight > m.clientHeight + 1,
    scrollHeight: m.scrollHeight,
  };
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
    // A DOM click: xdotool takes device pixels, which differ under GDK_SCALE=2.
    document.querySelector('input[type="radio"][value="dark"]').click();
    await until(() => document.documentElement.getAttribute('data-theme') === 'dark', 5000, 'dark');
    setEffectsLevel('full');

    stage = 'home-fit-top';
    go('/');
    await until(() => rail() && rail().querySelector('[data-section-key]'), 60000, 'rail-sections');
    await until(() => document.querySelector('[data-testid="hero-backdrop"]') && main()?.querySelectorAll('section[aria-label] .poster-card').length > 0, 30000, 'home');
    // Every shelf the QA server fills, so the row count is the real one.
    await until(() => !main().querySelector('.shimmer') || main().querySelectorAll('section[aria-label] h3').length >= 3, 20000, 'rows').catch(() => {});
    document.querySelector('button[aria-label="Go to slide 1"]')?.click();
    await settle('top');
    report.top = fit();
    await shot('fit-top');
    await emit(stage);

    stage = 'home-fit-rows';
    main().scrollTop = main().scrollHeight;
    await settle('end');
    report.end = { scrollTop: Math.round(main().scrollTop), ...fit() };
    await shot('fit-end');
    main().scrollTop = 0;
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
