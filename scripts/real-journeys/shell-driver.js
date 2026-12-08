/**
 * App shell in the real Tauri webview against the QA server (BAD-662).
 * Window size comes from PREXU_JOURNEY_EFFECTS_SIZE (1920x1080 or 1280x800).
 *
 *   - sign-in screen, Full and Reduced (before the real PIN sign-in);
 *   - home with the icon rail and no top bar: back/forward float top-left,
 *     search and Watch Together invites float top-right, Full and Reduced;
 *   - rail expanded (labels), account menu (server name + health) and the
 *     activity panel, each closed with a real Escape key;
 *   - a real empty state (Downloads on a fresh profile) and a real error
 *     state (an item the server does not have), Full and Reduced;
 *   - a keyboard-only pass: real Tab presses from the top of the document
 *     through the rail, recording each focused control's accessible name and
 *     focus ring, then Return on Playlists.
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
const click = async el => {
  const r = el.getBoundingClientRect();
  await post('input', JSON.stringify({ action: 'click', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }));
  await sleep(400);
};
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
function nameOf(el) {
  if (!el || el === document.body) return '(body)';
  const label = el.getAttribute('aria-label');
  if (label) return label;
  if (el.tagName === 'SUMMARY') return el.textContent.trim();
  return (el.textContent || el.tagName).trim().slice(0, 60);
}
function check(name, ok, detail) {
  report.checks[name] = detail === undefined ? ok : { ok, detail };
  if (!ok) throw new Error(`check ${name}`);
}

/** Shell layout facts read from the live DOM. */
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
  (report.settle ||= {})[label] = { pending, waitedMs: 45000 - Math.max(0, end - Date.now()) };
  await sleep(2500);
}

function shellFacts() {
  const r = rail();
  const rr = r?.getBoundingClientRect();
  const search = document.querySelector('.shell-float-right [data-shell-search] input');
  const back = document.querySelector('.shell-float-left [aria-label="Go back"]');
  const sr = search?.closest('[data-shell-search]')?.getBoundingClientRect();
  return {
    railWidth: rr ? Math.round(rr.width) : null,
    railExpanded: r?.getAttribute('data-expanded'),
    topBar: Boolean(document.querySelector('header')),
    searchTopRight: Boolean(sr && sr.top < 80 && sr.right > innerWidth - 400),
    backTopLeft: Boolean(back && back.getBoundingClientRect().top < 80),
    railButtons: [...(r?.querySelectorAll('button') || [])].map(nameOf).map(n => n.replace(/^Account: .*?\. Server /, 'Account: <user>. Server ')),
    pillBackdrop: getComputedStyle(document.querySelector('.shell-float-right .shell-pill') || document.body).backdropFilter || 'none',
  };
}

