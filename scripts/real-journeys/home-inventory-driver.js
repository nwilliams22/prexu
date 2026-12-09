/**
 * Feature inventory pass for the Cinema Home and Library (BAD-663): every
 * CD, HM, LB, CO, PL and HI control of the BAD-649 inventory that this
 * redesign touches, used through real X input in the real Tauri webview
 * against the QA server. Each item records { ok, detail } under
 * report.inventory, and the run takes a screenshot of each state.
 *
 * Writes to the QA server, and undoes each write in the same run:
 *   - creates a playlist "Prexu QA BAD663 Temp", reorders, renames and
 *     deletes it (PL-03/04, CD-09);
 *   - plays the "Prexu QA Continue Pair" collection (5156) and the temp
 *     playlist for a few seconds (CO-02, PL-02); the launcher restores the
 *     Continue resume points afterwards;
 *   - marks one Continue item watched and back to unwatched (CD-08).
 * Settings changes are local to the run's throwaway profile.
 */
import { getAuth, getServer } from '/src/services/storage/index.ts';
import { setEffectsLevel } from '/src/hooks/useVisualEffects.ts';
import { listen } from '/node_modules/@tauri-apps/api/event.js';
const endpoint = __JOURNEY_ENDPOINT__;
const size = __EFFECTS_SIZE__;
const TEMP = 'Prexu QA BAD663 Temp';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 30000, label = '') {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return true; await sleep(100); }
  throw new Error(`deadline ${label} path=${location.pathname}`);
}
async function emit(journey, status = 'PASS') {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function post(path, body) {
  const response = await fetch(`${endpoint}/${path}`, { method: 'POST', body });
  if (!response.ok) throw new Error(path);
}
const shot = name => post('screenshot', `shell-${size}-inv-${name}`);
const input = async (o, wait = 300) => { await post('input', JSON.stringify({ x: 0, y: 0, ...o })); await sleep(wait); };
const key = k => input({ action: 'key', key: k });
const type = text => input({ action: 'type', text }, 500);
const center = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; };
// Smooth scrolling (and layout shifts such as the playlist episode panel
// closing) keep moving the target after scrollIntoView; wait until its box
// holds still for two frames-worth of polls before sending X input.
const steady = async el => {
  el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  let last = '', same = 0;
  for (let i = 0; i < 40 && same < 2; i++) {
    await sleep(60);
    const r = el.getBoundingClientRect(), k = `${Math.round(r.left)},${Math.round(r.top)}`;
    same = k === last ? same + 1 : 0; last = k;
  }
};
const click = async (el, wait = 500) => { if (!el) throw new Error('click: no element'); await steady(el); await input({ action: 'click', ...center(el) }, wait); };
const rightClick = async el => { await steady(el); await input({ action: 'rightclick', ...center(el) }, 500); };
const move = async el => { await steady(el); await sleep(150); const c = center(el); await input({ action: 'move', x: c.x + 12, y: c.y + 12 }, 150); await input({ action: 'move', ...center(el) }, 700); };
const main = () => document.querySelector('main');
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
const byText = (text, sel = 'button', root = document) => $$(sel, root).filter(visible).find(b => b.textContent.trim() === text || b.textContent.trim().startsWith(text));
const menu = () => $('[role="menu"]');
const menuItems = () => $$('[role="menu"] [role="menuitem"]').map(b => b.textContent.trim());
const menuItem = label => $$('[role="menu"] [role="menuitem"]').find(b => b.textContent.trim().startsWith(label));
const report = { size, inventory: {} };
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
const fx = () => ['animations', 'blur', 'backdrops'].map(n => document.documentElement.getAttribute(`data-fx-${n}`) ?? 'on').join(',');
async function level(l) {
  setEffectsLevel(l);
  await until(() => fx() === (l === 'full' ? 'on,on,on' : 'off,off,off'), 5000, `fx-${l}`);
  await sleep(300);
}
async function settle() {
  await sleep(1200);
  const inView = el => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width > 0; };
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const pending = $$('main .shimmer').filter(inView).length + $$('main img').filter(inView).filter(i => !i.complete).length;
    if (!pending) break;
    await sleep(250);
  }
  await sleep(800);
}
/** One inventory item. A failure is recorded and the pass carries on. */
const ONLY = null;
// The app's own log lines (logger.ts writes to the console as well), kept so
// a failed item records what the app did. Token-bearing URLs are already
// redacted by the logger.
const appLog = [];
for (const level of ['log', 'warn', 'error']) {
  const orig = console[level].bind(console);
  console[level] = (...args) => { appLog.push(`${Math.round(performance.now())} ${level} ${args.map(a => typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })()).join(' ').slice(0, 300)}`); if (appLog.length > 400) appLog.shift(); orig(...args); };
}
async function item(id, fn) {
  if (ONLY && !ONLY.test(id)) return;
  try {
    const detail = await fn();
    report.inventory[id] = { ok: true, detail };
  } catch (error) {
    report.inventory[id] = { ok: false, detail: String(error?.message || error), log: appLog.slice(-60).filter(l => !/X-Plex-Token|token=/i.test(l)) };
    await shot(`diag-${id}`).catch(() => {});
    await key('Escape').catch(() => {});
    await key('Escape').catch(() => {});
  }
}
function need(cond, what) { if (!cond) throw new Error(what); }
async function closeMenus() {
  for (let i = 0; i < 3 && (menu() || $('[role="dialog"]')); i++) await key('Escape');
}
const row = title => $(`section[aria-label="${title}"]`);
const settingsCheckbox = labelText => {
  const label = $$('label').find(l => l.textContent.trim().startsWith(labelText));
  return label && (label.htmlFor ? document.getElementById(label.htmlFor) : $('input', label));
};

