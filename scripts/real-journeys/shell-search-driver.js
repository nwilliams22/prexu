/**
 * Floating search / Watch Together readability and search activation in the
 * real Tauri webview against the QA server (BAD-706). Window size comes from
 * PREXU_JOURNEY_EFFECTS_SIZE (800x600, 1280x800 or 1920x1080).
 *
 *   - Home with the hero's image replaced by a generated near-white image
 *     (a bright window) and then a near-black one, in Full and Reduced. For
 *     each: the idle pills, then the search field after a real click on the
 *     rail's Search entry. The report carries the on-screen rectangles of the
 *     pills, their text and their icons so the runner's screenshots can be
 *     measured pixel by pixel (see measure-shell-contrast.py).
 *   - Behaviour, with real X input: rail click focuses the field, lights the
 *     rail entry and dims the page; typing works at once; a second rail click
 *     keeps focus and text; Escape returns focus to the rail entry; Ctrl+K
 *     and Shift+Tab reach the field and Escape returns to where focus was.
 *
 * PREXU_JOURNEY_SHELL_SEARCH_BASELINE=1 records the same facts without
 * failing on the activation checks, for a "before" run on an older build.
 */
import { getAuth, getServer } from '/src/services/storage/index.ts';
import { setEffectsLevel } from '/src/hooks/useVisualEffects.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const size = __EFFECTS_SIZE__;
const baseline = __SEARCH_BASELINE__;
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
const shot = name => post('screenshot', `search-${size}-${name}`);
const key = async k => { await post('input', JSON.stringify({ action: 'key', key: k, x: 0, y: 0 })); await sleep(350); };
const at = r => ({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
const click = async el => { await post('input', JSON.stringify({ action: 'click', ...at(el.getBoundingClientRect()) })); await sleep(450); };
const move = async (x, y) => { await post('input', JSON.stringify({ action: 'move', x, y })); await sleep(200); };
const main = () => document.querySelector('main');
const rail = () => document.querySelector('nav.rail[aria-label="Main navigation"]');
const railSearch = () => rail().querySelector('button[aria-label="Search"]');
const field = () => document.querySelector('.shell-float-right [data-shell-search] input');
const pill = () => document.querySelector('.shell-float-right [data-shell-search]');
const invites = () => document.querySelector('.shell-float-right .pending-invites summary');
const dim = () => document.querySelector('.shell-search-dim');
const fx = () => ['animations', 'blur', 'backdrops'].map(n => document.documentElement.getAttribute(`data-fx-${n}`) ?? 'on').join(',');
const report = { size, baseline, dpr: devicePixelRatio, viewport: [innerWidth, innerHeight], checks: {}, captures: {} };
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
async function level(l) {
  setEffectsLevel(l);
  await until(() => fx() === (l === 'full' ? 'on,on,on' : 'off,off,off'), 5000, `fx-${l}`);
  await sleep(500);
}
function check(name, ok, detail) {
  report.checks[name] = detail === undefined ? ok : { ok, detail };
  if (!ok && !baseline) throw new Error(`check ${name}`);
}
const rect = el => {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
};
/** Text rectangle of an element's own text (Range over its text nodes). */
function textRect(el) {
  if (!el) return null;
  const range = document.createRange();
  range.selectNodeContents(el);
  const rects = [...range.getClientRects()].filter(r => r.width > 2);
  if (!rects.length) return null;
  const l = Math.min(...rects.map(r => r.left)), t = Math.min(...rects.map(r => r.top));
  const r = Math.max(...rects.map(r => r.right)), b = Math.max(...rects.map(r => r.bottom));
  return { x: Math.round(l), y: Math.round(t), w: Math.round(r - l), h: Math.round(b - t) };
}
/** Where the placeholder text sits: the input's content box, text-width wide. */
function placeholderRect() {
  const input = field();
  const r = input.getBoundingClientRect();
  const cs = getComputedStyle(input);
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const text = input.value || input.placeholder;
  const width = Math.min(ctx.measureText(text).width, r.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
  const fs = parseFloat(cs.fontSize);
  return { x: Math.round(r.left + parseFloat(cs.paddingLeft)), y: Math.round(r.top + r.height / 2 - fs * 0.6), w: Math.round(width), h: Math.round(fs * 1.2) };
}
function geometry() {
  const nav = document.querySelector('.shell-float-left .shell-pill');
  // Disabled back/forward (no history) is drawn at 30% on purpose and is
  // exempt from the contrast minimum; measure it separately.
  const navIcons = [...(nav?.querySelectorAll('button:not(:disabled) svg') || [])].map(rect);
  const navDisabledIcons = [...(nav?.querySelectorAll('button:disabled svg') || [])].map(rect);
  const label = invites() && [...invites().querySelectorAll('span')].find(s => /Watch Together/.test(s.textContent) && !s.querySelector('span'));
  return {
    searchPill: rect(pill()),
    searchIcon: rect(pill()?.querySelector(':scope > svg')),
    searchText: placeholderRect(),
    invitesPill: rect(invites()?.closest('.shell-pill')),
    invitesIcon: rect(invites()?.querySelector('svg')),
    invitesText: textRect(label || invites()),
    navPill: rect(nav),
    navIcons,
    navDisabledIcons,
    railSearch: rect(railSearch()),
  };
}
function styleFacts() {
  const p = pill(), cs = p && getComputedStyle(p);
  const input = field();
  return {
    active: p?.getAttribute('data-active') ?? null,
    pillBackground: cs?.backgroundColor, pillBorder: cs?.borderTopColor, pillShadow: cs?.boxShadow,
    pillBackdrop: cs?.backdropFilter || cs?.webkitBackdropFilter || 'none',
    textColor: input && getComputedStyle(input).color,
    focused: document.activeElement === input,
    railSearchActive: railSearch()?.getAttribute('data-active') ?? null,
    railHomeCurrent: rail().querySelector('button[aria-label="Home"]')?.getAttribute('aria-current') ?? null,
    dimVisible: dim() ? dim().getAttribute('data-visible') : null,
    dimOpacity: dim() ? getComputedStyle(dim()).opacity : null,
  };
}

/** A generated backdrop: near-white with a brighter "window", or near-black. */
function backdrop(kind) {
  const c = document.createElement('canvas');
  c.width = 1920; c.height = 1080;
  const g = c.getContext('2d');
  if (kind === 'white') {
    g.fillStyle = '#f2f1ee'; g.fillRect(0, 0, 1920, 1080);
    g.fillStyle = '#ffffff'; g.fillRect(900, 0, 1020, 520);
    g.fillStyle = '#e4e3df'; g.fillRect(1380, 0, 12, 520); g.fillRect(900, 250, 1020, 10);
  } else {
    g.fillStyle = '#07070a'; g.fillRect(0, 0, 1920, 1080);
    g.fillStyle = '#121218'; g.fillRect(900, 0, 1020, 520);
  }
  return c.toDataURL('image/png');
}
let heroUrl = null;
function pinHero(url) {
  heroUrl = url;
  for (const img of document.querySelectorAll('img[data-testid="hero-backdrop"]')) if (img.src !== url) img.src = url;
}
new MutationObserver(() => { if (heroUrl) pinHero(heroUrl); })
  .observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });

async function signIn() {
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
}

async function run() {
  let stage = 'native-login';
  try {
    await post('resize', '');
    await signIn();
    await emit(stage);
    await post('resize', '');
    await sleep(2000);
    go('/settings/appearance');
    await until(() => document.querySelector('input[type="radio"][value="dark"]'), 30000, 'theme-radio');
    await click(document.querySelector('input[type="radio"][value="dark"]'));
    await until(() => document.documentElement.getAttribute('data-theme') === 'dark', 5000, 'dark');

    stage = 'shell-search-readability';
    await level('full');
    go('/');
    await until(() => document.querySelector('img[data-testid="hero-backdrop"]'), 60000, 'hero');
    await until(() => rail()?.querySelector('[data-section-key]'), 60000, 'rail-sections');
    await sleep(2500);
    const heroBox = document.querySelector('img[data-testid="hero-backdrop"]').getBoundingClientRect();
    report.hero = rect(document.querySelector('img[data-testid="hero-backdrop"]'));
    for (const hero of ['white', 'dark']) {
      pinHero(backdrop(hero));
      for (const lvl of ['full', 'reduced']) {
        await level(lvl);
        // Park the pointer on the hero (pauses the slideshow) and drop focus.
        await move(Math.round(heroBox.left + heroBox.width * 0.3), Math.round(heroBox.top + heroBox.height * 0.6));
        document.activeElement?.blur?.();
        await sleep(1200);
        const name = `${hero}-${lvl}`;
        report.captures[`${name}-idle`] = { geometry: geometry(), style: styleFacts() };
        check(`${name}-idle-no-blur`, report.captures[`${name}-idle`].style.pillBackdrop === 'none', report.captures[`${name}-idle`].style.pillBackdrop);
        await shot(`${name}-idle`);
        await click(railSearch());
        await sleep(700);
        report.captures[`${name}-active`] = { geometry: geometry(), style: styleFacts() };
        const s = report.captures[`${name}-active`].style;
        check(`${name}-rail-focuses-field`, s.focused, s);
        check(`${name}-active-state`, s.active === 'true' && s.railSearchActive === 'true' && s.dimVisible === 'true', s);
        await shot(`${name}-active`);
        await key('Escape');
        await until(() => document.activeElement === railSearch() || baseline, 3000, 'escape-return').catch(() => {});
        check(`${name}-escape-returns`, document.activeElement === railSearch() && pill().getAttribute('data-active') === 'false', styleFacts());
      }
    }
    heroUrl = null;
    await level('full');
    await emit(stage);

    stage = 'shell-search-activation';
    // Shift+Tab from the Watch Together pill lands on the field.
    invites().focus();
    await key('shift+Tab');
    check('tab-into-field', document.activeElement === field() && pill().getAttribute('data-active') === 'true', styleFacts());
    await key('Escape');
    check('tab-escape-returns', document.activeElement === invites(), document.activeElement?.outerHTML.slice(0, 80));
    // Ctrl+K from a hero control.
    const heroButton = document.querySelector('[aria-roledescription="carousel"] button') || invites();
    heroButton.focus();
    await key('ctrl+k');
    check('ctrl-k-focuses-field', document.activeElement === field() && pill().getAttribute('data-active') === 'true', styleFacts());
    await key('Escape');
    check('ctrl-k-escape-returns', document.activeElement === heroButton, document.activeElement?.outerHTML.slice(0, 80));
    // Rail click, type at once, click the rail again: focus and text stay.
    await click(railSearch());
    await key('q');
    await key('a');
    report.typed = { value: field().value, focused: document.activeElement === field() };
    check('typing-works', field().value === 'qa' && document.activeElement === field(), report.typed);
    await click(railSearch());
    report.secondClick = { value: field().value, ...styleFacts() };
    check('second-click-keeps', field().value === 'qa' && document.activeElement === field() && pill().getAttribute('data-active') === 'true', report.secondClick);
    await sleep(800);
    report.afterDebounce = { path: location.pathname, ...styleFacts() };
    await shot('typed');
    await key('Escape');
    check('escape-after-typing', document.activeElement === railSearch() && field().value === 'qa', styleFacts());
    await emit(stage);

    stage = 'shell-search-results';
    // BAD-726: the suggestions dropdown and the results page never show
    // together. Home: typing shows suggestions and stays on Home; Return
    // opens the results page and closes the dropdown; typing and arrows
    // there update the page and never bring the dropdown back.
    const listbox = () => document.getElementById('search-dropdown-listbox');
    const searchFacts = () => ({
      path: location.pathname,
      q: new URLSearchParams(location.search).get('q'),
      value: field().value,
      expanded: field().getAttribute('aria-expanded'),
      dropdown: Boolean(listbox()),
      options: [...document.querySelectorAll('#search-dropdown-listbox [role="option"]')].map(o => o.textContent.trim().slice(0, 60)),
      heading: document.querySelector('main h1, main h2')?.textContent.trim() ?? null,
      focused: document.activeElement === field(),
    });
    go('/');
    await until(() => document.querySelector('img[data-testid="hero-backdrop"]'), 60000, 'hero-again');
    await click(railSearch());
    await key('ctrl+a');
    await key('q');
    await key('a');
    await until(() => listbox()?.querySelector('[role="option"]'), 10000, 'suggestions').catch(() => {});
    await sleep(1200);
    report.results = { home: searchFacts() };
    check('home-typing-shows-dropdown', report.results.home.dropdown && report.results.home.expanded === 'true', report.results.home);
    check('home-typing-stays-home', report.results.home.path === '/', report.results.home);
    await shot('home-suggestions');
    await key('Return');
    await until(() => location.pathname === '/search', 5000, 'results-page').catch(() => {});
    await until(() => /Results for/.test(document.querySelector('main')?.textContent ?? ''), 15000, 'results-render').catch(() => {});
    await sleep(1200);
    report.results.afterEnter = searchFacts();
    check('enter-opens-results', report.results.afterEnter.path === '/search' && report.results.afterEnter.q === 'qa', report.results.afterEnter);
    check('enter-closes-dropdown', !report.results.afterEnter.dropdown && report.results.afterEnter.expanded === 'false', report.results.afterEnter);
    await shot('results');
    for (const k of ['space', 's', 'e', 'a', 'Down']) await key(k);
    await sleep(1500);
    report.results.typedOnResults = searchFacts();
    const t = report.results.typedOnResults;
    check('results-follow-typing', t.path === '/search' && t.q === 'qa sea' && t.focused, t);
    check('results-no-dropdown', !t.dropdown && t.expanded === 'false', t);
    await shot('results-typed');
    await key('Escape');
    report.results.afterEscape = { ...searchFacts(), active: pill().getAttribute('data-active') };
    check('results-escape-leaves', !report.results.afterEscape.focused && report.results.afterEscape.active === 'false', report.results.afterEscape);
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