async function run() {
  let stage = 'shell-signin';
  try {
    await post('resize', '');
    if (!(await getAuth())?.authToken) {
      await until(() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Sign in with Plex'), 60000, 'signin');
      await level('full');
      await sleep(1500);
      report.signin = { title: document.querySelector('.signin-title')?.textContent, logo: Boolean(document.querySelector('.signin [data-testid="brand-mark"]')) };
      check('signin-card', Boolean(document.querySelector('.signin .signin-card')) && report.signin.logo);
      await shot('signin-system');
      await emit(stage);
      const { clickSignIn } = await import('/scripts/real-journeys/driver-ui.js');
      await clickSignIn();
    }
    stage = 'native-login';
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

    stage = 'shell-home';
    await level('full');
    go('/');
    await until(() => rail() && rail().querySelector('[data-section-key]'), 60000, 'rail-sections');
    await until(() => document.querySelector('[data-testid="hero-backdrop"]') || main()?.textContent.includes('Continue Watching'), 30000).catch(() => {});
    await settle();
    report.home = shellFacts();
    check('rail-76', report.home.railWidth === 76, report.home.railWidth);
    check('no-top-bar', report.home.topBar === false);
    check('search-top-right', report.home.searchTopRight);
    check('back-top-left', report.home.backTopLeft);
    check('pill-no-blur', report.home.pillBackdrop === 'none', report.home.pillBackdrop);
    // SH-32: the top-right pill is "Watch Together" with its icon; the count
    // badge appears only when invites are waiting, and it opens the invite list.
    const wt = document.querySelector('.shell-float-right .pending-invites summary');
    report.watchTogether = wt && { text: wt.textContent.trim(), name: wt.getAttribute('aria-label'), icon: !!wt.querySelector('svg'), badge: wt.querySelector('.pending-invites-badge')?.textContent ?? null };
    check('watch-together-pill', !!wt && /^\d*Watch Together$/.test(report.watchTogether.text) && report.watchTogether.icon && (report.watchTogether.badge === null) === (report.watchTogether.name === 'Watch Together'), report.watchTogether);
    await click(wt);
    await until(() => wt.parentElement.open && document.querySelector('[aria-label="Pending Watch Together invites"]')?.getBoundingClientRect().height > 0, 5000, 'invite-list');
    report.watchTogether.listOpens = true;
    await sleep(400);
    await shot('watch-together-open');
    await click(wt);
    await until(() => !wt.parentElement.open, 5000, 'invite-list-close');
    await shot('home-full');
    await level('reduced');
    await settle();
    await shot('home-reduced');
    await level('full');
    // Small windows: the rail's middle list scrolls (WebKitGTK hides the
    // overlay scrollbar at rest).
    // Record the overflow and prove a real mouse wheel reaches the sections.
    const scroller = rail().querySelector('.rail-scroll');
    const firstSection = () => rail().querySelector('[data-section-key]');
    const sectionInView = () => {
      const s = firstSection().getBoundingClientRect(), v = scroller.getBoundingClientRect();
      return s.top >= v.top - 1 && s.bottom <= v.bottom + 1;
    };
    const railMask = () => getComputedStyle(scroller).webkitMaskImage || getComputedStyle(scroller).maskImage || 'none';
    const moreCue = () => {
      const el = rail().querySelector('.rail-scroll-more');
      if (!el) return null;
      const r = el.getBoundingClientRect(), v = scroller.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height), belowList: r.top >= v.bottom - 1, onScreen: r.height > 0 && r.bottom <= innerHeight };
    };
    report.railScroll = { clientHeight: scroller.clientHeight, scrollHeight: scroller.scrollHeight, overflows: scroller.scrollHeight > scroller.clientHeight + 1, firstSectionInView: sectionInView(), moreBelow: scroller.dataset.moreBelow, mask: railMask(), cue: moreCue(), scrollbarWidth: scroller.offsetWidth - scroller.clientWidth };
    // BAD-700: an overflowing list must say so with a visible chevron below it.
    if (report.railScroll.overflows) check('rail-scroll-cue', report.railScroll.moreBelow === 'true' && !!report.railScroll.cue?.onScreen && report.railScroll.cue.belowList, report.railScroll);
    if (!report.railScroll.firstSectionInView) {
      const v = scroller.getBoundingClientRect();
      for (let i = 0; i < 10 && !sectionInView(); i++) {
        await post('input', JSON.stringify({ action: 'wheel', x: Math.round(v.left + v.width / 2), y: Math.round(v.top + v.height / 2) }));
        await sleep(300);
      }
      report.railScroll.afterWheel = { scrollTop: Math.round(scroller.scrollTop), firstSectionInView: sectionInView(), moreAbove: scroller.dataset.moreAbove, mask: railMask() };
      check('rail-sections-reachable', sectionInView(), report.railScroll);
      await sleep(600);
      await shot('rail-scrolled');
      scroller.scrollTop = 0;
    }
    await emit(stage);

    stage = 'shell-rail-expanded';
    await click(rail().querySelector('[aria-label="Expand navigation"]'));
    await until(() => rail().getAttribute('data-expanded') === 'true', 5000, 'expand');
    await sleep(800);
    report.expanded = { width: Math.round(rail().getBoundingClientRect().width), labels: [...rail().querySelectorAll('.rail-label')].filter(l => l.getBoundingClientRect().width > 0).map(l => l.textContent) };
    check('expanded-labels', report.expanded.labels.includes('Home') && report.expanded.labels.includes('Settings'), report.expanded.labels);
    await shot('rail-expanded');
    await click(rail().querySelector('[aria-label="Collapse navigation"]'));
    await until(() => rail().getAttribute('data-expanded') === 'false', 5000, 'collapse');
    await emit(stage);

    stage = 'shell-account-menu';
    await click(rail().querySelector('[aria-label^="Account:"]'));
    await until(() => document.querySelector('[role="menu"][aria-label="Account menu"]'), 5000, 'menu');
    const menu = document.querySelector('[role="menu"][aria-label="Account menu"]');
    report.accountMenu = {
      server: menu.querySelector('[data-testid="account-menu-server"]')?.textContent,
      items: [...menu.querySelectorAll('button')].map(b => b.textContent.trim()),
      avatarName: rail().querySelector('[aria-label^="Account:"]').getAttribute('aria-label').replace(/^Account: .*?\. Server /, 'Account: <user>. Server '),
    };
    check('menu-server', /Prexu QA Test Server/.test(report.accountMenu.server || ''), report.accountMenu.server);
    check('menu-items', ['Watch History', 'Settings', 'Change Server', 'Sign Out'].every(i => report.accountMenu.items.includes(i)), report.accountMenu.items);
    await shot('account-menu');
    await key('Escape');
    check('menu-escape', !document.querySelector('[role="menu"][aria-label="Account menu"]'));
    await emit(stage);

    stage = 'shell-activity-panel';
    await click(rail().querySelector('.rail-footer [aria-label*="activity" i], .rail-footer [aria-label*="stream" i]'));
    await until(() => document.querySelector('[role="dialog"][aria-label="Server activity"]'), 5000, 'activity');
    const panel = document.querySelector('[role="dialog"][aria-label="Server activity"]').getBoundingClientRect();
    report.activity = { left: Math.round(panel.left), bottom: Math.round(innerHeight - panel.bottom) };
    check('activity-beside-rail', panel.left >= 76 && panel.right <= innerWidth, report.activity);
    await shot('activity-panel');
    await key('Escape');
    check('activity-escape', !document.querySelector('[role="dialog"][aria-label="Server activity"]'));
    await emit(stage);

    stage = 'shell-empty-state';
    go('/downloads');
    await until(() => document.querySelector('[data-testid="empty-state"]'), 30000, 'empty');
    report.empty = { title: document.querySelector('[data-testid="empty-state"] .state-title')?.textContent, insetTop: Math.round(document.querySelector('.shell-page').getBoundingClientRect().top) };
    await settle();
    await shot('empty-full');
    await level('reduced');
    await shot('empty-reduced');
    await level('full');
    await emit(stage);

    stage = 'shell-error-state';
    go('/item/999999999');
    await until(() => document.querySelector('[data-testid="error-state"]'), 60000, 'error');
    report.errorState = { message: document.querySelector('[data-testid="error-state"] .state-text')?.textContent, retry: Boolean([...document.querySelectorAll('[data-testid="error-state"] button')].find(b => b.textContent.includes('Retry'))), railVisible: Boolean(rail()) };
    check('error-retry', report.errorState.retry && report.errorState.railVisible, report.errorState);
    await sleep(1500);
    await shot('error-full');
    await level('reduced');
    await shot('error-reduced');
    await level('full');
    await emit(stage);

    stage = 'shell-keyboard';
    go('/');
    await sleep(3000);
    document.activeElement?.blur?.();
    const order = [];
    const masked = n => n.replace(/^Account: .*?\. Server /, 'Account: <user>. Server ');
    for (let i = 0; i < 40; i++) {
      await key('Tab');
      const el = document.activeElement;
      const ring = el && el !== document.body ? getComputedStyle(el).outlineStyle !== 'none' || getComputedStyle(el.closest('[data-shell-search]') || el).outlineStyle !== 'none' : false;
      order.push({ name: masked(nameOf(el)), inRail: Boolean(rail()?.contains(el)), ring, tip: (document.querySelector('.rail-tooltip')?.textContent ?? null)?.replace(/^[^·]+ · (?=.* · )/, '<user> · ') ?? null });
      if (order.at(-1).name === 'Playlists') {
        await shot('keyboard-focus');
      }
      if (!rail()?.contains(el) && order.some(o => o.inRail) && /search/i.test(order.at(-1).name)) break;
    }
    report.keyboard = order;
    const railNames = order.filter(o => o.inRail).map(o => o.name);
    check('kbd-rail-first', order[0]?.inRail === true, order[0]);
    check('kbd-rail-order', ['Prexu home', 'Home', 'Search', 'Playlists', 'Downloads'].every((n, i) => railNames[i] === n), railNames);
    check('kbd-rail-footer', railNames.some(n => n.startsWith('Account:')) && railNames.includes('Settings'), railNames);
    check('kbd-rings', order.filter(o => o.inRail).every(o => o.ring));
    // Return on Playlists navigates (Shift+Tab back to it from wherever we stopped).
    for (let i = 0; i < 60 && nameOf(document.activeElement) !== 'Playlists'; i++) await key('shift+Tab');
    await key('Return');
    await until(() => location.pathname === '/playlists', 5000, 'kbd-enter');
    report.keyboardEnter = location.pathname;
    await emit(stage);

    stage = 'shell-library';
    const libKey = rail().querySelector('[data-section-key]').dataset.sectionKey;
    go('/library/' + libKey);
    await until(() => document.querySelector('nav[aria-label="Jump to letter"]'), 30000, 'alpha-bar').catch(() => {});
    await settle();
    {
      // BAD-700: the active library entry is in view in the rail, and the
      // whole A-Z bar is on screen and clear of the floating pills.
      const list = rail().querySelector('.rail-scroll').getBoundingClientRect();
      const active = rail().querySelector(`[data-section-key="${libKey}"]`).getBoundingClientRect();
      const bar = document.querySelector('nav[aria-label="Jump to letter"]');
      const letters = bar ? [...bar.querySelectorAll('button')] : [];
      const inView = el => { const r = el.getBoundingClientRect(), b = bar.getBoundingClientRect(); return r.height > 0 && r.top >= Math.max(0, b.top) - 1 && r.bottom <= Math.min(innerHeight, b.bottom) + 1; };
      const pills = [...document.querySelectorAll('.shell-float')].map(p => p.getBoundingClientRect()).filter(r => r.height > 0);
      const barRect = bar?.getBoundingClientRect();
      report.library = {
        activeEntry: { top: Math.round(active.top), bottom: Math.round(active.bottom), listTop: Math.round(list.top), listBottom: Math.round(list.bottom) },
        alphaBar: barRect ? { top: Math.round(barRect.top), bottom: Math.round(barRect.bottom), letters: letters.length, visible: letters.filter(inView).map(l => l.textContent), letterHeight: Math.round(letters[0].getBoundingClientRect().height), fontSize: getComputedStyle(letters[0]).fontSize } : null,
        pillBottoms: pills.map(r => Math.round(r.bottom)),
      };
      check('rail-active-in-view', active.top >= list.top - 1 && active.bottom <= list.bottom + 1, report.library.activeEntry);
      check('alpha-all-letters', !!barRect && report.library.alphaBar.visible.length === 27, report.library.alphaBar);
      check('alpha-below-pills', !!barRect && pills.every(r => r.bottom <= barRect.top || r.right <= barRect.left), report.library);
    }
    await shot('library-full');
    await emit(stage);

    // Sign Out from the account menu, then the sign-in screen in the app's
    // (dark) theme, Full and Reduced.
    stage = 'shell-signout';
    await click(rail().querySelector('[aria-label^="Account:"]'));
    await until(() => document.querySelector('[role="menu"][aria-label="Account menu"]'), 5000, 'menu2');
    await click([...document.querySelectorAll('[role="menu"] button')].find(b => b.textContent.trim() === 'Sign Out'));
    await until(() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Sign in with Plex'), 30000, 'signed-out');
    report.signout = { theme: document.documentElement.getAttribute('data-theme') };
    await sleep(1500);
    await shot('signin-full');
    await level('reduced');
    await shot('signin-reduced');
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