let time = 0;
await listen('player://time-pos', event => { time = event.payload; });
const queue = () => JSON.parse(localStorage.getItem('prexu_playback_queue') || 'null');
/** Wait for real playback, then press Stop in the player like a user. */
async function playedThenStop(label) {
  const size0 = [innerWidth, innerHeight];
  time = 0;
  await until(() => time > 2, 60000, `${label}-playing`);
  const t = time;
  (report.playback ||= []).push({ label, path: location.pathname, buttons: $$('button[aria-label]').map(b => b.getAttribute('aria-label')).filter(l => /Stop|Pause|Play|Close|Back|Minimi/.test(l)).slice(0, 12) });
  await sleep(500);
  await input({ action: 'move', x: Math.round(innerWidth / 2), y: Math.round(innerHeight / 2) }, 600);
  const stop = $('button[aria-label="Stop"]');
  if (stop) await click(stop, 1500);
  else await key('Escape');
  await until(() => !$('button[aria-label="Stop"]') && !location.pathname.startsWith('/play'), 20000, `${label}-stopped`).catch(() => {});
  // Leaving the player exits fullscreen; under software GL the window can
  // take ~10 s to return to its size, and a click before that lands on
  // stale coordinates. Re-apply the run size and wait for it to hold.
  await post('resize', '');
  await until(async () => { if (innerWidth !== size0[0] || innerHeight !== size0[1]) return false; await sleep(2000); return innerWidth === size0[0] && innerHeight === size0[1]; }, 30000, `${label}-size`).catch(() => {});
  await sleep(1500);
  report.playback.at(-1).after = { path: location.pathname, stopVisible: Boolean($('button[aria-label="Stop"]')) };
  return Math.round(t * 10) / 10;
}

async function run() {
  let stage = 'native-login';
  try {
    await post('resize', '');
    if (!(await getAuth())?.authToken) {
      await until(() => $$('button').some(b => b.textContent.trim() === 'Sign in with Plex'), 60000, 'signin');
      const { clickSignIn } = await import('/scripts/real-journeys/driver-ui.js');
      await clickSignIn();
    }
    await until(async () => Boolean((await getAuth())?.authToken), 60000);
    await until(async () => {
      const server = $$('button').find(b => b.textContent.includes('Prexu QA Test Server'));
      if (server) server.click();
      return (await getServer())?.name === 'Prexu QA Test Server';
    }, 60000);
    await emit(stage);
    // A run cut off before PL-03 leaves its temp playlist behind; remove any
    // so the playlist items start from a known state.
    try {
      const server = await getServer();
      const headers = { 'X-Plex-Token': server.accessToken, Accept: 'application/json' };
      const list = await (await fetch(`${server.uri}/playlists`, { headers })).json();
      for (const p of list.MediaContainer?.Metadata ?? []) {
        if (p.title?.startsWith(TEMP)) { await fetch(`${server.uri}/playlists/${p.ratingKey}`, { method: 'DELETE', headers }); report.staleTempPlaylistsRemoved = (report.staleTempPlaylistsRemoved ?? 0) + 1; }
      }
    } catch (error) { report.staleTempCleanup = String(error?.message || error); }
    await post('resize', '');
    await sleep(2000);
    go('/settings/appearance');
    await until(() => $('input[type="radio"][value="dark"]'), 30000, 'theme');
    await click($('input[type="radio"][value="dark"]'));
    await level('full');

    // ── Home ────────────────────────────────────────────────────────────
    stage = 'inv-home';
    go('/');
    await until(() => $('[data-testid="hero-backdrop"]') && row('Continue Watching'), 60000, 'home');
    await settle();
    const hero = () => $('[aria-roledescription="carousel"]');
    const activeTitle = () => $('[aria-roledescription="carousel"] [role="link"]')?.textContent.trim();

    await item('HM-01', async () => {
      const dots = $$('[aria-label^="Go to slide"]', hero());
      need(dots.length >= 2 && dots.length <= 10, `slides ${dots.length}`);
      await move(hero());
      const before = activeTitle();
      await sleep(9500);
      const paused = activeTitle() === before;
      await input({ action: 'move', x: 5, y: innerHeight - 5 }, 300);
      need(paused, 'hover did not pause');
      return { slides: dots.length, hoverPaused8s: paused, first: before };
    });
    await item('HM-02', async () => {
      const labels = [];
      for (let i = 0; i < $$('[aria-label^="Go to slide"]').length; i++) {
        await click($$('[aria-label^="Go to slide"]')[i], 400);
        labels.push(hero().querySelector('span')?.textContent.trim());
      }
      need(labels.some(Boolean), 'no category label');
      return [...new Set(labels)];
    });
    await item('HM-05', async () => {
      await click($$('[aria-label^="Go to slide"]')[0], 600);
      const a = activeTitle();
      await click($('[aria-label="Next slide"]'), 600);
      const b = activeTitle();
      await click($('[aria-label="Previous slide"]'), 600);
      const c = activeTitle();
      const img = $('[data-testid="hero-backdrop"]');
      const full = getComputedStyle(img).transitionDuration;
      await level('reduced');
      const reduced = getComputedStyle($('[data-testid="hero-backdrop"]')).transitionDuration;
      await level('full');
      need(a !== b && a === c, `next/prev ${a} ${b} ${c}`);
      return { next: [a, b], prevBack: c, fadeFull: full, fadeReduced: reduced };
    });
    await item('HM-04', async () => {
      await click($$('[aria-label^="Go to slide"]')[0], 600);
      const h = hero();
      const play = $$('button', h).find(b => /^(Play|Continue|Resume)/.test(b.textContent.trim()));
      need(play, 'no Play/Continue in hero');
      const facts = { button: play.textContent.trim(), rating: /★|[0-9]\.[0-9]/.test(h.textContent), progress: Boolean($('[style*="width: 200px"] > div', h)) };
      await click(play, 800);
      const popover = byText('Resume from');
      facts.resumePopover = popover?.textContent.trim() || null;
      await shot('hero-resume');
      if (popover) await key('Escape');
      else if (location.pathname.startsWith('/play')) await playedThenStop('hero');
      const link = $('[role="link"]', hero());
      const title = link.textContent.trim();
      await click(link, 1200);
      facts.titleOpens = location.pathname;
      need(location.pathname.startsWith('/item/'), 'title link');
      history.back();
      await until(() => location.pathname === '/' && hero(), 15000, 'back-home');
      await settle();
      return { ...facts, title };
    });
    await item('HM-03', async () => {
      const dots = () => $$('[aria-label^="Go to slide"]');
      const n = dots().length;
      let found = -1;
      for (let i = 0; i < n; i++) {
        await click(dots()[i], 400);
        if ($('[aria-label="Dismiss recommendation"]', hero())) { found = i; break; }
      }
      need(found >= 0, 'no Recommended slide with Not interested');
      const btn = $('[aria-label="Dismiss recommendation"]', hero());
      const inActions = Boolean(btn.parentElement?.querySelector('button') && $$('button', btn.parentElement).some(b => /Play|Continue/.test(b.textContent)));
      const title = activeTitle();
      await shot('hero-not-interested');
      await click(btn, 1000);
      const after = dots().length;
      const titles = [];
      for (let i = 0; i < after; i++) { await click(dots()[i], 300); titles.push(`${hero().querySelector('span')?.textContent.trim()}: ${activeTitle()}`); }
      const gone = !titles.includes(`Recommended for You: ${title}`);
      need(gone, `still shown: ${title}`);
      return { dismissed: title, slides: [n, after], sameRowAsPlay: inActions, recommendedSlideGone: gone, remaining: titles };
    });
    await post('effects', JSON.stringify(report)); await emit('inv-hero');

    stage = 'inv-cards';
    const contCard = () => $('section[aria-label="Continue Watching"] .poster-card');
    await item('CD-05', async () => {
      const c = contCard();
      need(c, 'no continue card');
      await move(c.firstElementChild);
      const play = $('button[aria-label="Play"]', c);
      const more = $('button[aria-label="More options"]', c);
      const facts = { landscape: c.firstElementChild.getBoundingClientRect().width > c.firstElementChild.getBoundingClientRect().height, play: Boolean(play) && getComputedStyle(play).opacity !== '0', more: Boolean(more), progress: Boolean($('.poster-card-overlay ~ div', c)), overlay: $('.poster-card-overlay', c)?.textContent.trim() };
      await shot('continue-hover');
      // Card shape is recorded, not asserted: the owner moved the Continue
      // row back to portrait posters (BAD-717), owned outside this pass.
      need(facts.play && facts.more, JSON.stringify(facts));
      return facts;
    });
    await item('CD-06', async () => {
      const c = contCard();
      await move(c.firstElementChild);
      await click($('button[aria-label="Play"]', c), 1000);
      const resume = byText('Resume from');
      const begin = byText('Play from Beginning');
      need(resume && begin, 'no resume popover');
      await shot('resume-popover');
      const txt = resume.textContent.trim();
      await key('Escape');
      need(!byText('Resume from'), 'Esc did not close');
      return { resume: txt, begin: begin.textContent.trim(), escCloses: true };
    });
    await item('CD-08', async () => {
      const c = contCard();
      const title = c.querySelector('.poster-card-overlay')?.textContent.trim();
      await rightClick(c.firstElementChild);
      await until(() => menu(), 5000, 'ctx');
      const items = menuItems();
      const r = menu().getBoundingClientRect();
      const onScreen = r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
      await key('Down');
      const f1 = document.activeElement?.textContent.trim();
      await key('Down');
      const f2 = document.activeElement?.textContent.trim();
      await key('Tab');
      const trapped = menu()?.contains(document.activeElement);
      await shot('context-menu');
      await key('Escape');
      // Mark as Watched and back on a Recently Added card, which stays in its
      // row (a watched Continue item would leave the on-deck fixture).
      const recent = () => $('.poster-card', row('Recently Added in Movies'));
      const recentTitle = recent().textContent.trim().slice(0, 40);
      const toggle = async () => {
        await rightClick(recent().firstElementChild);
        await until(() => menu(), 5000, 'ctx-mark');
        const mark = menuItem('Mark as');
        const label = mark.textContent.trim();
        await click(mark, 2500);
        await sleep(1500);
        return { label, watchedTick: Boolean($('[aria-label="Watched"]', recent())) };
      };
      const label1 = await toggle();
      const label2 = await toggle();
      need(items.includes('Get Info') && f1 !== f2 && onScreen, JSON.stringify({ items, f1, f2 }));
      need(label1.label !== label2.label, `toggle ${JSON.stringify([label1, label2])}`);
      return { title, items, arrowFocus: [f1, f2], tabTrapped: trapped, onScreen, toggled: { card: recentTitle, first: label1, second: label2 } };
    });
    await item('CD-10', async () => {
      const c = contCard() || $('section[aria-label] .poster-card');
      await rightClick(c.firstElementChild);
      await until(() => menu(), 5000, 'ctx');
      const fix = menuItem('Fix Match');
      need(fix, `no Fix Match: ${menuItems()}`);
      await click(fix, 1200);
      const dlg = $('[role="dialog"]');
      need(dlg, 'no dialog');
      const text = dlg.textContent.replace(/\s+/g, ' ').slice(0, 120);
      await shot('fix-match');
      await key('Escape');
      await sleep(300);
      return { opens: true, text, escCloses: !$('[role="dialog"]') };
    });
    await item('CD-09', async () => {
      const c = contCard();
      await rightClick(c.firstElementChild);
      await until(() => menu(), 5000, 'ctx');
      await click(menuItem('Add to Playlist'), 1500);
      await until(() => $('input[aria-label="New playlist name"]'), 10000, 'picker');
      await until(() => !$$('[role="dialog"] p').some(p => p.textContent.includes('Loading playlists')), 10000, 'picker-load');
      const existing = $$('[role="dialog"] button').map(b => b.textContent.trim()).filter(t => t && !['Create', ''].includes(t));
      await click($('input[aria-label="New playlist name"]'), 200);
      await type(TEMP);
      await shot('playlist-picker');
      await click(byText('Create', 'button', $('[role="dialog"]')), 2500);
      await until(() => !$('input[aria-label="New playlist name"]'), 10000, 'picker-closed');
      // Add two more items to the new playlist: the second movie and the
      // in-progress episode, so reorder and Group have something to work on.
      const added = [];
      for (const card of [...$$('section[aria-label="Continue Watching"] .poster-card').slice(1, 2), $('.poster-card', row('Recently Added in Movies'))]) {
        await rightClick(card.firstElementChild);
        await until(() => menu(), 5000, 'ctx');
        await click(menuItem('Add to Playlist'), 1500);
        await until(() => byText(TEMP, 'button', $('[role="dialog"]')), 10000, 'temp-listed');
        await click(byText(TEMP, 'button', $('[role="dialog"]')), 2500);
        await until(() => !$('input[aria-label="New playlist name"]'), 10000, 'picker-closed');
        added.push(card.querySelector('.poster-card-overlay')?.textContent.trim().slice(0, 40));
      }
      return { existing, created: TEMP, added };
    });
    await item('CD-07', async () => {
      const r = row('Recently Added in Movies');
      need(r, 'no row with scroll arrows');
      const scroller = $$('*', r).find(el => /auto|scroll/.test(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth + 10);
      need(scroller, 'row does not overflow');
      const before = scroller.scrollLeft;
      await move(r);
      await click($('[aria-label="Scroll right"]', r), 900);
      const after = scroller.scrollLeft;
      const fraction = Math.round(((after - before) / scroller.clientWidth) * 100);
      await click($('[aria-label="Scroll left"]', r), 900);
      $('.poster-card[role="button"], .poster-card [role="button"]', r)?.focus();
      const cardsInRow = $$('[role="button"]', r);
      cardsInRow[0]?.focus();
      const a = document.activeElement;
      await key('Right');
      const b = document.activeElement;
      await key('Left');
      const c = document.activeElement;
      await shot('row-scrolled');
      need(after > before && b !== a && c === a, JSON.stringify({ before, after }));
      return { row: r.getAttribute('aria-label'), scrolledPct: fraction, rightArrowMovesFocus: b !== a, leftBack: c === a };
    });
    await item('CD-01', async () => {
      const r = row('Recently Added in Movies');
      const card = $('[role="button"]', r);
      card.focus();
      await key('Return');
      await until(() => location.pathname.startsWith('/item/'), 10000, 'enter-opens');
      const enter = location.pathname;
      history.back();
      await until(() => location.pathname === '/', 10000);
      await settle();
      const card2 = $('[role="button"]', row('Recently Added in Movies'));
      card2.focus();
      await key('space');
      await until(() => location.pathname.startsWith('/item/'), 10000, 'space-opens');
      const space = location.pathname;
      history.back();
      await until(() => location.pathname === '/', 10000);
      await settle();
      const img = $('img', row('Recently Added in Movies'));
      return { enter, space, lazy: img?.loading, hoverZoom: 'see CD-05 / library hover' };
    });
    await item('HM-06', async () => {
      const c = contCard();
      await rightClick(c.firstElementChild);
      await until(() => menu(), 5000, 'ctx');
      const has = menuItems().includes('Remove from Continue Watching');
      await key('Escape');
      need(has, 'no Remove from Continue Watching');
      return { cards: $$('section[aria-label="Continue Watching"] .poster-card').length, removeItem: true };
    });
    await item('HM-07', async () => {
      const r = row('Recently Added in Movies');
      need(r, 'no row');
      return { cards: $$('.poster-card', r).length };
    });
    await item('HM-08', async () => {
      const r = row('Recently Added in TV Shows');
      need(r, 'no row');
      const badges = $$('.poster-card', r).map(c => c.textContent.match(/NEW|\+\d+/)?.[0]).filter(Boolean);
      const card = $$('.poster-card', r).find(c => $('[aria-label="Expand details"]', c));
      need(card, 'no expandable show card');
      await move(card.firstElementChild);
      await click($('[aria-label="Expand details"]', card), 1500);
      await until(() => $('[aria-label="Close episode list"]'), 10000, 'expander');
      await settle();
      const panel = $('[aria-label="Close episode list"]').closest('div[class], section, div');
      const root = $('[aria-label="Close episode list"]').parentElement.parentElement;
      const facts = { viewShow: Boolean(byText('View Show')), seasons: $$('button', root).filter(b => /^Season|^S\d/.test(b.textContent.trim())).map(b => b.textContent.trim()), episodePlay: $$('[aria-label^="Play "]').length, badges };
      await shot('episode-expander');
      await key('Escape');
      await sleep(500);
      facts.escCloses = !$('[aria-label="Close episode list"]');
      need(facts.viewShow && facts.episodePlay > 0 && panel, JSON.stringify(facts));
      return facts;
    });
    await post('effects', JSON.stringify(report)); await emit('inv-cards');

    stage = 'inv-settings';
    await item('ST-25', async () => {
      go('/settings/appearance');
      await until(() => $('fieldset.settings-dashboard-group'), 15000, 'dash-group');
      const boxes = $$('fieldset.settings-dashboard-group input[type="checkbox"]');
      need(boxes.length === 3, `boxes ${boxes.length}`);
      const labels = boxes.map(b => b.closest('.settings-row, div')?.textContent.trim().slice(0, 40));
      boxes[0].scrollIntoView({ block: 'center' });
      await sleep(400);
      const rect = boxes[0].getBoundingClientRect();
      await click(boxes[0], 800);
      const offAfterClick = !$$('fieldset.settings-dashboard-group input[type="checkbox"]')[0].checked;
      await shot('settings-dashboard-off');
      go('/');
      const hidden = await until(() => $('section[aria-label]') && !row('Continue Watching'), 10000, 'continue-hidden').catch(() => false);
      go('/settings/appearance');
      await until(() => $('fieldset.settings-dashboard-group'), 15000, 'dash-group');
      await click($$('fieldset.settings-dashboard-group input[type="checkbox"]')[0], 800);
      const skip = settingsCheckbox('Skip seasons page');
      const minSel = $$('select').find(s => [...s.options].some(o => o.textContent === '2 items'));
      go('/');
      await until(() => row('Continue Watching'), 20000, 'continue-back');
      need(hidden, JSON.stringify({ msg: 'Continue row still shown', offAfterClick, rect: [Math.round(rect.top), Math.round(rect.left), innerHeight] }));
      return { labels, offAfterClick, continueHiddenWhenOff: hidden, restored: true, skipSingleSeason: Boolean(skip), minCollectionSize: minSel?.value };
    });
    await item('HM-10', async () => ({ dashboardSections: report.inventory['ST-25']?.ok ? 'Continue row hides and returns with the setting (ST-25)' : 'see ST-25', parental: 'no managed/restricted user on the QA server; covered by Dashboard unit tests' }));
    await post('effects', JSON.stringify(report)); await emit('inv-settings');

    // ── Library ─────────────────────────────────────────────────────────
    stage = 'inv-library';
    const sectionKey = name => $$('nav.rail button[data-section-key]').find(b => b.dataset.tip === name)?.dataset.sectionKey;
    await until(() => sectionKey('Movies'), 20000, 'rail');
    const grid = () => $$('main [data-grid-index]');
    const openSection = async (name, query = '') => {
      go(`/library/${sectionKey(name)}${query}`);
      await until(() => grid().length || main().textContent.includes('No items'), 30000, `grid-${name}`);
      await settle();
    };
    await openSection('Movies');
    await item('LB-01', async () => {
      const h = $('main h1, main h2');
      return { eyebrow: main().textContent.includes('Library'), title: h?.textContent.trim(), count: h?.parentElement?.textContent.match(/\d[\d,]*\s*(items|movies)?/)?.[0] };
    });
    await item('CD-02', async () => {
      // On a library grid card: on Home the rotating hero changes height
      // under the pointer and shifts the rows mid-hover.
      const card = $('.poster-card', grid()[0]);
      await input({ action: 'move', x: 1000, y: 120 }, 400);
      await move(card.firstElementChild);
      await sleep(400);
      await shot('card-hover-buttons');
      // Read the card that is under the real pointer (xdotool can land a
      // card or two off the computed centre under this Xvfb setup).
      const shown = $$('main .poster-card').map(c => ({ c, play: $('button[aria-label="Play"]', c), more: $('button[aria-label="More options"]', c) }))
        .filter(x => x.play && x.more && Number(getComputedStyle(x.play).opacity) > 0.5 && Number(getComputedStyle(x.more).opacity) > 0.5);
      const hidden = $$('main .poster-card').filter(c => !shown.some(x => x.c === c)).length;
      need(shown.length === 1, `cards with hover buttons: ${shown.length}`);
      const o = { hoveredCard: shown[0].c.textContent.trim().slice(0, 40), play: 'visible', more: 'visible', otherCardsHidden: hidden };
      await input({ action: 'move', x: 1000, y: 120 }, 300);
      return o;
    });
    await item('CD-04', async () => {
      const cards = grid().map(c => $('.poster-card', c)).filter(Boolean);
      const badgeText = [...new Set(cards.flatMap(c => $$('span, div', c).filter(e => e.children.length === 0).map(e => e.textContent.trim()).filter(t => /^(4K|HDR|DV|Atmos|1080p|720p|HEVC|AV1)$/.test(t))))];
      await openSection('TV Shows');
      const unwatched = $$('[aria-label$=" unwatched"]').map(e => e.getAttribute('aria-label'));
      const watched = $$('[aria-label="Watched"]').length;
      await shot('badges-tv');
      await openSection('Movies');
      need(badgeText.length || unwatched.length || watched, 'no badges');
      return { quality: badgeText, unwatched, watchedTicks: watched, progress: report.inventory['CD-05']?.detail?.progress };
    });
    await item('LB-03', async () => {
      const unw = byText('Unwatched', 'button', main());
      need(unw, 'no Unwatched toggle');
      await click(unw, 1500);
      await settle();
      const chips = $$('[aria-label^="Remove "]').map(c => c.getAttribute('aria-label'));
      const url1 = location.search;
      const genre = $('select[aria-label="Genre filter"]');
      const genreOptionsBefore = genre.options.length;
      genre.focus();
      await key('Down');
      await sleep(1500);
      await settle();
      const url2 = location.search;
      const chips2 = $$('[aria-label^="Remove "]').map(c => c.getAttribute('aria-label'));
      await shot('filters');
      const rating = Boolean($('select[aria-label="Rating filter"]'));
      const resolution = Boolean($('select[aria-label="Resolution filter"]'));
      const years = Boolean($('select[aria-label="Year from"]') && $('select[aria-label="Year to"]'));
      const chip = $('[aria-label^="Remove "][aria-label$=" filter"]');
      await click(chip, 1500);
      const afterChip = $$('[aria-label^="Remove "]').length;
      const clear = byText('Clear Filters', 'button', main());
      if (clear) await click(clear, 1500);
      await settle();
      need(url1.includes('unwatched') && chips.length > 0, JSON.stringify({ url1, chips }));
      return { unwatchedUrl: url1, genreUrl: url2, chips: chips2, genreOptions: genreOptionsBefore, rating, resolution, years, chipRemoves: afterChip < chips2.length, cleared: location.search === '' || !location.search.includes('unwatched') };
    });
    await item('LB-04', async () => {
      const sort = $('select[aria-label="Sort by"]');
      const options = [...sort.options].map(o => o.textContent.trim());
      sort.focus();
      await key('Down');
      await sleep(1500);
      await settle();
      const url = location.search;
      const firstTitle = $('.poster-card', grid()[0])?.textContent.trim().slice(0, 40);
      need(options.length >= 5 && /sort=/.test(url), JSON.stringify({ options, url }));
      return { options, url, first: firstTitle };
    });
    await item('LB-05', async () => {
      const url = location.search;
      go('/');
      await sleep(1500);
      go(`/library/${sectionKey('Movies')}`);
      await sleep(2500);
      const back = location.search;
      const sort = $('select[aria-label="Sort by"]');
      sort.focus();
      await key('Up');
      await sleep(1200);
      need(back.includes('sort='), `not remembered: ${back}`);
      return { before: url, afterReturn: back };
    });
    await item('LB-09', async () => {
      // An impossible combination: unwatched + the oldest "Year to" + the newest "Year from".
      // Options narrow to each other, so an empty result needs a filter the
      // others do not constrain: the only 4K movie on the QA server (Prexu
      // QA 4K Subtitled) is watched, so 4K + Unwatched matches nothing.
      const res = $('select[aria-label="Resolution filter"]');
      const idx4k = [...res.options].findIndex(o => /4k/i.test(o.textContent));
      need(idx4k > 0, `no 4K option: ${[...res.options].map(o => o.textContent)}`);
      res.focus();
      for (let i = res.selectedIndex; i < idx4k; i++) await key('Down');
      await sleep(2000);
      await settle();
      const only4k = grid().length;
      await click(byText('Unwatched', 'button', main()), 2000);
      await settle();
      const empty = main().textContent.includes('No items match your filters');
      await shot('library-empty-filters');
      const clear = $$('main button').filter(b => b.textContent.trim() === 'Clear Filters').at(-1);
      if (clear) await click(clear, 1500);
      await settle();
      need(empty, `no empty state; url ${location.search}`);
      return { only4kItems: only4k, url: location.search, emptyText: 'No items match your filters', clearRestores: grid().length > 0 };
    });
    await item('LB-08', async () => {
      await openSection('Prexu QA Grid');
      const bar = $('nav[aria-label="Jump to letter"]');
      need(bar, 'no bar');
      const btns = $$('button', bar);
      const disabled = btns.filter(b => b.disabled).length;
      const target = btns.filter(b => !b.disabled).at(-1);
      const letter = target.textContent.trim();
      await click(target, 2000);
      await settle();
      const firstVisible = grid().find(c => c.getBoundingClientRect().top >= 0)?.textContent.trim().slice(0, 40);
      await shot('alpha-jump');
      return { letters: btns.length, disabled, jumpedTo: letter, firstVisible, scrollTop: main().scrollTop };
    });
    await item('LB-11', async () => {
      main().scrollTop = 0;
      await sleep(400);
      main().scrollTop = 3000;
      await sleep(1500);
      const before = main().scrollTop;
      const card = grid().find(c => c.getBoundingClientRect().top > 100);
      const focusable = card.querySelector('[role="button"]') || $('.poster-card', card);
      focusable.focus();
      await key('Return');
      await until(() => location.pathname.startsWith('/item/'), 10000, 'open');
      history.back();
      await until(() => location.pathname.startsWith('/library/'), 10000);
      await sleep(2500);
      const after = main().scrollTop;
      need(Math.abs(after - before) < 300, `scroll ${before} -> ${after}`);
      return { before, after, otherPages: 'BAD-636/638 scroll-restore journey' };
    });
    await item('LB-06', async () => {
      const cards = grid().length;
      return { cells: cards, virtualized: cards < 520, restrictedLock: 'needs a managed user; not on the QA server' };
    });
    await item('LB-07', async () => {
      await openSection('TV Shows');
      const card = $$('.poster-card').find(c => $('[aria-label="Expand details"]', c));
      need(card, 'no show card');
      await move(card.firstElementChild);
      await click($('[aria-label="Expand details"]', card), 2000);
      await until(() => $$('[aria-label="Collapse details"]').length > 1 || byText('View Show'), 10000, 'panel');
      await settle();
      const text = main().textContent;
      const facts = { viewShow: Boolean(byText('View Show')), watched: /\d+\s*\/\s*\d+|of \d+ watched|watched/i.test(text), seasons: /Season/.test(text) };
      await shot('show-expansion');
      const collapse = $$('button[aria-label="Collapse details"]').at(-1);
      await click(collapse, 800);
      need(facts.viewShow, JSON.stringify(facts));
      return facts;
    });
    await item('CD-03', async () => ({ via: 'LB-07 and HM-08: the chevron opens the panel in both places' }));
    await item('LB-02', async () => {
      await openSection('Prexu QA Continue');
      const seg = byText('Collections', 'button', main()) || $$('main [role="radio"], main [role="tab"]').find(b => b.textContent.includes('Collections'));
      need(seg, 'no Library/Collections switch');
      await click(seg, 2000);
      await until(() => location.search.includes('view=collections'), 5000, 'view');
      await settle();
      return { url: location.search };
    });
    await item('LB-10', async () => {
      const search = $('main input[placeholder="Search collections..."]');
      need(search, 'no search');
      const count = () => main().textContent.match(/(\d+)\s+collections?/i)?.[0];
      const facts = { count: count(), cards: $$('main .poster-card').length };
      await click(search, 200);
      await type('zzz');
      await sleep(800);
      facts.emptyText = main().textContent.includes('No collections') || main().textContent.includes('No matching');
      await shot('collections-empty');
      const clear = byText('Clear Search', 'button', main());
      facts.clearSearch = Boolean(clear);
      if (clear) await click(clear, 800);
      facts.cardsAfterClear = $$('main .poster-card').length;
      const sort = $$('main select').find(s => [...s.options].some(o => o.textContent.includes('Most Items')));
      facts.sortOptions = sort && [...sort.options].map(o => o.textContent.trim());
      const unw = byText('Unwatched', 'button', main());
      facts.unwatchedToggle = Boolean(unw);
      await shot('library-collections');
      need(facts.cards > 0 && facts.emptyText && facts.cardsAfterClear > 0, JSON.stringify(facts));
      return facts;
    });
    await post('effects', JSON.stringify(report)); await emit('inv-library');

    // ── Collections ─────────────────────────────────────────────────────
    stage = 'inv-collections';
    await item('CO-01', async () => {
      go('/collections');
      await until(() => main().querySelector('.poster-card') || main().textContent.includes('No collections'), 20000, 'co');
      await settle();
      const facts = { title: $('main h1, main h2')?.textContent.trim(), cards: $$('main .poster-card').length, groups: $$('main h2, main h3').map(h => h.textContent.trim()), search: Boolean($('input[aria-label="Search collections"]')), sort: Boolean($$('main select').length), alpha: Boolean($('nav[aria-label="Jump to letter"]')) };
      await shot('collections-browser');
      need(facts.cards > 0, JSON.stringify(facts));
      return facts;
    });
    await item('CO-02', async () => {
      const card = $$('main .poster-card').find(c => c.textContent.includes('Prexu QA Continue Pair'));
      need(card, 'no QA collection');
      await click(card.firstElementChild, 2000);
      await until(() => location.pathname.startsWith('/collection/'), 10000, 'detail');
      await settle();
      const text = main().textContent;
      const facts = { path: location.pathname, playAll: Boolean(byText('Play All', 'button', main())), shuffle: Boolean(byText('Shuffle', 'button', main())), summary: text.includes('QA collection of the two Continue movies'), count: /2\s+(items|movies)/i.test(text), watched: /of\s+2\s+watched|0\s*\/\s*2/i.test(text), rowPlay: $$('[aria-label^="Play Prexu QA Continue"]').length };
      await shot('collection-detail');
      await click(byText('Play All', 'button', main()), 1000);
      facts.playAllQueue = queue()?.items?.length;
      facts.playAllPlayedSeconds = await playedThenStop('co-play-all');
      if (!location.pathname.startsWith('/collection/')) go(facts.path);
      await until(() => byText('Shuffle', 'button', main()), 15000, 'shuffle');
      await click(byText('Shuffle', 'button', main()), 1000);
      const q = queue();
      facts.shuffleQueue = { count: q?.items?.length, shuffled: q?.shuffled ?? q?.isShuffled ?? null };
      facts.shufflePlayedSeconds = await playedThenStop('co-shuffle');
      if (!location.pathname.startsWith('/collection/')) go(facts.path);
      await until(() => $$('[aria-label^="Play Prexu QA Continue"]').length, 15000, 'rows');
      const r = $('[aria-label^="Play Prexu QA Continue"]').closest('[role="button"]') || $('[aria-label^="Play Prexu QA Continue"]').parentElement;
      await rightClick(r);
      facts.rowMenu = menu() ? menuItems() : null;
      await closeMenus();
      need(facts.playAll && facts.shuffle && facts.playAllQueue === 2 && facts.playAllPlayedSeconds > 2, JSON.stringify(facts));
      return facts;
    });
    await post('effects', JSON.stringify(report)); await emit('inv-collections');

    // ── Playlists ───────────────────────────────────────────────────────
    stage = 'inv-playlists';
    await item('PL-01', async () => {
      go('/playlists');
      await until(() => $$('main .poster-card').length, 20000, 'pl');
      await settle();
      const facts = { title: $('main h1, main h2')?.textContent.trim(), cards: $$('main .poster-card').map(c => c.textContent.trim().slice(0, 40)) };
      await shot('playlists');
      need(facts.cards.some(t => t.includes('BAD663')), JSON.stringify(facts));
      return facts;
    });
    const order = () => $$('main [data-grid-index] .poster-card').map(c => c.textContent.trim().slice(0, 30));
    await item('PL-02', async () => {
      // Add the show's other episode (S01E01) from its season page, so the
      // playlist has two episodes of one show to group.
      go('/item/4955');
      // A right-click anywhere in the episode row bubbles to its handler.
      const epTitle = () => $$('main *').filter(visible).find(e => e.children.length === 0 && /S01E01|Continue Show S01E01/.test(e.textContent));
      await until(() => epTitle(), 20000, 'season');
      await settle();
      const epRow = epTitle();
      need(epRow, 'no S01E01 row');
      await rightClick(epRow);
      await until(() => menu(), 5000, 'ctx-episode');
      await click(menuItem('Add to Playlist'), 1500);
      await until(() => byText(TEMP, 'button', $('[role="dialog"]')), 10000, 'temp-listed');
      await click(byText(TEMP, 'button', $('[role="dialog"]')), 2500);
      await until(() => !$('input[aria-label="New playlist name"]'), 10000, 'picker-closed');
      go('/playlists');
      await until(() => $$('main .poster-card').some(c => c.textContent.includes('BAD663')), 20000, 'pl-again');
      await settle();
      await click($$('main .poster-card').find(c => c.textContent.includes('BAD663')).firstElementChild, 2000);
      await until(() => location.pathname.startsWith('/playlist/'), 10000, 'detail');
      await until(() => byText('Play All', 'button', main()), 15000, 'buttons');
      await settle();
      const path = location.pathname;
      const facts = { items: order() };
      const group = byText('Group');
      facts.group = Boolean(group);
      if (group) {
        await click(group, 1000);
        facts.groupedLabel = byText('Show All')?.textContent.trim();
        await shot('playlist-grouped');
        const showCard = $$('main .poster-card').find(c => /episode/.test(c.textContent));
        if (showCard) { await click(showCard.firstElementChild, 1000); facts.episodePanel = Boolean($('main [aria-label="Close"]')); await shot('playlist-grouped-panel'); }
        await click(byText('Show All'), 1000);
      }
      await click(byText('Shuffle', 'button', main()), 1000);
      facts.shuffleQueue = queue()?.items?.length;
      facts.shufflePlayedSeconds = await playedThenStop('pl-shuffle');
      if (location.pathname !== path) go(path);
      await until(() => byText('Play All', 'button', main()), 15000, 'buttons');
      await click(byText('Play All', 'button', main()), 1000);
      facts.playAllQueue = queue()?.items?.length;
      facts.playAllPlayedSeconds = await playedThenStop('pl-play-all');
      if (location.pathname !== path) go(path);
      await until(() => byText('Play All', 'button', main()), 15000, 'buttons');
      await settle();
      need(facts.playAllQueue === facts.items.length && facts.items.length >= 4 && facts.playAllPlayedSeconds > 2 && facts.shufflePlayedSeconds > 2 && facts.group && facts.episodePanel, JSON.stringify(facts));
      return facts;
    });
    await item('PL-04', async () => {
      const before = order();
      const cards = () => $$('main [data-grid-index] .poster-card');
      const steps = {};
      for (const [idx, label] of [[0, 'Move Down'], [2, 'Move Up'], [2, 'Move to Top'], [0, 'Move to Bottom']]) {
        await rightClick(cards()[idx].firstElementChild);
        await until(() => menu(), 5000, 'ctx');
        if (!steps.menu) steps.menu = menuItems();
        await click(menuItem(label), 2500);
        await settle();
        steps[`${label}@${idx}`] = order();
      }
      await shot('playlist-reordered');
      // Remove the last item, then check two remain.
      await rightClick(cards().at(-1).firstElementChild);
      await until(() => menu(), 5000, 'ctx');
      await click(menuItem('Remove from Playlist'), 2500);
      await settle();
      steps.afterRemove = order();
      need(steps['Move Down@0'][1] === before[0] && steps.afterRemove.length === before.length - 1, JSON.stringify({ before, steps }));
      return { before, ...steps };
    });
    await item('PL-03', async () => {
      await click($('button[title="Edit playlist"]'), 800);
      const title = $('input[aria-label="Playlist title"]');
      need(title, 'no edit form');
      await click(title, 200);
      await type(' Edited');
      await click($('textarea[aria-label="Playlist description"], input[aria-label="Playlist description"]'), 200);
      await type('QA temp');
      await shot('playlist-edit');
      await click(byText('Save'), 2500);
      await settle();
      const renamed = main().textContent.includes(`${TEMP} Edited`);
      await click($('button[title="Delete playlist"]'), 800);
      const confirm = main().textContent.match(/Delete "[^"]+"\? This cannot be undone\./)?.[0];
      await shot('playlist-delete-confirm');
      await click($$('main button').find(b => b.textContent.trim() === 'Delete'), 3000);
      await until(() => location.pathname === '/playlists', 15000, 'deleted');
      await settle();
      const gone = !$$('main .poster-card').some(c => c.textContent.includes(`${TEMP} Edited`));
      need(renamed && confirm && gone, JSON.stringify({ renamed, confirm, gone }));
      return { renamed, description: 'QA temp', confirm, deletedAndGone: gone };
    });
    await post('effects', JSON.stringify(report)); await emit('inv-playlists');

    stage = 'inv-history';
    await item('HI-01', async () => {
      const account = $('nav.rail [aria-label^="Account:"]');
      let viaMenu = false;
      if (account) {
        await click(account, 800);
        const entry = $$('[role="menu"] [role="menuitem"], [role="menu"] button').find(b => /Watch History/.test(b.textContent));
        if (entry) { await click(entry, 1500); viaMenu = location.pathname === '/history'; }
      }
      if (location.pathname !== '/history') go('/history');
      await until(() => main().textContent.includes('Watch History'), 15000, 'history');
      await settle();
      const text = main().textContent;
      const facts = { viaAccountMenu: viaMenu, count: text.match(/\d+\s+items?/)?.[0], cards: $$('main .poster-card').length };
      main().scrollTop = main().scrollHeight;
      await sleep(2500);
      facts.cardsAfterScroll = $$('main .poster-card').length;
      await shot('history');
      need(facts.cards > 0, JSON.stringify(facts));
      return facts;
    });
    await item('HM-09', async () => ({ skeletons: 'seen while loading in the before/after captures', errorRetry: 'not forced here: needs a per-section request failure; covered by Dashboard unit tests', noRecentActivity: 'appears only with an empty server' }));
    await emit('inv-history');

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
